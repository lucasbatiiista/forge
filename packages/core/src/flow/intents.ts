/* Intents, the unit of the software factory (D195-D208): from an idea, a Forge task or an issue to an approved plan.
     projects/<id>/work/<number>-<slug>/intent.yaml   the intent: origin, profile, the state of each stage, decisions
                                       /issue.md      the issue it started from, as it was then
                                       /prd.md        its requirements (prd.ts)
                                       /spec.md       its Spec (prd.ts); the work plan is in intent.yaml (plan.ts)
                                       /reviews.yaml  what another agent found in them (reviews.ts)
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
import { cycleIn, phasesOf, relationNodes } from "./graph.ts";
import { fetchIssue, type IssueSnapshot, parseIssueLink, sameIssue } from "./issues.ts";
import { withLock } from "./lock.ts";
import {
  DOC_FILE,
  docInRepo,
  isBranch,
  isCommit,
  isLocation,
  numbersIn,
  type RepoDoc,
  type Repos,
  reposOf,
} from "./repo-docs.ts";
import { withReviews } from "./reviews.ts";
import {
  type Actor,
  AVAILABLE,
  BUILD_MODES,
  type Construction,
  canRetype,
  type Decision,
  DOCS,
  type DocKind,
  type DocVersion,
  type DocView,
  type IntentFile,
  type IntentView,
  isAgent,
  isShort,
  LEVELS,
  type Level,
  type Missing,
  type Origin,
  OUTSIDE,
  type Plan,
  PROFILES,
  type Profile,
  type Proposal,
  type Related,
  type Split,
  STAGES,
  STATES,
  type StageId,
  type StageRecord,
  type StageView,
  type State,
  TYPES,
  type WorkType,
  waitsBeforeSpec,
} from "./types.ts";
import { isBuilding, withBuild } from "./units.ts";

export * from "./types.ts";

const DIR_RE = /^(\d{4,6})-([a-z0-9][a-z0-9-]{0,63})$/;
export const TITLE_MAX = 160;
const IDEA_MAX = 20_000;
export const REASON_MAX = 600;

/* ---------- files ---------- */

export const checkProject = (home: string, project: string) => {
  if (isLoose(project))
    throw new ProjectError("invalid", "an intent needs a project; move the task to a project first");
  if (!existsSync(pulseFile(home, project))) throw new ProjectError("not-found", `no project "${project}"`);
};
export const workDir = (home: string, project: string) => join(home, "projects", project, "work");

function folders(home: string, project: string): string[] {
  try {
    return readdirSync(workDir(home, project))
      .filter((n) => DIR_RE.test(n))
      .sort();
  } catch {
    return [];
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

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
  const sp = raw.split;
  if (sp !== undefined) {
    const good =
      has(sp, "overview", "at", "via", "machine") &&
      typeof (sp as Split).version === "number" &&
      Array.isArray((sp as Split).items) &&
      (sp as Split).items.every(
        (x) => has(x, "key", "title", "description", "profile", "type") && Array.isArray(x.depends_on),
      );
    if (!good) throw new Error("intent.yaml has an invalid split");
  }
  const documents: Partial<Record<DocKind, DocVersion[]>> = {};
  for (const kind of DOCS) {
    const docs = isObject(raw.documents) ? raw.documents[kind] : undefined;
    if (docs === undefined) continue;
    const good =
      Array.isArray(docs) &&
      docs.length &&
      docs.every(
        (d) =>
          has(d, "hash", "at", "via", "machine") &&
          typeof d.version === "number" &&
          (d.commit === undefined || isCommit(d.commit)) &&
          /* a diagnosis or a mini-spec is made from no requirements */
          (d.requirements === undefined || typeof d.requirements === "number"),
      );
    if (!good) throw new Error(`intent.yaml has invalid versions of the ${kind === "prd" ? "requirements" : "Spec"}`);
    documents[kind] = docs as DocVersion[];
  }
  const pl = raw.plan;
  if (pl !== undefined) {
    const texts = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
    const good =
      has(pl, "at", "via", "machine") &&
      typeof (pl as Plan).version === "number" &&
      typeof (pl as Plan).spec === "number" &&
      Array.isArray((pl as Plan).units) &&
      (pl as Plan).units.every(
        (u) => has(u, "key", "title", "description") && texts(u.criteria) && texts(u.repos) && texts(u.depends_on),
      );
    if (!good) throw new Error("intent.yaml has an invalid work plan");
  }
  const co = raw.construction;
  if (
    co !== undefined &&
    !(
      has(co, "at", "repo", "branch") &&
      BUILD_MODES.includes((co as Construction).mode) &&
      isBranch((co as Construction).branch)
    )
  )
    throw new Error("intent.yaml has an invalid construction");
  const fixes = (co as Construction | undefined)?.fixes;
  if (
    fixes !== undefined &&
    !(Array.isArray(fixes) && fixes.every((u) => has(u, "key", "title", "description") && Array.isArray(u.repos)))
  )
    throw new Error("intent.yaml has an invalid construction");
  const part = raw.participation;
  if (part !== undefined && !(isObject(part) && LEVELS.includes(part.level as Level)))
    throw new Error("intent.yaml has an invalid level of participation");
  if (raw.location !== undefined && raw.location !== null && !isLocation(raw.location))
    throw new Error("intent.yaml has an invalid location of the documents");
  return {
    ...(raw as unknown as IntentFile),
    parent: typeof raw.parent === "string" ? raw.parent : undefined,
    order: typeof raw.order === "number" ? raw.order : undefined,
    depends_on: Array.isArray(raw.depends_on)
      ? raw.depends_on.filter((d): d is string => typeof d === "string")
      : undefined,
    proposal,
    documents: Object.keys(documents).length ? documents : undefined,
    location: (raw.location as IntentFile["location"]) ?? undefined,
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

export function writeIntent(home: string, project: string, folder: string, data: IntentFile) {
  const file = fileOf(home, project, folder);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${Bun.YAML.stringify(data, null, 2)}\n`);
  renameSync(tmp, file);
}

/* ---------- the documents' files ---------- */

export const docFile = (home: string, project: string, folder: string, kind: DocKind) =>
  join(workDir(home, project), folder, DOC_FILE[kind]);
const plain = (text: string) => text.replaceAll("\r\n", "\n");
export const hashOf = (text: string) => `sha256:${Bun.CryptoHasher.hash("sha256", plain(text), "hex")}`;

/* A document as it is now. `outside`: the text when it is not what the latest version recorded (S9); a file that is gone
   changes nothing, since every version has its copy. `missing`: in a repo, and not on this machine yet. */
export type Doc = { outside: string | null; missing: Missing["why"] | null; inRepo: RepoDoc | null };
export type Docs = Record<DocKind, Doc>;
function docOf(home: string, project: string, folder: string, it: IntentFile, repos: Repos, kind: DocKind): Doc {
  const last = it.documents?.[kind]?.at(-1);
  if (last && it.location) {
    const inRepo = docInRepo(repos, it.location, kind, last, hashOf);
    return { outside: inRepo.outside, missing: inRepo.missing, inRepo };
  }
  const file = docFile(home, project, folder, kind);
  if (!last || !existsSync(file)) return { outside: null, missing: null, inRepo: null };
  const text = plain(readFileSync(file, "utf8"));
  return { outside: hashOf(text) === last.hash ? null : text, missing: null, inRepo: null };
}

/* the number of a document's latest version; one changed outside Forge is a version more. 0 without any. */
export const latestOf = (it: IntentFile, kind: DocKind, doc: Doc) =>
  (it.documents?.[kind]?.at(-1)?.version ?? 0) + (doc.outside === null ? 0 : 1);

/* Every reader and writer takes the intent from here: an approval holds only for the text that was approved, and what
   was made from an earlier version of the document before it goes back to the agent (C16, C25). What it is made from is
   compared by version, so a text that is only missing on this machine changes nothing. */
function readIntent(home: string, project: string, folder: string, repos: Repos): { it: IntentFile; docs: Docs } {
  const it = parseIntent(readFileSync(fileOf(home, project, folder), "utf8"));
  const docs: Docs = {
    prd: docOf(home, project, folder, it, repos, "prd"),
    spec: docOf(home, project, folder, it, repos, "spec"),
  };
  const { stages } = it;
  for (const kind of DOCS)
    if (docs[kind].outside !== null && stages[kind]?.state === "done")
      stages[kind] = { ...stages[kind], state: "waiting", waiting_for: kind };
  const drop = (id: "spec" | "plan", current: boolean) => {
    const s = stages[id];
    if (!current && s && (s.state === "done" || s.waiting_for === id)) stages[id] = { state: "pending", at: s.at };
  };
  const from = it.documents?.spec?.at(-1)?.requirements;
  if (!isShort(it.profile))
    drop("spec", stages.prd?.state === "done" && from !== undefined && from === latestOf(it, "prd", docs.prd));
  drop("plan", stages.spec?.state === "done" && it.plan?.spec === latestOf(it, "spec", docs.spec));
  return { it, docs };
}

/* ---------- views ---------- */

function docView(it: IntentFile, kind: DocKind, doc: Doc, repos: Repos): DocView | null {
  const recorded = it.documents?.[kind];
  const last = recorded?.at(-1);
  if (!recorded || !last) return null;
  const decided = it.decisions.findLast((d) => d.what === kind);
  const ofLast = decided?.version === last.version ? decided : null;
  const outside = doc.outside !== null;
  const { version, at, machine, requirements } = last;
  const versions = outside
    ? [
        ...recorded,
        { version: version + 1, hash: "", at, via: OUTSIDE, machine, ...(requirements ? { requirements } : {}) },
      ]
    : recorded;
  return {
    version: versions.at(-1)!.version,
    versions,
    outside,
    approved: ofLast?.verdict === "approved" && it.stages[kind]?.state === "done" ? ofLast : null,
    request: ofLast?.verdict === "changes" ? ofLast : null,
    location: it.location ? { ...it.location, name: repos.name(it.location.repo) } : null,
    missing: doc.missing ? { why: doc.missing, machine: last.machine } : null,
    /* filled in by withReviews, which knows what goes on now */
    review: { state: "none", agent: null, since: null, failure: null, last: null, count: 0, open: 0 },
  };
}

const planDecision = (it: IntentFile, verdict: Decision["verdict"]): Decision | null => {
  const last = it.decisions.findLast((d) => d.what === "plan");
  return last && last.version === it.plan?.version && last.verdict === verdict ? last : null;
};

function stageViews(it: IntentFile): StageView[] {
  /* a divided intent has nothing after the split; the others have no split */
  const short = isShort(it.profile);
  const ids = STAGES.filter((id) =>
    it.stages.split
      ? id === "triage" || id === "split"
      : id !== "split" && !(short && (id === "interview" || id === "prd" || id === "plan")),
  );
  const run = it.profile !== "exploration";
  /* the first question of the Spec, asked by Forge itself (C2): it waits for the user before any agent */
  const asksLevel = run && !short && !it.stages.split && it.stages.prd?.state === "done" && !it.participation;
  return ids.map((id) => {
    const own = it.stages[id];
    const s: StageRecord | undefined =
      id === "spec" && asksLevel && (own?.state ?? "pending") !== "done"
        ? { state: "waiting", at: own?.at ?? it.stages.prd!.at, waiting_for: "level" }
        : own;
    return {
      id,
      state: s?.state ?? "pending",
      at: s?.at ?? null,
      waitingFor: s?.state === "waiting" ? (s.waiting_for ?? null) : null,
      reason: s?.reason ?? null,
      /* Exploration stops after the triage for now (C24) */
      available: AVAILABLE.includes(id) && (id === "triage" || id === "split" || run),
    };
  });
}

const currentOf = (stages: StageView[]) =>
  stages.find((s) => s.state !== "done" && s.state !== "skipped") ?? stages.at(-1)!;
/* the stage an intent is at, for who writes on it */
export const stageOf = (it: IntentFile): StageView => currentOf(stageViews(it));

const named = (ref: string): Related => ({
  ref,
  id: DIR_RE.exec(ref)?.[1] ?? ref,
  title: DIR_RE.exec(ref)?.[2] ?? ref,
  status: "missing",
  done: false,
});

function view(project: string, folder: string, it: IntentFile, docs: Docs, repos: Repos): IntentView {
  const [, id, slug] = DIR_RE.exec(folder)!;
  const stages = stageViews(it);
  const current = currentOf(stages);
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
    split: it.split ?? null,
    requirements: docView(it, "prd", docs.prd, repos),
    participation: it.participation?.level ?? null,
    spec: docView(it, "spec", docs.spec, repos),
    plan: it.plan ?? null,
    construction: it.construction ? { ...it.construction, running: false, done: 0, total: 0 } : null,
    planApproved: it.stages.plan?.state === "done" ? planDecision(it, "approved") : null,
    planRequest: planDecision(it, "changes"),
    /* the names only; withRelations fills in the rest from the project's other intents */
    parent: it.parent ? named(it.parent) : null,
    key: it.key ?? null,
    order: it.order ?? null,
    dependsOn: (it.depends_on ?? []).map(named),
    phase: 1,
    released: !!it.released,
    held: false,
    children: null,
    decisions: it.decisions,
    created: it.created,
    madeBy: it.made_by ?? (it.created?.via && isAgent(it.created.via) ? it.created.via : null),
    last: it.last,
    invalid: null,
  };
}

function invalidView(project: string, folder: string, reason: string): IntentView {
  const [, id, slug] = DIR_RE.exec(folder)!;
  const stages = STAGES.filter((s) => s !== "split").map(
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
    split: null,
    requirements: null,
    participation: null,
    spec: null,
    plan: null,
    construction: null,
    planApproved: null,
    planRequest: null,
    parent: null,
    key: null,
    order: null,
    dependsOn: [],
    phase: 1,
    released: false,
    held: false,
    children: null,
    decisions: [],
    created: { at: "", who: "", via: "", machine: "" },
    madeBy: null,
    last: { at: "", via: "", machine: "" },
    invalid: reason,
  };
}

function load(home: string, project: string, folder: string, repos: Repos): IntentView {
  try {
    const { it, docs } = readIntent(home, project, folder, repos);
    return withBuild(home, withReviews(home, view(project, folder, it, docs, repos)));
  } catch (e) {
    return invalidView(project, folder, (e as Error).message);
  }
}

/* Only the child knows its parent, and only the one that depends knows on what (S45): titles, progress and phases come
   from reading the project's intents together. */
function withRelations(all: IntentView[]): IntentView[] {
  const by = new Map(all.map((i) => [i.ref, i]));
  const under = new Map<string, IntentView[]>();
  for (const i of all) if (i.parent) under.set(i.parent.ref, [...(under.get(i.parent.ref) ?? []), i]);
  const counted = (ref: string) => (under.get(ref) ?? []).filter((c) => c.status === "active");
  /* a parent is never the child of another, so this goes one level down at most */
  const isDone = (i: IntentView): boolean => {
    if (i.stage.id !== "split") return i.stages.some((s) => s.id === "closing" && s.state === "done");
    const children = counted(i.ref);
    return (
      i.stage.state === "done" && children.length > 0 && children.every((c) => c.stage.id !== "split" && isDone(c))
    );
  };
  const about = (r: Related): Related => {
    const i = by.get(r.ref);
    return i ? { ref: i.ref, id: i.id, title: i.title, status: i.status, done: isDone(i) } : r;
  };
  const phases = phasesOf(all.map((i) => ({ key: i.ref, depends_on: i.dependsOn.map((d) => d.ref) })));
  return all.map((i) => {
    const dependsOn = i.dependsOn.map(about);
    const children = i.stage.id === "split" && i.stage.state === "done" ? counted(i.ref) : null;
    const approved = i.stages.some((s) => s.id === (isShort(i.profile) ? "triage" : "prd") && s.state === "done");
    const held = approved && !i.released && dependsOn.some((d) => !d.done);
    return {
      ...i,
      ...(held && i.stage.waitingFor === "level" ? notYet(i) : {}),
      parent: i.parent && about(i.parent),
      dependsOn,
      phase: phases.get(i.ref) ?? 1,
      held,
      children: children && { total: children.length, done: children.filter(isDone).length },
    };
  });
}

/* its Spec does not even ask its first question while it waits for others (C27) */
function notYet(i: IntentView): Pick<IntentView, "stage" | "stages" | "needsYou"> {
  const stage: StageView = { ...i.stage, state: "pending", waitingFor: null };
  return { stage, stages: i.stages.map((s) => (s.id === "spec" ? stage : s)), needsYou: false };
}

const loadAll = (home: string, project: string) => {
  const repos = reposOf(home, project);
  return withRelations(
    folders(home, project)
      .filter((f) => existsSync(fileOf(home, project, f)))
      .map((f) => load(home, project, f, repos)),
  );
};

/* one intent with its documents as they are now, for who reads their text */
export const readOne = (home: string, project: string, folder: string) =>
  readIntent(home, project, folder, reposOf(home, project));

/* those waiting for the dev first, then the latest activity */
const order = (a: IntentView, b: IntentView) =>
  Number(b.needsYou) - Number(a.needsYou) || (Date.parse(b.last.at) || 0) - (Date.parse(a.last.at) || 0);

export function listIntents(home: string, project: string): IntentView[] {
  checkProject(home, project);
  return loadAll(home, project).sort(order);
}

export function listIntentsAcross(home: string, projects: string[]): IntentView[] {
  return projects.flatMap((p) => listIntents(home, p)).sort(order);
}

/* "0012" or "0012-slug" → the folder; an ambiguous number (two offline machines, S7) lists the candidates */
export function folderOf(home: string, project: string, ref: unknown): string {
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
  const folder = folderOf(home, project, ref);
  return loadAll(home, project).find((i) => i.ref === folder)!;
}

/* the intents a divided one became, in the suggested order */
export function childrenOf(home: string, project: string, ref: unknown): IntentView[] {
  const folder = folderOf(home, project, ref);
  return loadAll(home, project)
    .filter((i) => i.parent?.ref === folder)
    .sort((a, b) => a.phase - b.phase || (a.order ?? 1e9) - (b.order ?? 1e9) || a.ref.localeCompare(b.ref));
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

export const stamp = (home: string, by: Actor) => ({ at: isoNow(), via: by.via, machine: readMachineName(home) });

export function oneLine(v: unknown, what: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new ProjectError("invalid", `${what} is required`);
  const clean = v.trim().replace(/\s+/g, " ");
  if (clean.length > max) throw new ProjectError("invalid", `${what} takes up to ${max} characters`);
  return clean;
}

export function pick<T extends string>(v: unknown, of: readonly T[], what: string): T {
  if (!of.includes(v as T)) throw new ProjectError("invalid", `${what} is one of: ${of.join(", ")}`);
  return v as T;
}

/* An idea is only its description: the title comes from its first sentence, without the markdown, cut at a word. */
const AUTO_TITLE = 80;
/* nobody chose it: it is only the beginning of the idea, until an agent writes a better one */
const isAutoTitle = (it: IntentFile) => it.origin.kind === "idea" && it.title === titleFrom(it.origin.text);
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
  parent?: unknown; // a divided intent this one is a delivery of
  depends_on?: unknown; // other intents, by number or name
};

export const needFolder = (home: string, project: string) => {
  if (!readSettings(home, project).folder?.exists)
    throw new ProjectError(
      "invalid",
      "this project has no implementation folder on this machine, where the agent works; set it in the project's settings",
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
    title = input.title
      ? oneLine(input.title, "the title", TITLE_MAX)
      : (task.title || titleFrom(task.body)).slice(0, TITLE_MAX);
    origin = { kind: "task", task: task.id, title: task.title || title };
  } else {
    const idea = input.idea ?? "";
    if (typeof idea !== "string" || idea.length > IDEA_MAX)
      throw new ProjectError("invalid", `the idea takes up to ${IDEA_MAX} characters`);
    if (!input.title && !idea.trim()) throw new ProjectError("invalid", "say what you want to solve");
    title = input.title ? oneLine(input.title, "the title", TITLE_MAX) : titleFrom(idea);
    origin = { kind: "idea", text: idea.trim() };
  }

  return withLock(home, `${project}.intents`, () => {
    const parent =
      input.parent === undefined || input.parent === null ? undefined : parentOf(home, project, input.parent);
    const depends_on =
      input.depends_on === undefined ? undefined : dependencies(home, project, null, input.depends_on, parent);
    if (origin.kind === "task") {
      const running = intentOfTask(home, project, origin.task);
      if (running?.status === "active") return { intent: running, existing: true };
    }
    if (origin.kind === "github" || origin.kind === "gitlab") {
      const running = intentOfIssue(home, project, origin.url);
      if (running) return { intent: running, existing: true };
    }
    const at = stamp(home, by);
    const done: StageRecord = { state: "done", at: at.at };
    const data: IntentFile = {
      schema: 1,
      title,
      status: "active",
      profile,
      type,
      origin,
      ...(parent
        ? { parent, order: 1 + Math.max(0, ...childrenOf(home, project, parent).map((c) => c.order ?? 0)) }
        : {}),
      ...(depends_on?.length ? { depends_on } : {}),
      stages: {
        triage: profile ? done : { state: "pending", at: at.at },
        interview: { state: "pending", at: null },
        prd: { state: "pending", at: null },
      },
      decisions: profile ? [{ what: "triage", verdict: "approved", who: readUserName(home) ?? "", ...at }] : [],
      created: { ...at, who: readUserName(home) ?? "" },
      last: at,
    };
    const folder = writeNew(home, project, data, by, issue?.text);
    return { intent: getIntent(home, project, folder), existing: false };
  });
}

/* A new folder with the next number, under the caller's lock. Numbers are never reused: canceled intents stay in work/ (C3). */
/* deleted ones, by when (delete.ts). Their numbers are not used again, so that an Undo finds its place free. */
export const trashedIntents = (home: string, project: string) => join(home, "local", "trash", "intents", project);
function deletedNumbers(home: string, project: string): number[] {
  const root = trashedIntents(home, project);
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((stamp) => {
    const work = join(root, stamp, "work");
    return existsSync(work) ? readdirSync(work).flatMap((f) => Number(DIR_RE.exec(f)?.[1] ?? 0)) : [];
  });
}

export function writeNew(home: string, project: string, data: IntentFile, by: Actor, issue?: string): string {
  const { documents } = readSettings(home, project);
  const last = Math.max(
    0,
    ...folders(home, project).map((f) => Number(DIR_RE.exec(f)![1])),
    ...deletedNumbers(home, project),
    ...(documents ? numbersIn(reposOf(home, project), documents) : []),
  );
  const folder = `${String(last + 1).padStart(4, "0")}-${slugify(data.title)}`;
  mkdirSync(join(workDir(home, project), folder), { recursive: true });
  if (issue) writeFileSync(join(workDir(home, project), folder, "issue.md"), issue);
  writeIntent(home, project, folder, data);
  logActivity(home, project, {
    kind: "intent.created",
    ref: {
      intent: folder,
      title: data.title,
      via: by.via,
      ...(data.origin.kind === "task" ? { task: data.origin.task } : {}),
    },
  });
  return folder;
}

/* ---------- relations (S45-S50), checked under the caller's lock ---------- */

/* a divided intent that can take one more delivery */
export function parentOf(home: string, project: string, ref: unknown): string {
  const p = getIntent(home, project, ref);
  if (p.status === "canceled") throw new ProjectError("invalid", `intent ${p.id} is canceled`);
  if (p.stage.id !== "split" || p.stage.state !== "done")
    throw new ProjectError("invalid", `intent ${p.id} was not split; only a split intent takes other intents under it`);
  return p.ref;
}

/* The full names of what `self` (null: one being created) may depend on. A dependency it already has stays valid even if
   canceled meanwhile. */
export function dependencies(
  home: string,
  project: string,
  self: string | null,
  refs: unknown,
  parent?: string,
): string[] {
  if (!Array.isArray(refs)) throw new ProjectError("invalid", "depends_on is a list of intents");
  const all = loadAll(home, project);
  const had = all.find((i) => i.ref === self)?.dependsOn.map((d) => d.ref) ?? [];
  const names = [...new Set(refs.map((r) => (had.includes(r as string) ? (r as string) : folderOf(home, project, r))))];
  for (const n of names)
    if (!had.includes(n) && all.find((i) => i.ref === n)?.status === "canceled")
      throw new ProjectError("invalid", `intent ${named(n).id} is canceled; nothing can depend on it`);
  /* first, so a circle is told starting from it */
  const me = { ref: self ?? "", dependsOn: names.map((ref) => ({ ref })), parent: parent ? { ref: parent } : null };
  const nodes = [me, ...all.filter((i) => i.ref !== self)];
  const cycle = cycleIn(relationNodes(nodes));
  if (cycle)
    throw new ProjectError(
      "invalid",
      `that would go around in a circle: ${cycle.map((c) => (c ? named(c).id : "the new one")).join(" → ")}`,
    );
  return names;
}

/* every other write: re-reads under the lock, changes, records who touched it last. `fn` answers false when there is
   nothing to write. */
export function change(
  home: string,
  project: string,
  ref: unknown,
  by: Actor,
  fn: (it: IntentFile, folder: string, docs: Docs) => undefined | false,
  building = false, // it does not change what is being built
) {
  const folder = folderOf(home, project, ref);
  return withLock(home, `${project}.intents`, () => {
    let it: IntentFile;
    let docs: Docs;
    try {
      ({ it, docs } = readOne(home, project, folder));
    } catch (e) {
      throw new ProjectError("invalid", `${folder}: ${(e as Error).message}`);
    }
    if (!building && isBuilding(home, project, folder))
      throw new ProjectError("invalid", "agents are building this intent; stop the construction first");
    if (fn(it, folder, docs) !== false) {
      it.last = stamp(home, by);
      writeIntent(home, project, folder, it);
    }
    return { view: getIntent(home, project, folder), folder };
  });
}

/* C15: out of the active list, readable, and back to the same stage when reopened */
export function cancelIntent(home: string, project: string, ref: unknown, by: Actor): IntentView {
  const r = change(
    home,
    project,
    ref,
    by,
    (it) => {
      if (it.status === "canceled") throw new ProjectError("invalid", "this intent is already canceled");
      if (stageViews(it).some((s) => s.id === "closing" && s.state === "done"))
        throw new ProjectError("invalid", "this intent is done; there is nothing to cancel");
      it.status = "canceled";
      return undefined;
    },
    true,
  );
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

export const active = (it: IntentFile) => {
  if (it.status === "canceled")
    throw new ProjectError("invalid", "this intent is canceled; the user can reopen it first");
};
const inTriage = (it: IntentFile) => {
  active(it);
  if (it.stages.triage?.state === "done" && !canRetype({ ...it, split: !!it.stages.split }))
    throw new ProjectError(
      "invalid",
      `the triage is already decided: ${it.stages.split ? "split into several intents" : `${it.profile} · ${it.type}`}`,
    );
};

/* the document a stage needs and this machine does not have */
export const unreadable = (stage: StageId, docs: Record<DocKind, { missing: unknown } | null>): DocKind | null =>
  (stage === "prd" || stage === "spec" || stage === "plan") && docs.prd?.missing
    ? "prd"
    : (stage === "spec" || stage === "plan") && docs.spec?.missing
      ? "spec"
      : null;

/* An agent is at work on the current stage: a stage not started becomes `running`, one running shows it is alive.
   What waits for the dev is left exactly as it is (C21). */
export function startStage(home: string, project: string, ref: unknown, by: Actor): IntentView {
  return change(
    home,
    project,
    ref,
    by,
    (it, folder, docs) => {
      const now = stageOf(it);
      /* the construction and the closing only start by the user (build.ts) */
      const byForge = now.id === "construction" || now.id === "closing";
      if (it.status === "canceled" || !now.available || byForge || unreadable(now.id, docs)) return false;
      if (now.id === "spec" && waitsBeforeSpec(getIntent(home, project, folder))) return false;
      /* what was asked to change stays in the decisions */
      if (now.state === "pending" || now.state === "changes") {
        it.stages[now.id] = { state: "running", at: isoNow() };
        return undefined;
      }
      return now.state === "running" ? undefined : false;
    },
    true,
  ).view;
}

export type ProposalInput = {
  profile?: unknown;
  type?: unknown;
  title?: unknown;
  reason?: unknown;
  large?: unknown;
};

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
  const title = input.title === undefined ? null : oneLine(input.title, "the title", AUTO_TITLE);
  const r = change(home, project, ref, by, (it) => {
    inTriage(it);
    if (title && isAutoTitle(it)) it.title = title;
    if (input.large === true && it.parent) throw new ProjectError("invalid", ONE_LEVEL);
    it.proposal = {
      profile,
      type,
      title: title ?? it.title,
      reason,
      ...(input.large === true ? { large: true } : {}),
      ...stamp(home, by),
    };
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
  if (input.verdict !== undefined) pick(input.verdict, ["approved", "split"] as const, "the verdict on the triage");
  if (input.verdict === "split") return chooseSplit(home, project, ref, input.title, by);
  const profile = pick(input.profile, PROFILES, "profile");
  const type = pick(input.type, TYPES, "type");
  const title = input.title === undefined ? null : oneLine(input.title, "the title", TITLE_MAX);
  const r = change(home, project, ref, by, (it) => {
    inTriage(it);
    const at = stamp(home, by);
    /* it goes on from what is known: the answers, the facts and the text stay, and are looked at again */
    if (it.profile && it.profile !== profile) {
      const { triage, interview, prd } = it.stages;
      const none = { state: "pending", at: null } as const;
      it.stages = { triage, interview: interview ?? none, prd: prd ?? none };
      delete it.plan;
    }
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

export const ONE_LEVEL =
  "this intent is already a delivery of a split one, and there is only one level; suggest adding another delivery to its parent instead";

/* The dev divides the intent instead of giving it a profile (C44): the split takes the place of the other stages. */
function chooseSplit(home: string, project: string, ref: unknown, named: unknown, by: Actor): IntentView {
  const title = named === undefined ? null : oneLine(named, "the title", TITLE_MAX);
  const r = change(home, project, ref, by, (it) => {
    inTriage(it);
    if (it.parent) throw new ProjectError("invalid", ONE_LEVEL);
    if (title) it.title = title;
    else if (it.proposal && isAutoTitle(it)) it.title = it.proposal.title;
    const at = stamp(home, by);
    /* it may have been a smaller type before */
    delete it.plan;
    it.profile = null;
    it.type = null;
    it.stages = { triage: { state: "done", at: at.at }, split: { state: "pending", at: at.at } };
    it.decisions.push({ what: "triage", verdict: "split", who: readUserName(home) ?? "", ...at });
    return undefined;
  });
  logActivity(home, project, { kind: "intent.dividing", ref: { intent: r.folder, title: r.view.title, via: by.via } });
  return r.view;
}
