/* An agent working inside Forge (D211): the UI's server runs the user's own CLI, unmodified and with the user's own
   sign-in, in its structured mode, and the page draws the conversation. Forge never reads the agent's credentials.

   One process per turn, always resuming the same session: nothing stays running between turns, and a restart of Forge
   loses at most the turn in progress. The conversation stays in local/agents/, which never syncs. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { serverCommand } from "../mcp/install.ts";
import { ProjectError } from "../projects/projects.ts";
import { expand, readSettings } from "../projects/settings.ts";
import { chooseAgent, folderOf, installedAgents, lastAgent, messageFor, openable, rememberAgent } from "./agents.ts";
import { getIntent, type IntentView, intentHistory } from "./intents.ts";
import { canTerminal, endTerminalOf, stopAllTerminals, terminalOf } from "./terminal.ts";
import { isStalled, type LiveItem, type LiveUsage, type LiveView } from "./types.ts";

const MAX_TURNS = 3; // at once, across projects: plan limits assume one person's use
const MESSAGE_MAX = 20_000;
const STOP_MS = 3_000;
const CUT_MS = 10_000;
const RESUME_DAYS = 20; // agents clean up old sessions; next_step rebuilds the context anyway
const PARTIAL_MS = 80;

/* what every turn may use: reading the project's folders and these tools of Forge */
const READ_TOOLS = ["Read", "Glob", "Grep"];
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
  "propose_split",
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

const EMBEDDED = `You run inside the Forge page of this intent, not in a terminal. Beside this conversation the page shows the intent, and it draws questions, suggestions and lists as forms the user fills in or confirms. So after you deliver something, do not repeat it here: end with one short sentence. Do not tell the user to open the Forge UI, a terminal or another agent. When next_step says to ask the user, the page is already asking: stop there, unless the user wrote to you. Record a decision or an answer only from what the user wrote in this conversation. You can read the project's files and cannot change them.`;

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
  proc: ReturnType<typeof spawnAgent>;
  partial: string;
  activity: LiveItem | null;
  stopping: boolean;
  queue: string[];
  cut: boolean; // Forge is ending: the turn stays as it is, to go on later
  again: boolean; // the user decided something meanwhile: go on when this turn ends
};
export type LiveChange =
  { type: "item"; item: LiveItem } | { type: "partial"; text: string } | { type: "view"; view: LiveView };

const turns = new Map<string, Turn>();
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
function endLeftover(s: Saved | null) {
  if (s?.state !== "running" || !s.pid || process.platform === "win32") return;
  const ps = Bun.spawnSync(["ps", "-p", String(s.pid), "-o", "command="], { stderr: "ignore" });
  /* the number may belong to another program by now */
  if (!ps.stdout.toString().includes("--input-format stream-json")) return;
  try {
    process.kill(s.pid);
  } catch {
    /* it ended meanwhile */
  }
}

const isAgent = (via: string) => via !== "ui" && via !== "cli";

/* When a server starts: what one that is gone left running. A reload in development keeps the same process number. */
export function endLeftovers(home: string) {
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

/* ---------- the CLI ---------- */

function spawnAgent(home: string, project: string, session: string | null, byUser: boolean) {
  const forge = (names: string[]) => names.map((n) => `mcp__forge__${n}`);
  const [command, ...args] = serverCommand();
  const mcp = { mcpServers: { forge: { command, args, env: { FORGE_HOME: resolve(home) } } } };
  const cwd = folderOf(home, project);
  const others = readSettings(home, project).repos.flatMap((r) => (r.found && r.path ? [expand(r.path)] : []));
  const cmd = [
    Bun.which("claude", { PATH: process.env.PATH ?? "" }) ?? "claude",
    "-p",
    ...["--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"],
    /* no settings, hooks or commands that a project's folder may bring, and no file outside the folders given */
    "--restricted",
    ...["--tools", READ_TOOLS.join(",")],
    ...["--permission-mode", "manual", "--permission-prompts", "none"],
    ...["--allowedTools", forge([...FORGE_TOOLS, ...(byUser ? USER_TOOLS : [])]).join(",")],
    ...(byUser ? [] : ["--disallowedTools", forge(USER_TOOLS).join(",")]),
    ...["--strict-mcp-config", "--mcp-config", JSON.stringify(mcp)],
    ...["--append-system-prompt", EMBEDDED],
    ...others.filter((p) => p !== cwd).flatMap((p) => ["--add-dir", p]),
    ...(session ? ["--resume", session] : []),
  ];
  /* a Forge started from inside an agent's own terminal must not look like a part of that session */
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "CLAUDECODE"));
  return Bun.spawn(cmd, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
}

const isRecord = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null;

/* a tool call, in Forge's words: which kind, and on what */
function toolItem(name: string, input: unknown, cwd: string): Omit<LiveItem, "id" | "at"> {
  const v = isRecord(input) ? input : {};
  if (name.startsWith("mcp__forge__")) return { kind: "tool", tool: name.slice("mcp__forge__".length), text: "" };
  const path = typeof v.file_path === "string" ? v.file_path : typeof v.path === "string" ? v.path : "";
  const near = path ? relative(cwd, path) || "." : "";
  const text = typeof v.pattern === "string" ? v.pattern : near.startsWith("..") ? path : near;
  return { kind: "tool", tool: name === "Read" ? "read" : name === "Glob" || name === "Grep" ? "search" : name, text };
}

/* one turn, from the message to the answer */
function begin(home: string, i: IntentView, agent: string, text: string | null, byUser: boolean, fresh = false) {
  const { project, ref } = i;
  const key = keyOf(home, project, ref);
  const before = savedRun(home, project, ref);
  const session = !fresh && before?.agent === agent ? before.session : null;
  const step = `Call next_step for intent ${ref} of project ${project} and go on. Another agent may have worked on it since: trust what it returns over what you remember.`;
  const message = session
    ? (text ?? (byUser ? step : `The user decided or answered in the Forge page. ${step}`))
    : `${messageFor(i)}${text ? `\n\nThe user also wrote:\n${text}` : ""}`;

  const saved: Saved = { ...before, agent, session, state: "running", ended: before?.ended ?? null };
  endLeftover(before);
  endWithForge();
  const proc = spawnAgent(home, project, session, byUser);
  saved.pid = proc.pid;
  saved.server = process.pid;
  saved.seen = agentActs(home, i).map((a) => a.key);
  save(home, project, ref, saved);
  const turn: Turn = { proc, partial: "", activity: null, stopping: false, cut: false, queue: [], again: false };
  turns.set(key, turn);
  let next = (readItems(home, project, ref).at(-1)?.id ?? 0) + 1;
  const add = (x: Omit<LiveItem, "id" | "at">) => {
    const item: LiveItem = { id: next++, at: new Date().toISOString(), ...x };
    appendFileSync(`${base(home, project, ref)}.jsonl`, `${JSON.stringify(item)}\n`, { mode: 0o600 });
    tell(key, { type: "item", item });
    return item;
  };
  const show = () => {
    try {
      tell(key, { type: "view", view: liveView(home, project, ref) });
    } catch {
      /* the intent went away meanwhile */
    }
  };
  if (text && !fresh) add({ kind: "user", text });
  show();

  const cwd = folderOf(home, project);
  let told = 0;
  let later: ReturnType<typeof setTimeout> | undefined;
  const partial = () => {
    clearTimeout(later);
    const wait = told + PARTIAL_MS - Date.now();
    if (wait > 0) later = setTimeout(partial, wait);
    else {
      told = Date.now();
      tell(key, { type: "partial", text: turn.partial });
    }
  };
  let said = false;
  let failure: string | null = null;
  let finished = false;
  const read = (m: Record<string, any>) => {
    if (typeof m.session_id === "string" && m.type !== "result") saved.session = m.session_id;
    if (m.type === "system" && m.subtype === "init") {
      saved.apiKey = typeof m.apiKeySource === "string" && m.apiKeySource !== "none";
      save(home, project, ref, saved);
    } else if (m.type === "stream_event" && !m.parent_tool_use_id) {
      const e = m.event;
      if (e?.type === "message_start") turn.partial = "";
      else if (e?.type === "content_block_delta" && e.delta?.type === "text_delta") {
        turn.partial += e.delta.text;
        partial();
      }
    } else if (m.type === "assistant" && Array.isArray(m.message?.content)) {
      said = true;
      for (const c of m.message.content) {
        if (c.type === "text" && c.text.trim()) {
          clearTimeout(later);
          turn.partial = "";
          add({ kind: "text", text: c.text.trim() });
          tell(key, { type: "partial", text: "" });
        } else if (c.type === "tool_use") {
          turn.activity = add(toolItem(c.name, c.input, cwd));
          show();
        }
      }
    } else if (m.type === "rate_limit_event") {
      const w = m.rate_limit_info?.unifiedWindows;
      const part = (x: any) => (typeof x?.utilization === "number" ? Math.round(x.utilization * 100) : null);
      if (w) saved.usage = { session: part(w.five_hour), week: part(w.seven_day) };
    } else if (m.type === "result") {
      finished = true;
      if (m.is_error)
        failure = String(m.result ?? m.errors?.[0] ?? "").trim() || (m.subtype === "success" ? "" : String(m.subtype));
      proc.stdin.end();
    }
  };

  void (async () => {
    const stderr = new Response(proc.stderr).text();
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        try {
          const m = JSON.parse(line);
          if (isRecord(m)) read(m);
        } catch {
          /* a line that is not a message */
        }
      }
    }
    await proc.exited;
    if (!finished || failure !== null) {
      const why = (await stderr).trim();
      failure = [failure, why].find((x) => x && x !== "error_during_execution") ?? failure ?? "";
    }
    clearTimeout(later);
    turns.delete(key);
    if (turn.cut) return show();
    /* the agent no longer has that session: once more from the start, since next_step rebuilds the context */
    if (session && !said && !turn.stopping && failure?.includes("No conversation found")) {
      save(home, project, ref, { ...saved, session: null, state: "failed" });
      const again = begin(home, i, agent, text, byUser, true);
      again.queue = turn.queue;
      again.again = turn.again;
      return;
    }
    saved.state = turn.stopping ? "stopped" : failure === null ? "idle" : "failed";
    saved.ended = new Date().toISOString();
    const now = getIntent(home, project, ref);
    saved.seen = agentActs(home, now).map((a) => a.key);
    save(home, project, ref, saved);
    if (turn.stopping) add({ kind: "note", text: "stopped" });
    else if (failure !== null) add({ kind: "note", text: "failed", detail: failure.slice(0, 600) });
    /* what the user wrote while it worked, then what they decided */
    if (now.status !== "active") show();
    else if (turn.queue.length) begin(home, now, agent, turn.queue.join("\n\n"), true);
    else if (turn.again && saved.state === "idle" && toDo(now)) begin(home, now, agent, null, false);
    else show();
  })().catch((e) => {
    turns.delete(key);
    save(home, project, ref, { ...saved, state: "failed", ended: new Date().toISOString() });
    add({ kind: "note", text: "failed", detail: String((e as Error).message) });
    show();
  });

  try {
    proc.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: message } })}\n`);
    void proc.stdin.flush();
  } catch {
    /* it left at once: its exit tells why */
  }
  return turn;
}

/* the stage has work for an agent, and nothing waits for the user */
const toDo = (i: IntentView) =>
  i.status === "active" && i.stage.available && (i.stage.state === "pending" || i.stage.state === "running");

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

/* asks it to stop, as Esc does in its terminal; after a moment, ends it */
export function stopLive(home: string, project: string, wanted: unknown): LiveView {
  const i = getIntent(home, project, wanted);
  const key = keyOf(home, project, i.ref);
  const turn = turns.get(key);
  if (turn && !turn.stopping) {
    turn.stopping = true;
    turn.queue = [];
    turn.again = false;
    try {
      const request = { type: "control_request", request_id: "stop", request: { subtype: "interrupt" } };
      turn.proc.stdin.write(`${JSON.stringify(request)}\n`);
      void turn.proc.stdin.flush();
    } catch {
      turn.proc.kill();
    }
    const kill = setTimeout(() => turn.proc.kill(), STOP_MS);
    void turn.proc.exited.then(() => clearTimeout(kill));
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
  else if (ours && after.stage.state === "pending" && toDo(after) && turns.size < MAX_TURNS)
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
    t.proc.kill();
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
