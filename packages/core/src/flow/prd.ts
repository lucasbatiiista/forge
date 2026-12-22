/* The requirements of an intent (S18, S21, R11, R12): the agent submits the text, Forge checks it and keeps every
   version, and the dev approves one or asks for changes.
     projects/<id>/work/<intent>/prd.md              the latest version, which the dev can also edit by hand
                                /versions/prd-N.md   each version as it was submitted
   or, when the project keeps them in a repo, prd.md on the intent's branch, each version a commit (repo-docs.ts).
   Which version is the latest, who made it and what was decided are in intent.yaml, never in the text: approving does
   not change the document. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity } from "../projects/activity.ts";
import { fillPath } from "../projects/documents.ts";
import { ProjectError } from "../projects/projects.ts";
import { readSettings } from "../projects/settings.ts";
import {
  type Actor,
  active,
  change,
  type Doc,
  folderOf,
  getIntent,
  hashOf,
  type IntentFile,
  type IntentView,
  pick,
  prdFile,
  readOne,
  stageOf,
  stamp,
  workDir,
} from "./intents.ts";
import { checkPrd, diffLines, type PrdProblem, problemText } from "./prd-text.ts";
import { commitText, type Head, headOf, missingText, needRepo, type Repo, reposOf, textAt } from "./repo-docs.ts";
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

/* the repo and the branch as they are, for an intent whose requirements are in one */
type InRepo = { repo: Repo; head: Head };

/* Where this intent's requirements are, decided with the first version: a change of the setting is for the next intents */
function placeOf(home: string, project: string, folder: string, it: IntentFile, doc: Doc): InRepo | null {
  if (it.location) return doc.inRepo?.repo && doc.inRepo.head ? { repo: doc.inRepo.repo, head: doc.inRepo.head } : null;
  const { documents } = readSettings(home, project);
  if (it.documents?.prd?.length || !documents) return null;
  const repo = needRepo(reposOf(home, project), documents.repo);
  const branch = `${it.type ?? "feat"}/${folder}/intent`;
  const [id] = folder.split("-");
  it.location = { repo: documents.repo, branch, path: fillPath(documents.path, id!, folder.slice(id!.length + 1)) };
  return { repo, head: headOf(repo, branch) };
}

const needText = (home: string, project: string, it: IntentFile, doc: Doc) => {
  if (!doc.missing) return;
  const at = it.location!;
  const { machine } = it.documents!.prd!.at(-1)!;
  const name = reposOf(home, project).name(at.repo);
  throw new ProjectError("not-found", missingText(at, name, { why: doc.missing, machine }));
};

/* what was committed by hand is already in the repo; the rest is written now */
function commitOf(it: IntentFile, folder: string, text: string, version: number, by: Actor, at: InRepo, note?: string) {
  if (by.via === OUTSIDE) {
    if (at.head.diverged)
      throw new ProjectError(
        "stale",
        `the branch ${it.location!.branch} of ${at.repo.name} went two ways, here and on its remote; join them in git first`,
      );
    return at.head.tip!;
  }
  const message = `docs: requirements of intent ${folder.split("-")[0]}, version ${version}\n\n${it.title}\n${note ? `\n${note}\n` : ""}`;
  const commit = commitText(at.repo, it.location!, text, message, {
    head: at.head,
    before: it.documents?.prd?.at(-1)?.commit ?? null,
  });
  at.head = { tip: commit, local: commit, diverged: false };
  return commit;
}

/* under the caller's lock, which writes intent.yaml last: cut before that, the text shows as changed outside Forge */
function addVersion(
  home: string,
  project: string,
  folder: string,
  it: IntentFile,
  text: string,
  by: Actor,
  at: InRepo | null,
  note?: string,
) {
  const all = it.documents?.prd ?? [];
  const version = (all.at(-1)?.version ?? 0) + 1;
  const commit = at ? commitOf(it, folder, text, version, by, at, note) : undefined;
  if (!at) {
    put(versionFile(home, project, folder, version), text);
    put(prdFile(home, project, folder), text);
  }
  const made: PrdVersion = {
    version,
    hash: hashOf(text),
    ...(commit ? { commit } : {}),
    ...(note ? { note } : {}),
    ...stamp(home, by),
  };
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
  const r = change(home, project, ref, by, (it, folder, doc) => {
    active(it);
    needText(home, project, it, doc);
    const state = it.stages.prd?.state ?? "pending";
    const now = stageOf(it).id;
    if (state !== "done" && (now !== "prd" || !["running", "changes", "waiting"].includes(state)))
      throw new ProjectError("invalid", "this intent is not at its requirements; call next_step");
    const { outside } = doc;
    const latest = latestOf(it, outside);
    if (input.base !== latest) throw stale(latest, input.base);
    const before = outside ?? (latest ? textOf(home, project, folder, it, doc, latest) : null);
    if (before === text) throw new ProjectError("invalid", `this is the same text as version ${latest}`);
    const at = placeOf(home, project, folder, it, doc);
    if (outside !== null) addVersion(home, project, folder, it, outside, { via: OUTSIDE }, at);
    version = addVersion(home, project, folder, it, text, by, at, note);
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
  const r = change(home, project, ref, by, (it, folder, doc) => {
    active(it);
    needText(home, project, it, doc);
    const { outside } = doc;
    const state = it.stages.prd?.state;
    const latest = latestOf(it, outside);
    if (!latest || (state !== "waiting" && !(state === "done" && verdict === "changes")))
      throw new ProjectError(
        "invalid",
        state === "done" ? "the requirements are already approved" : "there are no requirements waiting for a decision",
      );
    if (input.version !== latest) throw stale(latest, input.version);
    /* a file changed by hand again keeps its number until someone decides on it */
    if (input.hash !== undefined && outside !== null && input.hash !== hashOf(outside))
      throw new ProjectError("stale", "the text changed after you read it; read it again");
    if (outside !== null) {
      if (verdict === "approved") need(outside);
      addVersion(home, project, folder, it, outside, { via: OUTSIDE }, placeOf(home, project, folder, it, doc));
    }
    const at = stamp(home, by);
    const { commit } = it.documents!.prd!.at(-1)!;
    it.decisions.push({
      what: "prd",
      verdict,
      version: latest,
      ...(comment ? { comment } : {}),
      ...(commit ? { commit } : {}),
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

function textOf(home: string, project: string, folder: string, it: IntentFile, doc: Doc, version: number): string {
  if (it.location) {
    const v = it.documents!.prd!.find((x) => x.version === version)!;
    const { repo, head } = doc.inRepo!;
    const text = repo && v.commit ? textAt(repo, v.commit, it.location.path) : null;
    if (text !== null) return text;
    /* the same text in another commit: the branch was rebased and pushed from elsewhere */
    const now = repo && head?.tip ? textAt(repo, head.tip, it.location.path) : null;
    if (now !== null && hashOf(now) === v.hash) return now;
    throw new ProjectError("not-found", `the text of version ${version} is not on this machine (commit ${v.commit})`);
  }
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
  const { it, doc: now } = readOne(home, project, folder);
  needText(home, project, it, now);
  const latest = doc.version;
  const get = (v: unknown): string => {
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > latest)
      throw new ProjectError("not-found", `no version ${String(v)}; the latest is ${latest}`);
    return now.outside !== null && v === latest ? now.outside : textOf(home, project, folder, it, now, v as number);
  };
  /* an old commit can be on another machine only: the text asked for is still worth showing */
  const before = (v: unknown): string | null => {
    try {
      return get(v);
    } catch (e) {
      if (it.location && Number.isInteger(v) && (v as number) >= 1 && (v as number) <= latest) return null;
      throw e;
    }
  };
  const version = (want.version ?? latest) as number;
  const text = get(version);
  const old = want.compare === undefined || want.compare === null ? null : before(want.compare);
  return {
    version,
    latest,
    hash: hashOf(text),
    text,
    versions: doc.versions,
    problems: doc.outside && version === latest ? checkPrd(text) : [],
    ...(old === null ? {} : { compare: want.compare as number, changes: diffLines(old, text) }),
  };
}
