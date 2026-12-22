/* Intents, the unit of the software factory (D195-D208): from an idea, a Forge task or an issue to an approved PRD.
     projects/<id>/work/<number>-<slug>/intent.yaml   the intent: origin, profile, the state of each stage, decisions
                                       /issue.md      the issue it started from, as it was then
   These functions are the only writers: the API, the CLI and the MCP server call them. Forge stores, validates and
   says where an intent stands; the thinking is the agent's. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity, readActivity, type ScopedEvent } from "../projects/activity.ts";
import { isLoose } from "../projects/areas.ts";
import { readMachineName, readProjects } from "../projects/home.ts";
import { isoNow, ProjectError, pulseFile, slugify } from "../projects/projects.ts";
import { readSettings } from "../projects/settings.ts";
import { readBoard } from "../projects/tasks.ts";
import { fetchIssue, type IssueSnapshot, parseIssueLink, sameIssue } from "./issues.ts";
import { withLock } from "./lock.ts";
import {
  type Actor,
  AVAILABLE,
  type Decision,
  type IntentFile,
  type IntentView,
  type Origin,
  PROFILES,
  type Profile,
  type Proposal,
  STAGES,
  STATES,
  type StageId,
  type StageRecord,
  type StageView,
  type State,
  TYPES,
  type WorkType,
} from "./types.ts";

export * from "./types.ts";

const DIR_RE = /^(\d{4,6})-([a-z0-9][a-z0-9-]{0,63})$/;
const TITLE_MAX = 160;
const IDEA_MAX = 20_000;
const REASON_MAX = 600;

/* ---------- files ---------- */

const checkProject = (home: string, project: string) => {
  if (isLoose(project))
    throw new ProjectError("invalid", "an intent needs a project; move the task to a project first");
  if (!existsSync(pulseFile(home, project))) throw new ProjectError("not-found", `no project "${project}"`);
};
const workDir = (home: string, project: string) => join(home, "projects", project, "work");

function folders(home: string, project: string): string[] {
  try {
    return readdirSync(workDir(home, project))
      .filter((n) => DIR_RE.test(n))
      .sort();
  } catch {
    return [];
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/* Reads what a person or another version may have touched: throws with the reason instead of guessing. */
function parseIntent(text: string): IntentFile {
  let raw: unknown;
  try {
    raw = Bun.YAML.parse(text);
  } catch (e) {
    throw new Error(`intent.yaml is not valid YAML: ${(e as Error).message}`);
  }
  if (!isObject(raw)) throw new Error("intent.yaml is empty");
  if (typeof raw.schema !== "number" || raw.schema > 1)
    throw new Error("intent.yaml was written by a newer Forge; update this one");
  if (typeof raw.title !== "string" || !raw.title) throw new Error("intent.yaml has no title");
  if (!isObject(raw.origin) || !["idea", "task", "github", "gitlab"].includes(raw.origin.kind as string))
    throw new Error("intent.yaml has no valid origin");
  if (raw.profile !== null && raw.profile !== undefined && !PROFILES.includes(raw.profile as Profile))
    throw new Error(`unknown profile "${String(raw.profile)}"`);
  const has = (o: unknown, ...keys: string[]) => isObject(o) && keys.every((k) => typeof o[k] === "string");
  const o = raw.origin;
  if (
    !(o.kind === "idea"
      ? has(o, "text")
      : o.kind === "task"
        ? has(o, "task", "title")
        : has(o, "url", "title") && typeof o.number === "number")
  )
    throw new Error("intent.yaml has an incomplete origin");
  for (const k of ["created", "last"])
    if (!has(raw[k], "at", "via", "machine")) throw new Error(`intent.yaml has no valid "${k}"`);
  const stages: Partial<Record<StageId, StageRecord>> = {};
  if (!isObject(raw.stages)) throw new Error("intent.yaml has no stages");
  for (const id of STAGES) {
    const s = raw.stages[id];
    if (s === undefined) continue;
    if (!isObject(s) || !STATES.includes(s.state as State)) throw new Error(`stage "${id}" has no valid state`);
    stages[id] = s as StageRecord;
  }
  const p = raw.proposal;
  const proposal =
    has(p, "title", "reason", "at", "via", "machine") &&
    PROFILES.includes((p as Proposal).profile) &&
    TYPES.includes((p as Proposal).type)
      ? (p as Proposal)
      : undefined;
  return {
    ...(raw as unknown as IntentFile),
    proposal,
    status: raw.status === "canceled" ? "canceled" : "active",
    profile: (raw.profile as Profile | undefined) ?? null,
    type: TYPES.includes(raw.type as WorkType) ? (raw.type as WorkType) : null,
    stages,
    decisions: Array.isArray(raw.decisions)
      ? raw.decisions.filter((d): d is Decision => has(d, "what", "verdict", "at"))
      : [],
  };
}

const fileOf = (home: string, project: string, folder: string) => join(workDir(home, project), folder, "intent.yaml");

function writeIntent(home: string, project: string, folder: string, data: IntentFile) {
  const file = fileOf(home, project, folder);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${Bun.YAML.stringify(data, null, 2)}\n`);
  renameSync(tmp, file);
}

/* ---------- views ---------- */

function stageViews(it: IntentFile): StageView[] {
  return STAGES.map((id) => {
    const s = it.stages[id];
    return {
      id,
      state: s?.state ?? "pending",
      at: s?.at ?? null,
      waitingFor: s?.state === "waiting" ? (s.waiting_for ?? null) : null,
      reason: s?.reason ?? null,
      /* the other profiles stop after the triage for now (C24) */
      available: AVAILABLE.includes(id) && (id === "triage" || !it.profile || it.profile === "feature"),
    };
  });
}

function view(project: string, folder: string, it: IntentFile): IntentView {
  const [, id, slug] = DIR_RE.exec(folder)!;
  const stages = stageViews(it);
  const current = stages.find((s) => s.state !== "done" && s.state !== "skipped") ?? stages.at(-1)!;
  return {
    id: id!,
    ref: folder,
    slug: slug!,
    project,
    title: it.title,
    status: it.status,
    profile: it.profile,
    type: it.type,
    origin: it.origin,
    stages,
    stage: current,
    needsYou: it.status === "active" && (current.state === "waiting" || current.state === "blocked"),
    proposal: it.proposal ?? null,
    decisions: it.decisions,
    created: it.created,
    last: it.last,
    invalid: null,
  };
}

function invalidView(project: string, folder: string, reason: string): IntentView {
  const [, id, slug] = DIR_RE.exec(folder)!;
  const stages = STAGES.map(
    (s): StageView => ({
      id: s,
      state: "pending",
      at: null,
      waitingFor: null,
      reason: null,
      available: false,
    }),
  );
  return {
    id: id!,
    ref: folder,
    slug: slug!,
    project,
    title: slug!,
    status: "active",
    profile: null,
    type: null,
    origin: { kind: "idea", text: "" },
    stages,
    stage: stages[0]!,
    needsYou: false,
    proposal: null,
    decisions: [],
    created: { at: "", who: "", via: "", machine: "" },
    last: { at: "", via: "", machine: "" },
    invalid: reason,
  };
}

function load(home: string, project: string, folder: string): IntentView {
  try {
    return view(project, folder, parseIntent(readFileSync(fileOf(home, project, folder), "utf8")));
  } catch (e) {
    return invalidView(project, folder, (e as Error).message);
  }
}

/* those waiting for the dev first, then the latest activity */
const order = (a: IntentView, b: IntentView) =>
  Number(b.needsYou) - Number(a.needsYou) || (Date.parse(b.last.at) || 0) - (Date.parse(a.last.at) || 0);

export function listIntents(home: string, project: string): IntentView[] {
  checkProject(home, project);
  return folders(home, project)
    .filter((f) => existsSync(fileOf(home, project, f)))
    .map((f) => load(home, project, f))
    .sort(order);
}

export function listIntentsAcross(home: string, projects: string[]): IntentView[] {
  return projects.flatMap((p) => listIntents(home, p)).sort(order);
}

/* "0012" or "0012-slug" → the folder; an ambiguous number (two offline machines, S7) lists the candidates */
function folderOf(home: string, project: string, ref: unknown): string {
  checkProject(home, project);
  if (typeof ref !== "string" || !ref.trim()) throw new ProjectError("invalid", "the intent is required");
  const r = ref.trim().toLowerCase();
  const all = folders(home, project).filter((f) => existsSync(fileOf(home, project, f)));
  if (all.includes(r)) return r;
  const number = /^\d{1,6}$/.test(r) ? r.padStart(4, "0") : null;
  const hits = number ? all.filter((f) => DIR_RE.exec(f)![1] === number) : [];
  if (hits.length > 1)
    throw new ProjectError("invalid", `"${ref}" is more than one intent: ${hits.join(", ")}; use the full name`);
  if (!hits.length) throw new ProjectError("not-found", `no intent "${ref}" in ${project}`);
  return hits[0]!;
}

export function getIntent(home: string, project: string, ref: unknown): IntentView {
  return load(home, project, folderOf(home, project, ref));
}

/* an intent named without its project (the CLI, an agent): the only one with that number or name */
export function findIntent(home: string, ref: string): { project: string; ref: string } {
  const hits: { project: string; ref: string }[] = [];
  for (const p of readProjects(home)) {
    try {
      hits.push({ project: p.id, ref: folderOf(home, p.id, ref) });
    } catch (e) {
      if (!(e instanceof ProjectError) || e.code === "invalid") throw e;
    }
  }
  if (hits.length > 1)
    throw new ProjectError(
      "invalid",
      `"${ref}" exists in more than one project (${hits.map((h) => h.project).join(", ")}); say which project`,
    );
  if (!hits.length) throw new ProjectError("not-found", `no intent "${ref}"`);
  return hits[0]!;
}

/* the intent a task started: the active one, else the latest (C4). Derived from the origin; the task knows nothing. */
export function intentOfTask(home: string, project: string, task: string): IntentView | null {
  if (isLoose(project)) return null;
  const mine = listIntents(home, project).filter((i) => i.origin.kind === "task" && i.origin.task === task);
  return mine.find((i) => i.status === "active") ?? mine[0] ?? null;
}

/* the active intent that started from this issue */
export function intentOfIssue(home: string, project: string, url: string): IntentView | null {
  return (
    listIntents(home, project).find(
      (i) =>
        i.status === "active" &&
        !i.invalid &&
        (i.origin.kind === "github" || i.origin.kind === "gitlab") &&
        sameIssue(i.origin.url, url),
    ) ?? null
  );
}

/* the issue as it was imported, with its header; null without one */
export function readIssue(home: string, project: string, ref: unknown): string | null {
  const file = join(workDir(home, project), folderOf(home, project, ref), "issue.md");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/* the project's activity about this intent, newest first */
export function intentHistory(home: string, project: string, ref: unknown): ScopedEvent[] {
  const folder = folderOf(home, project, ref);
  return readActivity(home, project, Number.MAX_SAFE_INTEGER).filter((e) => e.ref?.intent === folder);
}

/* ---------- writes ---------- */

const stamp = (home: string, by: Actor) => ({ at: isoNow(), via: by.via, machine: readMachineName(home) });

function oneLine(v: unknown, what: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new ProjectError("invalid", `${what} is required`);
  const clean = v.trim().replace(/\s+/g, " ");
  if (clean.length > max) throw new ProjectError("invalid", `${what} takes up to ${max} characters`);
  return clean;
}

function pick<T extends string>(v: unknown, of: readonly T[], what: string): T {
  if (!of.includes(v as T)) throw new ProjectError("invalid", `${what} is one of: ${of.join(", ")}`);
  return v as T;
}

/* An idea is only its description: the title comes from its first sentence, without the markdown, cut at a word. */
const AUTO_TITLE = 80;
export function titleFrom(idea: string): string {
  const lines = idea.split("\n").map((l) =>
    l
      .replace(/^\s*(?:#{1,6}\s+|>\s*|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*`~]+/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
  const line = lines.find((l) => /[\p{L}\p{N}]/u.test(l)) ?? "";
  const sentence = (/^(.+?[.!?])(?:\s|$)/u.exec(line)?.[1] ?? line).replace(/[.:;,]+$/, "");
  if (!sentence) return "Idea";
  if ([...sentence].length <= AUTO_TITLE) return sentence;
  const cut = [...sentence].slice(0, AUTO_TITLE - 1).join("");
  return `${cut.replace(/\s+\S*$/, "") || cut}…`;
}

export type CreateInput = {
  title?: unknown;
  idea?: unknown;
  task?: unknown;
  issue?: unknown;
  profile?: unknown;
  type?: unknown;
};

const needFolder = (home: string, project: string) => {
  if (!readSettings(home, project).folder?.exists)
    throw new ProjectError(
      "invalid",
      "this project has no folder on this machine, where the agent works; set it in the project's settings",
    );
};

/* What the page, the CLI and the agents call: with an issue's link, the issue is read first, so a failure leaves no
   intent behind (S36). The other origins need no waiting. */
export async function startIntent(
  home: string,
  project: string,
  input: CreateInput,
  by: Actor,
): Promise<{ intent: IntentView; existing: boolean }> {
  if (input.issue === undefined || input.issue === null) return createIntent(home, project, input, by);
  checkProject(home, project);
  needFolder(home, project);
  if (input.idea || input.task) throw new ProjectError("invalid", ONE_ORIGIN);
  const link = parseIssueLink(input.issue);
  const running = intentOfIssue(home, project, link.url);
  if (running) return { intent: running, existing: true };
  return createIntent(home, project, input, by, await fetchIssue(home, project, link));
}
const ONE_ORIGIN = "an intent has one origin: an idea, a task or an issue";

/* Creates an intent, or returns the one already in progress for the task (C5). `profile` and `type` are given only when
   the dev already confirmed them in a conversation: the triage is then done (S12). */
export function createIntent(
  home: string,
  project: string,
  input: CreateInput,
  by: Actor,
  issue?: IssueSnapshot,
): { intent: IntentView; existing: boolean } {
  checkProject(home, project);
  needFolder(home, project);
  if ((input.profile === undefined) !== (input.type === undefined))
    throw new ProjectError("invalid", "profile and type go together");
  const profile = input.profile === undefined ? null : pick(input.profile, PROFILES, "profile");
  const type = input.type === undefined ? null : pick(input.type, TYPES, "type");

  let origin: Origin;
  let title: string;
  if (issue) {
    const { kind, url, number } = issue;
    title = input.title ? oneLine(input.title, "the title", TITLE_MAX) : issue.title.slice(0, TITLE_MAX);
    origin = { kind, url, number, title: issue.title, imported: isoNow() };
  } else if (input.task !== undefined && input.task !== null) {
    if (input.idea) throw new ProjectError("invalid", ONE_ORIGIN);
    const task = readBoard(home, project).tasks.find((x) => x.id === input.task);
    if (!task) throw new ProjectError("not-found", `no task "${String(input.task)}" in ${project}`);
    title = input.title ? oneLine(input.title, "the title", TITLE_MAX) : task.title.slice(0, TITLE_MAX);
    origin = { kind: "task", task: task.id, title: task.title };
  } else {
    const idea = input.idea ?? "";
    if (typeof idea !== "string" || idea.length > IDEA_MAX)
      throw new ProjectError("invalid", `the idea takes up to ${IDEA_MAX} characters`);
    if (!input.title && !idea.trim()) throw new ProjectError("invalid", "say what you want to solve");
    title = input.title ? oneLine(input.title, "the title", TITLE_MAX) : titleFrom(idea);
    origin = { kind: "idea", text: idea.trim() };
  }

  return withLock(home, `${project}.intents`, () => {
    if (origin.kind === "task") {
      const running = intentOfTask(home, project, origin.task);
      if (running?.status === "active") return { intent: running, existing: true };
    }
    if (origin.kind === "github" || origin.kind === "gitlab") {
      const running = intentOfIssue(home, project, origin.url);
      if (running) return { intent: running, existing: true };
    }
    /* never reused: canceled intents stay in work/ (C3) */
    const last = Math.max(0, ...folders(home, project).map((f) => Number(DIR_RE.exec(f)![1])));
    const folder = `${String(last + 1).padStart(4, "0")}-${slugify(title)}`;
    const at = stamp(home, by);
    const done: StageRecord = { state: "done", at: at.at };
    const data: IntentFile = {
      schema: 1,
      title,
      status: "active",
      profile,
      type,
      origin,
      stages: {
        triage: profile ? done : { state: "pending", at: at.at },
        interview: { state: "pending", at: null },
        prd: { state: "pending", at: null },
      },
      decisions: profile ? [{ what: "triage", verdict: "approved", who: readUserName(home) ?? "", ...at }] : [],
      created: { ...at, who: readUserName(home) ?? "" },
      last: at,
    };
    mkdirSync(join(workDir(home, project), folder), { recursive: true });
    if (issue) writeFileSync(join(workDir(home, project), folder, "issue.md"), issue.text);
    writeIntent(home, project, folder, data);
    logActivity(home, project, {
      kind: "intent.created",
      ref: {
        intent: folder,
        title,
        via: by.via,
        ...(origin.kind === "task" ? { task: origin.task } : {}),
      },
    });
    return { intent: view(project, folder, data), existing: false };
  });
}

/* every other write: re-reads under the lock, changes, records who touched it last. `fn` answers false when there is
   nothing to write. */
function change(
  home: string,
  project: string,
  ref: unknown,
  by: Actor,
  fn: (it: IntentFile, folder: string) => undefined | false,
) {
  const folder = folderOf(home, project, ref);
  return withLock(home, `${project}.intents`, () => {
    let it: IntentFile;
    try {
      it = parseIntent(readFileSync(fileOf(home, project, folder), "utf8"));
    } catch (e) {
      throw new ProjectError("invalid", `${folder}: ${(e as Error).message}`);
    }
    if (fn(it, folder) !== false) {
      it.last = stamp(home, by);
      writeIntent(home, project, folder, it);
    }
    return { view: view(project, folder, it), folder };
  });
}

/* C15: out of the active list, readable, and back to the same stage when reopened */
export function cancelIntent(home: string, project: string, ref: unknown, by: Actor): IntentView {
  const r = change(home, project, ref, by, (it) => {
    if (it.status === "canceled") throw new ProjectError("invalid", "this intent is already canceled");
    it.status = "canceled";
    return undefined;
  });
  logActivity(home, project, { kind: "intent.canceled", ref: { intent: r.folder, title: r.view.title, via: by.via } });
  return r.view;
}

export function reopenIntent(home: string, project: string, ref: unknown, by: Actor): IntentView {
  const r = change(home, project, ref, by, (it, folder) => {
    if (it.status === "active") throw new ProjectError("invalid", "this intent is not canceled");
    if (it.origin.kind === "task") {
      const other = intentOfTask(home, project, it.origin.task);
      if (other?.status === "active" && other.ref !== folder)
        throw new ProjectError("exists", `its task already has another intent in progress: ${other.ref}`);
    }
    if (it.origin.kind === "github" || it.origin.kind === "gitlab") {
      const other = intentOfIssue(home, project, it.origin.url);
      if (other && other.ref !== folder)
        throw new ProjectError("exists", `its issue already has another intent in progress: ${other.ref}`);
    }
    it.status = "active";
    return undefined;
  });
  logActivity(home, project, { kind: "intent.reopened", ref: { intent: r.folder, title: r.view.title, via: by.via } });
  return r.view;
}

/* ---------- triage ---------- */

const active = (it: IntentFile) => {
  if (it.status === "canceled")
    throw new ProjectError("invalid", "this intent is canceled; the user can reopen it first");
};
const inTriage = (it: IntentFile) => {
  active(it);
  if (it.stages.triage?.state === "done")
    throw new ProjectError("invalid", `the triage is already decided: ${it.profile} · ${it.type}`);
};

/* An agent is at work on the current stage: a stage not started becomes `running`, one running shows it is alive.
   What waits for the dev is left exactly as it is (C21). */
export function startStage(home: string, project: string, ref: unknown, by: Actor): IntentView {
  return change(home, project, ref, by, (it, folder) => {
    const now = view(project, folder, it).stage;
    if (it.status === "canceled" || !now.available) return false;
    if (now.state === "pending") {
      it.stages[now.id] = { state: "running", at: isoNow() };
      return undefined;
    }
    return now.state === "running" || now.state === "changes" ? undefined : false;
  }).view;
}

export type ProposalInput = { profile?: unknown; type?: unknown; title?: unknown; reason?: unknown };

/* C23: the agent suggests, and the intent waits for the dev. A new suggestion replaces the one still open. */
export function proposeProfile(
  home: string,
  project: string,
  ref: unknown,
  input: ProposalInput,
  by: Actor,
): IntentView {
  const profile = pick(input.profile, PROFILES, "profile");
  const type = pick(input.type, TYPES, "type");
  const reason = oneLine(input.reason, "the reason", REASON_MAX);
  const title = input.title === undefined ? null : oneLine(input.title, "the title", TITLE_MAX);
  const r = change(home, project, ref, by, (it) => {
    inTriage(it);
    it.proposal = { profile, type, title: title ?? it.title, reason, ...stamp(home, by) };
    it.stages.triage = { state: "waiting", at: isoNow(), waiting_for: "profile" };
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.proposed",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: `${profile} · ${type}`,
  });
  return r.view;
}

export type DecisionInput = { what?: unknown; verdict?: unknown; profile?: unknown; type?: unknown; title?: unknown };

/* The dev's decision on what the intent waits for. For the triage it carries the profile and the type they saw, never
   "whatever is proposed now": a suggestion that changed meanwhile cannot be approved by accident. */
export function decide(home: string, project: string, ref: unknown, input: DecisionInput, by: Actor): IntentView {
  pick(input.what, ["triage"] as const, "what");
  if (input.verdict !== undefined) pick(input.verdict, ["approved"] as const, "the verdict on the triage");
  const profile = pick(input.profile, PROFILES, "profile");
  const type = pick(input.type, TYPES, "type");
  const title = input.title === undefined ? null : oneLine(input.title, "the title", TITLE_MAX);
  const r = change(home, project, ref, by, (it) => {
    inTriage(it);
    const at = stamp(home, by);
    it.profile = profile;
    it.type = type;
    if (title) it.title = title; // the folder keeps its name, which every link uses
    it.stages.triage = { state: "done", at: at.at };
    it.decisions.push({ what: "triage", verdict: "approved", who: readUserName(home) ?? "", ...at });
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.profile",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: `${profile} · ${type}`,
  });
  return r.view;
}
