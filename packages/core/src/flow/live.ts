/* An agent working inside Forge (D211): the UI's server runs the user's own CLI, unmodified and with the user's own
   sign-in, in its structured mode, and the page draws the conversation. Forge never reads the agent's credentials. Each
   program has its driver (turn-claude.ts, turn-acp.ts); what is common to them is here.

   A review by another agent (review-run.ts) is a turn too: Stop, the queue and the limit hold for it, and what it finds
   goes to the agent of the conversation, which deals with it before the user reads the document.

   One process per turn, always resuming the same session: nothing stays running between turns, and a restart of Forge
   loses at most the turn in progress. The conversation stays in local/agents/, which never syncs. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { expand, readSettings } from "../projects/settings.ts";
import { AGENT, fill } from "../prompts/prompts.ts";
import { chooseAgent, folderOf, installedAgents, lastAgent, messageFor, openable, rememberAgent } from "./agents.ts";
import { getIntent, type IntentView, intentHistory } from "./intents.ts";
import { prepareReview } from "./review-run.ts";
import { clearMark, docOf, leftReviews, openFindings, setMark } from "./reviews.ts";
import { canTerminal, endTerminalOf, stopAllTerminals, terminalOf } from "./terminal.ts";
import { type Driver, PAGE_SERVER, type TurnEvents } from "./turn.ts";
import { acpTurn } from "./turn-acp.ts";
import { claudeTurn } from "./turn-claude.ts";
import { codexTurn } from "./turn-codex.ts";
import {
  type DocKind,
  isAgent,
  isStalled,
  type LiveItem,
  type LiveUsage,
  type LiveView,
  waitsBeforeSpec,
} from "./types.ts";

const MAX_TURNS = 3; // at once, across projects: plan limits assume one person's use
const MESSAGE_MAX = 20_000;
const STOP_MS = 3_000;
const CUT_MS = 10_000;
const RESUME_DAYS = 20; // agents clean up old sessions; next_step rebuilds the context anyway
const PARTIAL_MS = 80;

/* what every turn may use, besides reading the project's implementation folders */
const FORGE_TOOLS = [
  "list_projects",
  "get_project",
  "list_tasks",
  "get_task",
  "get_activity",
  "list_notes",
  "read_note",
  "search_notes",
  "list_intents",
  "get_intent",
  "next_step",
  "propose_profile",
  "ask_questions",
  "record_fact",
  "close_interview",
  "propose_split",
  "submit_prd",
  "read_prd",
  "submit_spec",
  "read_spec",
  "propose_plan",
  "answer_findings",
];
/* only in a turn the user started by writing: an agent going on by itself cannot answer or approve in their place */
const USER_TOOLS = [
  "record_decision",
  "answer_questions",
  "set_intent_relations",
  "create_intent",
  "create_task",
  "add_comment",
  "create_note",
];

/* the page's own server has them for an agent that cannot list or search files (mcp/files.ts) */
const FILE_TOOLS = ["list_files", "search_files"];

/* ---------- what is kept ---------- */

type Saved = {
  agent: string;
  session: string | null;
  state: "running" | "idle" | "stopped" | "failed" | "interrupted";
  ended: string | null;
  usage?: LiveUsage;
  apiKey?: boolean;
  pid?: number; // of the turn that is running
  server?: number; // the Forge that runs it
  seen?: string[]; // what agents had done on the intent when our last turn began or ended
};
const base = (home: string, project: string, ref: string) => join(home, "local", "agents", project, ref);

export function savedRun(home: string, project: string, ref: string): Saved | null {
  try {
    const s = JSON.parse(readFileSync(`${base(home, project, ref)}.json`, "utf8")) as Saved;
    return typeof s.agent === "string" ? s : null;
  } catch {
    return null;
  }
}
function save(home: string, project: string, ref: string, s: Saved) {
  const file = `${base(home, project, ref)}.json`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
function readItems(home: string, project: string, ref: string): LiveItem[] {
  const file = `${base(home, project, ref)}.jsonl`;
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line ? [JSON.parse(line) as LiveItem] : [];
      } catch {
        return []; // cut by a crash
      }
    });
}

/* ---------- which agent goes on with an intent ---------- */

/* `claude-code` works inside the page, `claude-code:terminal` in a terminal; one that never runs inside has no suffix */
export const TERMINAL = ":terminal";

export function chosenFor(home: string, project: string, ref: string): string | null {
  try {
    return readFileSync(`${base(home, project, ref)}.agent`, "utf8").trim() || null;
  } catch {
    return savedRun(home, project, ref)?.agent ?? null;
  }
}
export function keepChoice(home: string, project: string, ref: string, id: string) {
  const file = `${base(home, project, ref)}.agent`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${id}\n`, { mode: 0o600 });
  tellView(home, project, ref);
}

/* The user changes the agent of an intent, at any point: the next one goes on from the recorded state. One that was
   working stops. It starts nothing by itself. */
export function chooseFor(home: string, project: string, wanted: unknown, choice: unknown): LiveView {
  const i = getIntent(home, project, wanted);
  openable(i);
  const id = typeof choice === "string" ? choice.replace(TERMINAL, "") : null;
  const agent = installedAgents().find((a) => a.id === id);
  if (!agent) throw new ProjectError("invalid", "that agent is not installed here");
  const inside = agent.inside && choice === agent.id;
  const turn = turns.has(keyOf(home, project, i.ref));
  if (turn && !(inside && savedRun(home, project, i.ref)?.agent === agent.id)) stopLive(home, project, i.ref);
  endTerminalOf(home, project, i.ref);
  keepChoice(home, project, i.ref, String(choice));
  if (inside && !turn) {
    /* what a terminal did until now is known: from here on it is this one's turn */
    const s = savedRun(home, project, i.ref);
    endLeftover(s);
    save(home, project, i.ref, {
      ...(s ?? { ended: null }),
      agent: agent.id,
      session: s?.agent === agent.id ? s.session : null,
      state: !s ? "idle" : s.state === "running" ? "interrupted" : s.state,
      seen: agentActs(home, i).map((a) => a.key),
    });
  }
  const view = liveView(home, project, i.ref);
  tell(keyOf(home, project, i.ref), { type: "view", view });
  return view;
}

const TALK_ITEMS = 20;
const TALK_CHARS = 8_000;
/* the end of the conversation in the page, for an agent that was not in it */
export function talkBefore(home: string, i: IntentView, via: string): { who: string; text: string }[] {
  const s = savedRun(home, i.project, i.ref);
  if (!s || s.agent === via) return [];
  const all = readItems(home, i.project, i.ref)
    .filter((x) => x.kind === "user" || x.kind === "text")
    .slice(-TALK_ITEMS)
    .map((x) => ({ who: x.kind === "user" ? "user" : s.agent, text: x.text }));
  const talk: typeof all = [];
  let size = 0;
  for (const x of all.reverse()) {
    size += x.text.length;
    if (size > TALK_CHARS) break;
    talk.unshift(x);
  }
  return talk;
}

/* the session a terminal can go on with, while the agent still has it */
export function resumable(home: string, project: string, ref: string, agent: string): string | null {
  const s = savedRun(home, project, ref);
  if (!s?.session || s.agent !== agent || !s.ended) return null;
  return Date.now() - Date.parse(s.ended) < RESUME_DAYS * 86_400_000 ? s.session : null;
}

/* ---------- turns ---------- */

type Turn = {
  driver: Driver | null; // null only while it starts
  partial: string;
  activity: LiveItem | null;
  stopping: boolean;
  queue: string[];
  cut: boolean; // Forge is ending: the turn stays as it is, to go on later
  again: boolean; // the user decided something meanwhile: go on when this turn ends
  review: LiveView["review"];
};
/* the version each document was at when the agent took it: one sent since then may have a review to come */
type Since = Partial<Record<DocKind, number>>;
const versionsOf = (i: IntentView): Since => ({ prd: i.requirements?.version, spec: i.spec?.version });
const freshTurn = (review: Turn["review"] = null): Turn => ({
  driver: null,
  partial: "",
  activity: null,
  stopping: false,
  cut: false,
  queue: [],
  again: false,
  review,
});
export type LiveChange =
  { type: "item"; item: LiveItem } | { type: "partial"; text: string } | { type: "view"; view: LiveView };

const turns = new Map<string, Turn>();
export const liveTurns = () => turns.size;
const listeners = new Map<string, Set<(c: LiveChange) => void>>();
export const keyOf = (home: string, project: string, ref: string) => `${home}\n${project}/${ref}`;
const tell = (key: string, c: LiveChange) => {
  for (const fn of listeners.get(key) ?? []) fn(c);
};

export function subscribe(home: string, project: string, ref: string, fn: (c: LiveChange) => void): () => void {
  const key = keyOf(home, project, ref);
  const set = listeners.get(key) ?? new Set();
  listeners.set(key, set.add(fn));
  return () => {
    set.delete(fn);
    if (!set.size && listeners.get(key) === set) listeners.delete(key);
  };
}

/* a turn of a Forge that is gone may still be finishing: two at once would write over each other */
function endLeftover(s: Pick<Saved, "state" | "pid"> | null) {
  if (s?.state !== "running" || !s.pid || process.platform === "win32") return;
  const ps = Bun.spawnSync(["ps", "-p", String(s.pid), "-o", "command="], { stderr: "ignore" });
  /* the number may belong to another program by now */
  if (!/--input-format stream-json|\bagy acp\b|\bcodex app-server\b/.test(ps.stdout.toString())) return;
  try {
    process.kill(s.pid);
  } catch {
    /* it ended meanwhile */
  }
}

/* When a server starts: what one that is gone left running. A reload in development keeps the same process number. */
export function endLeftovers(home: string) {
  for (const child of leftReviews(home)) endLeftover({ state: "running", pid: child });
  const root = join(home, "local", "agents");
  if (!existsSync(root)) return;
  for (const file of new Bun.Glob("*/*.json").scanSync({ cwd: root })) {
    const [project, name] = file.split(/[\\/]/) as [string, string];
    const s = savedRun(home, project, name.slice(0, -".json".length));
    if (s?.server && (s.server === process.pid || !isAlive(s.server))) endLeftover(s);
  }
}
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/* what agents did on the intent: when, through what and which kind of act */
function agentActs(home: string, i: IntentView): { at: string; key: string }[] {
  const acts = intentHistory(home, i.project, i.ref).flatMap((e) =>
    e.ref?.via && isAgent(e.ref.via) ? [{ at: e.at, key: `${e.at} ${e.ref.via} ${e.kind}` }] : [],
  );
  if (isAgent(i.last.via)) acts.push({ at: i.last.at, key: `${i.last.at} ${i.last.via}` });
  return acts;
}

/* Whether another agent (a terminal) did something on this intent since our last turn. Known by the acts and not by
   comparing times: a machine's clock can step back. */
function elsewhere(home: string, i: IntentView): boolean {
  if (turns.has(keyOf(home, i.project, i.ref))) return false;
  const s = savedRun(home, i.project, i.ref);
  const seen = new Set(s?.seen);
  const others = agentActs(home, i).filter((a) => !seen.has(a.key));
  if (s?.state !== "running") return others.length > 0;
  /* a turn that Forge's own end cut could not say what it did: up to its last sign, and time for what it was saving */
  const last = Date.parse(readItems(home, i.project, i.ref).at(-1)?.at ?? "") || 0;
  return others.some((a) => Date.parse(a.at) > last + CUT_MS);
}

/* the agent asking is the one Forge runs in the page now, and not one in a terminal */
export function inPage(home: string, i: IntentView, via: string): boolean {
  const s = savedRun(home, i.project, i.ref);
  return s?.state === "running" && s.agent === via && !!s.server && isAlive(s.server);
}

export function liveView(home: string, project: string, wanted: unknown): LiveView {
  const i = getIntent(home, project, wanted);
  const turn = turns.get(keyOf(home, project, i.ref));
  const s = savedRun(home, project, i.ref);
  return {
    agent: s?.agent ?? null,
    chosen: chosenFor(home, project, i.ref),
    /* it says running and nothing runs: Forge restarted in the middle */
    state: turn
      ? turn.stopping
        ? "stopping"
        : "running"
      : s
        ? s.state === "running"
          ? "interrupted"
          : s.state === "idle" && !s.ended
            ? "none" // chosen, and not started yet
            : s.state
        : "none",
    activity: turn?.activity ?? null,
    queued: turn?.queue ?? [],
    busyElsewhere: i.stage.state === "running" && !isStalled(i, Date.now()) && elsewhere(home, i),
    usage: s?.usage ?? null,
    apiKey: !!s?.apiKey,
    terminal: terminalOf(home, project, i.ref),
    canTerminal,
    review: turn?.review ?? null,
  };
}
export function tellView(home: string, project: string, ref: string) {
  const key = keyOf(home, project, ref);
  if (!listeners.has(key)) return;
  try {
    tell(key, { type: "view", view: liveView(home, project, ref) });
  } catch {
    /* the intent went away meanwhile */
  }
}
export const liveItems = readItems;
export const livePartial = (home: string, project: string, ref: string) =>
  turns.get(keyOf(home, project, ref))?.partial ?? "";

/* the program of the turn: the user's own, unmodified */
function drive(
  home: string,
  project: string,
  agent: string,
  session: string | null,
  message: string,
  byUser: boolean,
  on: TurnEvents,
): Driver {
  const cwd = folderOf(home, project);
  const others = readSettings(home, project).repos.flatMap((r) => (r.found && r.path ? [expand(r.path)] : []));
  const tools = [...FORGE_TOOLS, ...(byUser ? USER_TOOLS : [])];
  const input = { home, project, cwd, folders: others.filter((p) => p !== cwd), session, message, tools };
  if (agent === "antigravity") return acpTurn({ ...input, tools: [...tools, ...FILE_TOOLS] }, on);
  if (agent === "codex") return codexTurn({ ...input, tools: [...tools, ...FILE_TOOLS, "read_file"] }, on);
  return claudeTurn(input, byUser ? [] : USER_TOOLS, on);
}

/* one more line of the conversation */
function add(home: string, project: string, ref: string, x: Omit<LiveItem, "id" | "at">): LiveItem {
  const id = (readItems(home, project, ref).at(-1)?.id ?? 0) + 1;
  const item: LiveItem = { id, at: new Date().toISOString(), ...x };
  const file = `${base(home, project, ref)}.jsonl`;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(item)}\n`, { mode: 0o600 });
  tell(keyOf(home, project, ref), { type: "item", item });
  return item;
}

type More = {
  fresh?: boolean; // once more, in a new session
  since?: Since;
  answering?: DocKind; // what the review found in it
};

/* one turn, from the message to the answer */
function begin(home: string, i: IntentView, agent: string, text: string | null, byUser: boolean, more: More = {}) {
  const { fresh = false, since = versionsOf(i), answering } = more;
  const { project, ref } = i;
  const key = keyOf(home, project, ref);
  const before = savedRun(home, project, ref);
  const session = !fresh && before?.agent === agent ? before.session : null;
  const step = fill(AGENT.resume["go-on"], { intent: ref, project });
  const wrote = text ? `\n\n${fill(AGENT.start["also-wrote"], { text })}` : "";
  const message = session
    ? answering
      ? `${fill(AGENT.resume.reviewed, { go_on: step })}${wrote}`
      : (text ?? (byUser ? step : fill(AGENT.resume.decided, { go_on: step })))
    : `${messageFor(i, agent === "claude-code" ? "forge" : PAGE_SERVER)}${wrote}`;

  const saved: Saved = { ...before, agent, session, state: "running", ended: before?.ended ?? null };
  /* how the other one was paid for says nothing of this one */
  if (before?.agent !== agent) {
    delete saved.usage;
    delete saved.apiKey;
  }
  endLeftover(before);
  endWithForge();
  const turn = freshTurn(answering ? { doc: answering, agent, phase: "answering" } : null);
  turns.set(key, turn);
  const show = () => tellView(home, project, ref);
  if (text && !fresh) add(home, project, ref, { kind: "user", text });

  let told = 0;
  let later: ReturnType<typeof setTimeout> | undefined;
  const partial = () => {
    clearTimeout(later);
    const wait = told + PARTIAL_MS - performance.now();
    if (wait > 0) later = setTimeout(partial, wait);
    else {
      told = performance.now();
      tell(key, { type: "partial", text: turn.partial });
    }
  };
  const on: TurnEvents = {
    session: (id) => {
      if (saved.session === id) return;
      saved.session = id;
      save(home, project, ref, saved);
    },
    apiKey: (yes) => {
      saved.apiKey = yes;
      save(home, project, ref, saved);
    },
    usage: (u) => {
      saved.usage = u;
    },
    partial: (said) => {
      turn.partial = said;
      partial();
    },
    item: (x) => {
      const item = add(home, project, ref, x);
      if (x.kind === "text") {
        clearTimeout(later);
        turn.partial = "";
        tell(key, { type: "partial", text: "" });
      } else {
        turn.activity = item;
        show();
      }
    },
  };
  let driver: Driver;
  try {
    driver = drive(home, project, agent, session, message, byUser, on);
  } catch (e) {
    turns.delete(key);
    throw e;
  }
  turn.driver = driver;
  saved.pid = driver.pid;
  saved.server = process.pid;
  saved.seen = agentActs(home, i).map((a) => a.key);
  save(home, project, ref, saved);
  if (answering) {
    const { version } = docOf(i, answering)!;
    const at = new Date().toISOString();
    setMark(home, project, ref, { doc: answering, version, state: "answering", agent, at, pid: process.pid });
  }
  show();

  void (async () => {
    const { failure, lost } = await driver.end;
    clearTimeout(later);
    turns.delete(key);
    if (turn.cut) return show();
    if (answering) clearMark(home, project, ref);
    /* the agent no longer has that session: once more from the start, since next_step rebuilds the context */
    if (lost && !turn.stopping) {
      save(home, project, ref, { ...saved, session: null, state: "failed" });
      const again = begin(home, i, agent, text, byUser, { fresh: true, since, answering });
      again.queue = turn.queue;
      again.again = turn.again;
      return;
    }
    saved.state = turn.stopping ? "stopped" : failure === null ? "idle" : "failed";
    saved.ended = new Date().toISOString();
    const now = getIntent(home, project, ref);
    saved.seen = agentActs(home, now).map((a) => a.key);
    save(home, project, ref, saved);
    if (turn.stopping) add(home, project, ref, { kind: "note", text: "stopped" });
    else if (failure !== null) add(home, project, ref, { kind: "note", text: "failed", detail: failure.slice(0, 600) });
    const sent = (["prd", "spec"] as const).find(
      (k) => docOf(now, k)?.review.state === "due" && docOf(now, k)!.version !== since[k],
    );
    /* what the user wrote while it worked, then the review of what it sent, then what they decided */
    if (now.status !== "active") show();
    else if (turn.queue.length) begin(home, now, agent, turn.queue.join("\n\n"), true, { since });
    else if (sent && saved.state === "idle") beginReview(home, now, sent);
    else if (turn.again && saved.state === "idle" && toDo(now)) begin(home, now, agent, null, false);
    else show();
  })().catch((e) => {
    turns.delete(key);
    if (answering) clearMark(home, project, ref);
    save(home, project, ref, { ...saved, state: "failed", ended: new Date().toISOString() });
    add(home, project, ref, { kind: "note", text: "failed", detail: String((e as Error).message) });
    show();
  });

  return turn;
}

/* Another agent reads the document, and the one of the conversation deals with what it found: by itself once for each
   document, and whenever the user asks. */
function beginReview(home: string, i: IntentView, kind: DocKind) {
  const { project, ref } = i;
  const key = keyOf(home, project, ref);
  const known = !elsewhere(home, i);
  const { run, agent } = prepareReview(home, project, ref, kind);
  endWithForge();
  const turn = freshTurn({ doc: kind, agent, phase: "running" });
  turns.set(key, turn);
  const show = () => tellView(home, project, ref);
  show();
  void (async () => {
    const failure = await run({
      started: (d) => {
        turn.driver = d;
        if (turn.stopping) d.stop();
      },
      act: (x) => {
        turn.activity = { id: 0, at: new Date().toISOString(), ...x };
        show();
      },
      stopped: () => turn.stopping,
    }).then(
      () => null,
      (e: Error) => e,
    );
    turns.delete(key);
    if (turn.cut) return;
    const now = getIntent(home, project, ref);
    const found = openFindings(now, kind).length;
    if (turn.stopping) add(home, project, ref, { kind: "note", text: "review-stopped" });
    else if (failure) add(home, project, ref, { kind: "note", text: "review-failed" });
    else {
      const n = docOf(now, kind)!.review.last!.findings.length;
      add(home, project, ref, { kind: "note", text: n ? "reviewed" : "review-clean", detail: `${agent} ${n}` });
      /* what the reviewer did is ours: it must not look like someone in a terminal */
      const s = savedRun(home, project, ref);
      if (s && known) save(home, project, ref, { ...s, seen: agentActs(home, now).map((a) => a.key) });
    }
    const chosen = chosenFor(home, project, ref);
    const writer = chosen ? insideOf(chosen) : insideAgent(home, project);
    const said = turn.queue.length ? turn.queue.join("\n\n") : null;
    if (now.status !== "active" || !writer) show();
    else if (found && now.stage.waitingFor === kind && !turn.stopping)
      begin(home, now, writer, said, !!said, { answering: kind });
    else if (said) begin(home, now, writer, said, true);
    else if (turn.again && toDo(now)) begin(home, now, writer, null, false);
    else show();
  })().catch(() => {
    turns.delete(key);
    show();
  });
}

/* the user asks for a review on the page, the first or one more */
export function startReview(home: string, project: string, wanted: unknown, kind: unknown): LiveView {
  if (kind !== "prd" && kind !== "spec") throw new ProjectError("invalid", "review the requirements or the Spec");
  const i = getIntent(home, project, wanted);
  if (turns.has(keyOf(home, project, i.ref))) throw new ProjectError("exists", "the agent is working on this intent");
  if (turns.size >= MAX_TURNS)
    throw new ProjectError("invalid", `${MAX_TURNS} agents are already working; wait for one or stop it`);
  beginReview(home, i, kind);
  return liveView(home, project, i.ref);
}

/* the stage has work for an agent, and nothing waits for the user */
const toDo = (i: IntentView) =>
  i.status === "active" &&
  i.stage.available &&
  i.stage.id !== "construction" &&
  i.stage.id !== "closing" &&
  ["pending", "running", "changes"].includes(i.stage.state) &&
  !waitsBeforeSpec(i);

const insideOf = (chosen: string | null) => installedAgents().find((a) => a.inside && a.id === chosen)?.id;

/* the last one used on the project when it runs here, else the first that does */
function insideAgent(home: string, project: string): string | undefined {
  const here = installedAgents().filter((a) => a.inside);
  const last = lastAgent(home, project);
  return (here.find((a) => a.id === last) ?? here[0])?.id;
}

export type LiveInput = { agent?: unknown; message?: unknown; force?: unknown };

/* Starts the agent, goes on with it, or sends it a message. While it works, a message waits for the turn to end. */
export function startLive(home: string, project: string, wanted: unknown, input: LiveInput): LiveView {
  const i = getIntent(home, project, wanted);
  openable(i);
  if (i.stage.id === "construction" || i.stage.id === "closing")
    throw new ProjectError("invalid", "the construction has controls of its own, on its stage");
  const { message } = input;
  if (message !== undefined && (typeof message !== "string" || !message.trim() || message.length > MESSAGE_MAX))
    throw new ProjectError("invalid", `the message is a text of up to ${MESSAGE_MAX} characters`);
  const text = (message as string | undefined)?.trim() ?? null;
  if (terminalOf(home, project, i.ref))
    throw new ProjectError("invalid", "the agent is in the terminal of this page; go on here first");
  const turn = turns.get(keyOf(home, project, i.ref));
  if (turn) {
    if (text) turn.queue.push(text);
    tell(keyOf(home, project, i.ref), { type: "view", view: liveView(home, project, i.ref) });
    return liveView(home, project, i.ref);
  }
  const agent = chooseAgent(
    home,
    project,
    input.agent ??
      insideOf(chosenFor(home, project, i.ref)) ??
      savedRun(home, project, i.ref)?.agent ??
      insideAgent(home, project),
    false,
  );
  if (!agent.inside)
    throw new ProjectError("invalid", `${agent.name} does not run inside Forge yet; open it in a terminal`);
  if (input.force !== true && liveView(home, project, i.ref).busyElsewhere)
    throw new ProjectError("exists", "another agent seems to be working on this intent");
  if (turns.size >= MAX_TURNS)
    throw new ProjectError("invalid", `${MAX_TURNS} agents are already working; wait for one or stop it`);
  folderOf(home, project);
  rememberAgent(home, project, agent.id);
  keepChoice(home, project, i.ref, agent.id);
  begin(home, i, agent.id, text, true);
  return liveView(home, project, i.ref);
}

/* The construction (build.ts) takes the intent's place among the agents at work: Stop, the limit and the end of Forge
   hold for it, and no conversation runs beside it. */
export function holdTurn(home: string, project: string, ref: string, driver: Driver): () => void {
  const key = keyOf(home, project, ref);
  if (turns.has(key)) throw new ProjectError("exists", "an agent is working on this intent; stop it first");
  if (turns.size >= MAX_TURNS)
    throw new ProjectError("invalid", `${MAX_TURNS} agents are already working; wait for one or stop it`);
  const turn = { ...freshTurn(), driver };
  turns.set(key, turn);
  tellView(home, project, ref);
  return () => {
    if (turns.get(key) === turn) turns.delete(key);
    tellView(home, project, ref);
  };
}

/* asks it to stop, as Esc does in its terminal; after a moment, ends it */
export function stopLive(home: string, project: string, wanted: unknown): LiveView {
  const i = getIntent(home, project, wanted);
  const key = keyOf(home, project, i.ref);
  const turn = turns.get(key);
  if (turn && !turn.stopping) {
    turn.stopping = true;
    turn.queue = [];
    turn.again = false;
    const { driver } = turn;
    try {
      driver?.stop();
    } catch {
      driver?.kill();
    }
    const kill = setTimeout(() => driver?.kill(), STOP_MS);
    void driver?.end.finally(() => clearTimeout(kill)).catch(() => {});
    tell(key, { type: "view", view: liveView(home, project, i.ref) });
  }
  return liveView(home, project, i.ref);
}

/* Runs what the user did on the page, then lets the agent go on by itself (D211): only when it was working inside Forge,
   when the last one on the intent was it and not a terminal, and when the stage has something for it. One turn for each
   act of the user; it never starts another intent. */
export function andGoOn(home: string, project: string, wanted: unknown, act: () => IntentView): IntentView {
  const before = getIntent(home, project, wanted);
  const s = savedRun(home, project, before.ref);
  const ours = !!s && chosenFor(home, project, before.ref) === s.agent && !elsewhere(home, before);
  const after = act();
  const turn = turns.get(keyOf(home, project, before.ref));
  if (turn) turn.again = !turn.stopping;
  else if (ours && after.stage.state !== "running" && toDo(after) && turns.size < MAX_TURNS)
    try {
      begin(home, after, s!.agent, null, false);
    } catch {
      /* the decision is saved; the page offers to go on */
    }
  return after;
}

/* before the server ends or restarts */
export function stopAllLive() {
  stopAllTerminals();
  for (const t of turns.values()) {
    t.cut = true;
    t.driver?.kill();
  }
}
/* a signal ends the process without its "exit" event, and the agents would go on alone */
let watching = false;
export function endWithForge() {
  if (watching) return;
  watching = true;
  process.on("exit", stopAllLive);
  for (const [signal, n] of [
    ["SIGINT", 2],
    ["SIGTERM", 15],
    ["SIGHUP", 1],
  ] as const)
    process.on(signal, () => process.exit(128 + n));
}
