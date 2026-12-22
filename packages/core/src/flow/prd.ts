/* The requirements of an intent (S18, S21, R11, R12): the agent submits the text, Forge checks it and keeps every
   version, and the dev approves one or asks for changes.
     projects/<id>/work/<intent>/prd.md              the latest version, which the dev can also edit by hand
                                /versions/prd-N.md   each version as it was submitted
   Which version is the latest, who made it and what was decided are in intent.yaml, never in the text: approving does
   not change the document. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity } from "../projects/activity.ts";
import { ProjectError } from "../projects/projects.ts";
import {
  type Actor,
  active,
  change,
  folderOf,
  getIntent,
  hashOf,
  type IntentFile,
  type IntentView,
  outsideText,
  pick,
  prdFile,
  stageOf,
  stamp,
  workDir,
} from "./intents.ts";
import { checkPrd, diffLines, type PrdProblem, problemText } from "./prd-text.ts";
import { OUTSIDE, type PrdRead, type PrdVersion } from "./types.ts";

const TEXT_MAX = 100_000;
const NOTE_MAX = 600;
const COMMENT_MAX = 4_000;

/* everything that is wrong with the text, for the caller to fix in one go */
export class PrdError extends ProjectError {
  constructor(public problems: PrdProblem[]) {
    super(
      "invalid",
      `the requirements have ${problems.length === 1 ? "a problem" : `${problems.length} problems`}:\n${problems
        .map((p) => `- ${p.code} · ${problemText(p)}`)
        .join("\n")}`,
    );
  }
}

const versionFile = (home: string, project: string, folder: string, n: number) =>
  join(workDir(home, project), folder, "versions", `prd-${n}.md`);

function put(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

function need(text: string) {
  const problems = checkPrd(text);
  if (problems.length) throw new PrdError(problems);
}

/* under the caller's lock, which writes intent.yaml last: cut before that, the text shows as changed outside Forge */
function addVersion(
  home: string,
  project: string,
  folder: string,
  it: IntentFile,
  text: string,
  by: Actor,
  note?: string,
) {
  const all = it.documents?.prd ?? [];
  const version = (all.at(-1)?.version ?? 0) + 1;
  put(versionFile(home, project, folder, version), text);
  put(prdFile(home, project, folder), text);
  const made: PrdVersion = { version, hash: hashOf(text), ...(note ? { note } : {}), ...stamp(home, by) };
  it.documents = { ...it.documents, prd: [...all, made] };
  return version;
}

const latestOf = (it: IntentFile, outside: string | null) =>
  (it.documents?.prd?.at(-1)?.version ?? 0) + (outside === null ? 0 : 1);

const stale = (latest: number, given: unknown) =>
  new ProjectError(
    "stale",
    latest
      ? `the requirements are at version ${latest}${typeof given === "number" ? `, not ${given}` : ""}; read it again`
      : "there are no requirements yet; the first submission has base 0",
  );

export type PrdInput = { text?: unknown; base?: unknown; note?: unknown };

/* A new version, from the agent or edited by the dev. It names the version it was made from, so that nobody's change is
   lost, and it always goes back to the dev: an approval is of one exact text (C35). */
export function submitPrd(home: string, project: string, ref: unknown, input: PrdInput, by: Actor): IntentView {
  if (typeof input.text !== "string" || !input.text.trim()) throw new ProjectError("invalid", "the text is required");
  if (input.text.length > TEXT_MAX)
    throw new ProjectError("invalid", `the requirements take up to ${TEXT_MAX} characters`);
  if (input.note !== undefined && input.note !== null && typeof input.note !== "string")
    throw new ProjectError("invalid", "the note is a text");
  const note = input.note?.trim().replace(/\s+/g, " ");
  if (note && note.length > NOTE_MAX) throw new ProjectError("invalid", `the note takes up to ${NOTE_MAX} characters`);
  const text = `${input.text.replaceAll("\r\n", "\n").trimEnd()}\n`;
  need(text);
  let version = 0;
  const r = change(home, project, ref, by, (it, folder) => {
    active(it);
    const state = it.stages.prd?.state ?? "pending";
    const now = stageOf(it).id;
    if (state !== "done" && (now !== "prd" || !["running", "changes", "waiting"].includes(state)))
      throw new ProjectError("invalid", "this intent is not at its requirements; call next_step");
    const outside = outsideText(home, project, folder, it);
    const latest = latestOf(it, outside);
    if (input.base !== latest) throw stale(latest, input.base);
    const before = outside ?? (latest ? textOf(home, project, folder, latest) : null);
    if (before === text) throw new ProjectError("invalid", `this is the same text as version ${latest}`);
    if (outside !== null) addVersion(home, project, folder, it, outside, { via: OUTSIDE });
    version = addVersion(home, project, folder, it, text, by, note);
    it.stages.prd = { state: "waiting", at: it.documents!.prd!.at(-1)!.at, waiting_for: "prd" };
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.submitted",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: String(version),
  });
  return r.view;
}

export type PrdDecision = { verdict?: unknown; version?: unknown; comment?: unknown; hash?: unknown };

/* The dev approves the version they read, or says what to change (C32-C34). Changes can also be asked for after the
   approval, which drops it. */
export function decidePrd(home: string, project: string, ref: unknown, input: PrdDecision, by: Actor): IntentView {
  const verdict = pick(
    input.verdict ?? "approved",
    ["approved", "changes"] as const,
    "the verdict on the requirements",
  );
  const comment = typeof input.comment === "string" ? input.comment.trim() : "";
  if (verdict === "changes" && !comment)
    throw new ProjectError("invalid", "say what to change: the comment is required");
  if (comment.length > COMMENT_MAX)
    throw new ProjectError("invalid", `the comment takes up to ${COMMENT_MAX} characters`);
  const r = change(home, project, ref, by, (it, folder) => {
    active(it);
    const state = it.stages.prd?.state;
    const latest = latestOf(it, outsideText(home, project, folder, it));
    if (!latest || (state !== "waiting" && !(state === "done" && verdict === "changes")))
      throw new ProjectError(
        "invalid",
        state === "done" ? "the requirements are already approved" : "there are no requirements waiting for a decision",
      );
    if (input.version !== latest) throw stale(latest, input.version);
    const outside = outsideText(home, project, folder, it);
    /* a file changed by hand again keeps its number until someone decides on it */
    if (input.hash !== undefined && outside !== null && input.hash !== hashOf(outside))
      throw new ProjectError("stale", "the text changed after you read it; read it again");
    if (outside !== null) {
      if (verdict === "approved") need(outside);
      addVersion(home, project, folder, it, outside, { via: OUTSIDE });
    }
    const at = stamp(home, by);
    it.decisions.push({
      what: "prd",
      verdict,
      version: latest,
      ...(comment ? { comment } : {}),
      who: readUserName(home) ?? "",
      ...at,
    });
    it.stages.prd = { state: verdict === "approved" ? "done" : "changes", at: at.at };
    return undefined;
  });
  logActivity(home, project, {
    kind: verdict === "approved" ? "intent.approved" : "intent.changes",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: String(input.version),
  });
  return r.view;
}

function textOf(home: string, project: string, folder: string, version: number): string {
  const file = versionFile(home, project, folder, version);
  if (existsSync(file)) return readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  throw new ProjectError("not-found", `the text of version ${version} is gone (versions/prd-${version}.md)`);
}

/* one version, the latest by default, and what changed since another */
export function readPrd(
  home: string,
  project: string,
  ref: unknown,
  want: { version?: unknown; compare?: unknown } = {},
): PrdRead {
  const folder = folderOf(home, project, ref);
  const i = getIntent(home, project, folder);
  if (i.invalid) throw new ProjectError("invalid", `${folder}: ${i.invalid}`);
  const doc = i.requirements;
  if (!doc) throw new ProjectError("not-found", "this intent has no requirements yet");
  const latest = doc.version;
  const get = (v: unknown): string => {
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > latest)
      throw new ProjectError("not-found", `no version ${String(v)}; the latest is ${latest}`);
    return doc.outside && v === latest
      ? readFileSync(prdFile(home, project, folder), "utf8").replaceAll("\r\n", "\n")
      : textOf(home, project, folder, v as number);
  };
  const version = (want.version ?? latest) as number;
  const text = get(version);
  return {
    version,
    latest,
    hash: hashOf(text),
    text,
    versions: doc.versions,
    problems: doc.outside && version === latest ? checkPrd(text) : [],
    ...(want.compare === undefined || want.compare === null
      ? {}
      : { compare: want.compare as number, changes: diffLines(get(want.compare), text) }),
  };
}
