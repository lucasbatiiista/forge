/* The reviews of an intent's documents by a second agent: what each found and what became of it.
     projects/<id>/work/<intent>/reviews.yaml    the finished ones (synced)
     local/reviews/<project>/<intent>.json       the one going on here, or how the last one ended without a result
   A review is never a state of the stage: the document waits for the user all along, and one that failed, was stopped
   or was cut by the end of Forge leaves it as it was. Running one is in review-run.ts. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isoNow, ProjectError } from "../projects/projects.ts";
import { withLock } from "./lock.ts";
import { reviewOn, reviewPrefsOf } from "./review-settings.ts";
import {
  type DocKind,
  type DocView,
  type Finding,
  type IntentView,
  isAgent,
  isShort,
  OUTSIDE,
  type Review,
  type ReviewView,
  reviewing,
} from "./types.ts";

const NOTE_MAX = 600;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/* ---------- the finished ones ---------- */

const fileOf = (home: string, project: string, ref: string) =>
  join(home, "projects", project, "work", ref, "reviews.yaml");

const isReview = (v: unknown): v is Review =>
  isObject(v) &&
  (v.doc === "prd" || v.doc === "spec") &&
  Number.isInteger(v.version) &&
  typeof v.agent === "string" &&
  typeof v.at === "string" &&
  Array.isArray(v.findings) &&
  v.findings.every((f) => isObject(f) && typeof f.id === "string" && typeof f.problem === "string");

/* one that cannot be read must not take the intent down with it: it only looks as if nobody had reviewed */
function read(home: string, project: string, ref: string): Review[] {
  const file = fileOf(home, project, ref);
  if (!existsSync(file)) return [];
  try {
    const data = Bun.YAML.parse(readFileSync(file, "utf8"));
    return isObject(data) && Array.isArray(data.reviews) ? data.reviews.filter(isReview) : [];
  } catch {
    return [];
  }
}
function put(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
const write = (home: string, project: string, ref: string, reviews: Review[]) =>
  put(fileOf(home, project, ref), `${Bun.YAML.stringify({ schema: 1, reviews }, null, 2)}\n`);

export function addReview(home: string, project: string, ref: string, review: Review) {
  withLock(home, `${project}.intents`, () => write(home, project, ref, [...read(home, project, ref), review]));
  version++;
}

/* ---------- the one going on ---------- */

/* `answering`: the agent that wrote the document deals with what the review found, inside the page */
export type Mark = {
  doc: DocKind;
  version: number;
  state: "running" | "answering" | "failed" | "stopped";
  agent: string;
  at: string;
  pid: number; // the Forge that runs it
  child?: number; // and the agent's program
  failure?: string;
};
const markFile = (home: string, project: string, ref: string) => join(home, "local", "reviews", project, `${ref}.json`);
const mine = new Set<string>(); // going on in this process
const keyOf = (home: string, project: string, ref: string) => `${home}\n${project}/${ref}`;

let version = 0;
/* goes up with every change, for the page's live updates */
export const reviewsVersion = () => version;

export function setMark(home: string, project: string, ref: string, mark: Mark) {
  const going = mark.state === "running" || mark.state === "answering";
  mine[going ? "add" : "delete"](keyOf(home, project, ref));
  put(markFile(home, project, ref), `${JSON.stringify(mark)}\n`);
  version++;
}
export function clearMark(home: string, project: string, ref: string) {
  mine.delete(keyOf(home, project, ref));
  rmSync(markFile(home, project, ref), { force: true });
  version++;
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/* a Forge that ended in the middle left its mark: a review of nobody. A reload in development keeps the number. */
export function markOf(home: string, project: string, ref: string): Mark | null {
  let m: Mark;
  try {
    m = JSON.parse(readFileSync(markFile(home, project, ref), "utf8")) as Mark;
  } catch {
    return null;
  }
  if (m.state !== "running" && m.state !== "answering") return m;
  if (m.pid === process.pid ? mine.has(keyOf(home, project, ref)) : isAlive(m.pid)) return m;
  return m.state === "answering" ? null : { ...m, state: "failed", failure: "interrupted" };
}

/* the programs of reviews whose Forge is gone, when a server starts */
export function leftReviews(home: string): number[] {
  const root = join(home, "local", "reviews");
  if (!existsSync(root)) return [];
  return [...new Bun.Glob("*/*.json").scanSync({ cwd: root })].flatMap((file) => {
    try {
      const m = JSON.parse(readFileSync(join(root, file), "utf8")) as Mark;
      const [project, name] = file.split(/[\\/]/) as [string, string];
      const gone = markOf(home, project, name.slice(0, -".json".length))?.state !== "running";
      return m.state === "running" && m.child && gone ? [m.child] : [];
    } catch {
      return [];
    }
  });
}

/* the document is changing hands between agents: the user's own changes wait, or stop it */
export function needNoReview(home: string, project: string, ref: string, kind: DocKind) {
  const m = markOf(home, project, ref);
  if (m?.doc === kind && (m.state === "running" || m.state === "answering"))
    throw new ProjectError(
      "invalid",
      m.state === "running"
        ? "another agent is reviewing this document; wait for it, or stop the review first"
        : "the agent is dealing with what the review found; wait for it, or stop it first",
    );
}

/* ---------- where a document stands ---------- */

function viewOf(
  home: string,
  i: IntentView,
  kind: DocKind,
  doc: DocView,
  all: Review[],
  mark: Mark | null,
): ReviewView {
  const reviews = all.filter((r) => r.doc === kind);
  const last = reviews.at(-1) ?? null;
  const waits = i.status === "active" && i.stage.waitingFor === kind;
  const latest = doc.versions.at(-1)!;
  /* who took the text in hand after the review decides on it; an approval settles it too */
  const settled = !last || !!doc.approved || (latest.version > last.version && !isAgent(latest.via));
  const base = {
    last,
    count: reviews.length,
    open: settled ? 0 : last.findings.filter((f) => !f.outcome).length,
    agent: null,
    since: null,
    failure: null,
  };
  if (mark?.doc === kind && (mark.state === "running" || mark.state === "answering" || mark.version === latest.version))
    return { ...base, state: mark.state, agent: mark.agent, since: mark.at, failure: mark.failure ?? null };
  /* once by itself for each document; a Spec made from new requirements is another one */
  const due =
    waits &&
    !isShort(i.profile) &&
    !doc.missing &&
    latest.via !== OUTSIDE &&
    isAgent(latest.via) &&
    !reviews.some((r) => r.requirements === latest.requirements) &&
    reviewOn(reviewPrefsOf(home, i.project), kind);
  return { ...base, state: due ? "due" : last ? "done" : "none" };
}

export function withReviews(home: string, i: IntentView): IntentView {
  if (!i.requirements && !i.spec) return i;
  const all = read(home, i.project, i.ref);
  const mark = markOf(home, i.project, i.ref);
  const add = (kind: DocKind, doc: DocView | null) => doc && { ...doc, review: viewOf(home, i, kind, doc, all, mark) };
  const out = { ...i, requirements: add("prd", i.requirements), spec: add("spec", i.spec) };
  /* while agents have it, it does not call the user */
  return reviewing(out) ? { ...out, needsYou: false } : out;
}

export const docOf = (i: IntentView, kind: DocKind) => (kind === "prd" ? i.requirements : i.spec);
/* what the review found and nobody has dealt with yet, while the document can still change */
export function openFindings(i: IntentView, kind: DocKind): Finding[] {
  const r = docOf(i, kind)?.review;
  return r?.open ? r.last!.findings.filter((f) => !f.outcome) : [];
}

/* ---------- what became of each finding ---------- */

export type FindingsInput = { findings?: unknown };

/* the agent that wrote the document says it: corrected, or kept and why */
export function answerFindings(home: string, i: IntentView, input: FindingsInput): void {
  const kind = (["spec", "prd"] as const).find((k) => docOf(i, k)?.review.open);
  if (!kind) throw new ProjectError("invalid", "no finding of a review is open on this intent");
  const given = input.findings;
  if (!Array.isArray(given) || !given.length || !given.every(isObject))
    throw new ProjectError("invalid", "findings is a list of { id, outcome, note }");
  const latest = docOf(i, kind)!.version;
  withLock(home, `${i.project}.intents`, () => {
    const all = read(home, i.project, i.ref);
    const last = all.findLast((r) => r.doc === kind)!;
    for (const g of given) {
      const f = last.findings.find((x) => x.id === g.id);
      if (!f) throw new ProjectError("not-found", `the review has no finding ${String(g.id)}`);
      if (g.outcome !== "fixed" && g.outcome !== "kept")
        throw new ProjectError("invalid", `${f.id}: the outcome is fixed or kept`);
      if (g.outcome === "fixed" && latest <= last.version)
        throw new ProjectError("invalid", `${f.id}: send the corrected version of the document first`);
      const note = typeof g.note === "string" ? g.note.trim().replace(/\s+/g, " ") : "";
      if (!note || note.length > NOTE_MAX)
        throw new ProjectError("invalid", `${f.id}: say what was done, or why not, in up to ${NOTE_MAX} characters`);
      f.outcome = { state: g.outcome, note, at: isoNow(), ...(g.outcome === "fixed" ? { version: latest } : {}) };
    }
    write(home, i.project, i.ref, all);
  });
  version++;
}
