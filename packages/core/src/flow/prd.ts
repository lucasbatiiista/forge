/* The two documents of an intent, its requirements (S18, S21, R11, R12) and its Spec: the agent submits the text, Forge
   checks it and keeps every version, and the dev approves one or asks for changes.
     projects/<id>/work/<intent>/prd.md, spec.md     the latest version, which the dev can also edit by hand
                                /versions/prd-N.md   each version as it was submitted (spec-N.md)
   or, when the project keeps them in a repo, both on the intent's branch, each version a commit (repo-docs.ts).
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
  type Docs,
  docFile,
  folderOf,
  getIntent,
  hashOf,
  type IntentFile,
  type IntentView,
  latestOf,
  pick,
  readOne,
  stageOf,
  stamp,
  workDir,
} from "./intents.ts";
import { placed } from "./plan-list.ts";
import {
  checkPrd,
  checkShort,
  checkSpec,
  criteriaOf,
  type DocProblem,
  diffLines,
  problemText,
  sectionText,
} from "./prd-text.ts";
import {
  commitText,
  DOC_NAME,
  type Head,
  headOf,
  missingText,
  needRepo,
  newestOf,
  type Repo,
  reposOf,
  textAt,
} from "./repo-docs.ts";
import { needNoReview } from "./reviews.ts";
import {
  type Criterion,
  type DocKind,
  type DocRead,
  type DocVersion,
  isAgent,
  isShort,
  OUTSIDE,
  type Plan,
  SHORT_UNIT,
  stageKey,
} from "./types.ts";
import { readUnit } from "./units.ts";

const TEXT_MAX = 100_000;
const NOTE_MAX = 600;
const COMMENT_MAX = 4_000;

/* everything that is wrong with the text, for the caller to fix in one go */
export class DocError extends ProjectError {
  constructor(
    kind: DocKind,
    public problems: DocProblem[],
  ) {
    super(
      "invalid",
      `${DOC_NAME[kind]} ${kind === "prd" ? "have" : "has"} ${problems.length === 1 ? "a problem" : `${problems.length} problems`}:\n${problems
        .map((p) => `- ${p.code} · ${problemText(p)}`)
        .join("\n")}`,
    );
  }
}

const versionFile = (home: string, project: string, folder: string, kind: DocKind, n: number) =>
  join(workDir(home, project), folder, "versions", `${kind}-${n}.md`);

function put(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/* `criteria`: of the approved requirements, for a Spec; null for a diagnosis or a mini-spec, which has its own */
const problemsOf = (kind: DocKind, text: string, criteria: Criterion[] | null) =>
  kind === "prd"
    ? checkPrd(text)
    : !criteria
      ? checkShort(text)
      : checkSpec(
          text,
          criteria.map((c) => c.id),
        );
function need(kind: DocKind, text: string, criteria: Criterion[] | null) {
  const problems = problemsOf(kind, text, criteria);
  if (problems.length) throw new DocError(kind, problems);
}

/* the repo and the branch as they are, for an intent whose documents are in one */
type InRepo = { repo: Repo; head: Head };

/* Where this intent's documents are, decided with the first version of its requirements: a change of the setting is for
   the next intents, and the Spec goes where the requirements are (C15) */
function placeOf(home: string, project: string, folder: string, it: IntentFile): InRepo | null {
  if (it.location) {
    const repo = reposOf(home, project).get(it.location.repo);
    return repo && { repo, head: headOf(repo, it.location.branch) };
  }
  const { documents } = readSettings(home, project);
  if (it.documents?.prd?.length || it.documents?.spec?.length || !documents) return null;
  const repo = needRepo(reposOf(home, project), documents.repo);
  const branch = `${it.type ?? "feat"}/${folder}/intent`;
  const [id] = folder.split("-");
  it.location = { repo: documents.repo, branch, path: fillPath(documents.path, id!, folder.slice(id!.length + 1)) };
  return { repo, head: headOf(repo, branch) };
}

/* the texts a write needs to be on this machine: a Spec is checked against its requirements */
const needTexts = (home: string, project: string, it: IntentFile, docs: Docs, kinds: readonly DocKind[]) => {
  for (const kind of kinds) {
    const { missing } = docs[kind];
    if (!missing) continue;
    const at = it.location!;
    const { machine } = it.documents![kind]!.at(-1)!;
    const name = reposOf(home, project).name(at.repo);
    throw new ProjectError("not-found", missingText(kind, at, name, { why: missing, machine }));
  }
};
const needed = (it: IntentFile, kind: DocKind): readonly DocKind[] =>
  kind === "prd" ? ["prd"] : isShort(it.profile) ? ["spec"] : ["prd", "spec"];

/* what was committed by hand is already in the repo; the rest is written now */
function commitOf(
  it: IntentFile,
  folder: string,
  kind: DocKind,
  text: string,
  version: number,
  by: Actor,
  at: InRepo,
  note?: string,
) {
  if (by.via === OUTSIDE) {
    if (at.head.diverged)
      throw new ProjectError(
        "stale",
        `the branch ${it.location!.branch} of ${at.repo.name} went two ways, here and on its remote; join them in git first`,
      );
    return at.head.tip!;
  }
  const message = `docs: ${kind === "prd" ? "requirements" : "spec"} of intent ${folder.split("-")[0]}, version ${version}\n\n${it.title}\n${note ? `\n${note}\n` : ""}`;
  const commit = commitText(at.repo, it.location!, kind, text, message, {
    head: at.head,
    before: newestOf(
      at.repo,
      (["prd", "spec"] as const).flatMap((k) => it.documents?.[k]?.at(-1)?.commit ?? []),
    ),
    first: !it.documents?.[kind]?.length,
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
  kind: DocKind,
  text: string,
  by: Actor,
  at: InRepo | null,
  more: { note?: string; requirements?: number },
) {
  const { note, requirements } = more;
  const all = it.documents?.[kind] ?? [];
  const version = (all.at(-1)?.version ?? 0) + 1;
  const commit = at ? commitOf(it, folder, kind, text, version, by, at, note) : undefined;
  if (!at) {
    put(versionFile(home, project, folder, kind, version), text);
    put(docFile(home, project, folder, kind), text);
  }
  const made: DocVersion = {
    version,
    hash: hashOf(text),
    ...(commit ? { commit } : {}),
    ...(note ? { note } : {}),
    ...(requirements ? { requirements } : {}),
    ...stamp(home, by),
  };
  it.documents = { ...it.documents, [kind]: [...all, made] };
  return version;
}

const stale = (kind: DocKind, latest: number, given: unknown) =>
  new ProjectError(
    "stale",
    latest
      ? `${DOC_NAME[kind]} ${kind === "prd" ? "are" : "is"} at version ${latest}${typeof given === "number" ? `, not ${given}` : ""}; read it again`
      : kind === "prd"
        ? "there are no requirements yet; the first submission has base 0"
        : "there is no Spec yet; the first submission has base 0",
  );

/* what the approved requirements ask for: a Spec and a work plan answer to each one (C11, C20) */
export function criteriaFrom(home: string, project: string, folder: string, it: IntentFile, docs: Docs): Criterion[] {
  const short = isShort(it.profile);
  const kind = short ? "spec" : "prd";
  return criteriaOf(
    docs[kind].outside ?? textOf(home, project, folder, it, kind, docs[kind], latestOf(it, kind, docs[kind])),
    short,
  );
}
/* what a Spec is checked against */
const criteriaFor = (home: string, project: string, folder: string, it: IntentFile, kind: DocKind, docs: Docs) =>
  kind === "prd" ? [] : isShort(it.profile) ? null : criteriaFrom(home, project, folder, it, docs);

/* A diagnosis or a mini-spec is built as one work unit, which Forge makes from it: there is no list to approve. With
   more than one repo in the project, who writes it says which it touches. */
function planOf(
  home: string,
  project: string,
  folder: string,
  it: IntentFile,
  text: string,
  spec: number,
  given: unknown,
  by: Actor,
): Plan {
  const known = readSettings(home, project).repos.map((r) => r.name);
  const names = `the project's repos: ${known.join(", ")}`;
  if (given !== undefined && given !== null && !(Array.isArray(given) && given.every((x) => typeof x === "string")))
    throw new ProjectError("invalid", `repos is a list of names of ${names}`);
  const before = it.plan?.units[0]?.repos.filter((r) => known.includes(r)) ?? [];
  const asked = (given as string[] | null | undefined)?.length ? [...new Set(given as string[])] : before;
  const wrong = asked.filter((r) => !known.includes(r));
  if (wrong.length) throw new ProjectError("invalid", `"${wrong.join(", ")}" is not one of ${names}`);
  if (!asked.length && known.length > 1)
    throw new ProjectError("invalid", `say which repos it touches (repos), from ${names}`);
  const version = (it.plan?.version ?? 0) + 1;
  /* what is in the intent's branch stays there: what changed is another unit, on top of it */
  const last = it.plan?.units[0]?.key ?? SHORT_UNIT;
  const key = readUnit(home, project, folder, last)?.state === "done" ? `${SHORT_UNIT}-${version}` : last;
  const { repos, units } = placed(project, known, it.plan?.repos?.filter((r) => !known.includes(r.name)) ?? [], [
    {
      key,
      title: it.title,
      description: sectionText(text, it.profile === "bugfix" ? 1 : 2, 600),
      criteria: criteriaOf(text, true).map((c) => c.id),
      repos: asked.length ? asked : known,
      depends_on: [],
    },
  ]);
  return {
    version,
    spec,
    units,
    ...(repos.length ? { repos } : {}),
    ...stamp(home, by),
  };
}

/* for the page and the CLI; empty when there are none yet, or their text is not on this machine */
export function readCriteria(home: string, project: string, ref: unknown): Criterion[] {
  try {
    const folder = folderOf(home, project, ref);
    const { it, docs } = readOne(home, project, folder);
    const kind = isShort(it.profile) ? "spec" : "prd";
    return it.documents?.[kind]?.length && !docs[kind].missing ? criteriaFrom(home, project, folder, it, docs) : [];
  } catch {
    return [];
  }
}

export type DocInput = { text?: unknown; base?: unknown; note?: unknown; requirements?: unknown; repos?: unknown };

/* A new version, from the agent or edited by the dev. It names the version it was made from, so that nobody's change is
   lost, and it always goes back to the dev: an approval is of one exact text (C35). A Spec also names the version of the
   requirements it was written from (C12), which has to be the approved one. */
export function submitDoc(
  home: string,
  project: string,
  ref: unknown,
  kind: DocKind,
  input: DocInput,
  by: Actor,
): IntentView {
  if (typeof input.text !== "string" || !input.text.trim()) throw new ProjectError("invalid", "the text is required");
  if (input.text.length > TEXT_MAX)
    throw new ProjectError(
      "invalid",
      `${DOC_NAME[kind]} ${kind === "prd" ? "take" : "takes"} up to ${TEXT_MAX} characters`,
    );
  if (input.note !== undefined && input.note !== null && typeof input.note !== "string")
    throw new ProjectError("invalid", "the note is a text");
  const note = input.note?.trim().replace(/\s+/g, " ");
  if (note && note.length > NOTE_MAX) throw new ProjectError("invalid", `the note takes up to ${NOTE_MAX} characters`);
  const text = `${input.text.replaceAll("\r\n", "\n").trimEnd()}\n`;
  if (kind === "prd") need(kind, text, []);
  let version = 0;
  const r = change(home, project, ref, by, (it, folder, docs) => {
    active(it);
    if (!isAgent(by.via)) needNoReview(home, project, folder, kind);
    needTexts(home, project, it, docs, needed(it, kind));
    const state = it.stages[kind]?.state ?? "pending";
    const now = stageOf(it).id;
    if (state !== "done" && (now !== kind || !["running", "changes", "waiting"].includes(state)))
      throw new ProjectError(
        "invalid",
        `this intent is not at its ${kind === "prd" ? "requirements" : "Spec"}; call next_step`,
      );
    if (it.stages[kind]?.waiting_for === "answers")
      throw new ProjectError("invalid", "there are questions waiting for the user; call next_step");
    const { outside } = docs[kind];
    const latest = latestOf(it, kind, docs[kind]);
    if (input.base !== latest) throw stale(kind, latest, input.base);
    let from: number | undefined;
    const short = kind === "spec" && isShort(it.profile);
    if (short) need(kind, text, null);
    else if (kind === "spec") {
      from = latestOf(it, "prd", docs.prd);
      if (input.requirements !== from)
        throw new ProjectError(
          "stale",
          `the approved requirements are at version ${from}${typeof input.requirements === "number" ? `, not ${input.requirements}` : "; say which version this Spec was made from (requirements)"}; read them again`,
        );
      need(kind, text, criteriaFrom(home, project, folder, it, docs));
    }
    const last = it.documents?.[kind]?.at(-1);
    const before = outside ?? (latest ? textOf(home, project, folder, it, kind, docs[kind], latest) : null);
    /* a Spec can be right as it is for new requirements, or for an answer that changed: it is confirmed as a version */
    const asked = it.decisions.findLast((d) => d.what === kind);
    const confirms =
      kind === "spec" && state === "running" && !(asked?.verdict === "changes" && asked.version === latest);
    if (before === text && !confirms) throw new ProjectError("invalid", `this is the same text as version ${latest}`);
    const at = placeOf(home, project, folder, it);
    if (outside !== null)
      addVersion(home, project, folder, it, kind, outside, { via: OUTSIDE }, at, { requirements: last?.requirements });
    version = addVersion(home, project, folder, it, kind, text, by, at, { note, requirements: from });
    const { at: made } = it.documents![kind]!.at(-1)!;
    if (short) it.plan = planOf(home, project, folder, it, text, version, input.repos, by);
    /* a diagnosis asks for no approval: the user reads it and starts the correction, or not (FL-TRACK-02). Their own
       edit is saved like any other, and one made after something was built from it waits for them. */
    const goesOn = short && it.profile === "bugfix" && !it.construction && by.via !== "ui";
    it.stages[kind] = goesOn ? { state: "done", at: made } : { state: "waiting", at: made, waiting_for: kind };
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.submitted",
    ref: { intent: r.folder, title: r.view.title, via: by.via, ...about(r.view, kind) },
    to: String(version),
  });
  return r.view;
}

/* the requirements are what an event is about when it does not say */
const about = (i: IntentView, kind: DocKind) =>
  kind === "spec" ? { doc: stageKey(i.profile, "spec") as "spec" | "diagnosis" | "mini" } : {};

export type DocDecision = { verdict?: unknown; version?: unknown; comment?: unknown; hash?: unknown };

/* The dev approves the version they read, or says what to change (C32-C34). Changes can also be asked for after the
   approval, which drops it. */
export function decideDoc(
  home: string,
  project: string,
  ref: unknown,
  kind: DocKind,
  input: DocDecision,
  by: Actor,
): IntentView {
  const verdict = pick(
    input.verdict ?? "approved",
    ["approved", "changes"] as const,
    `the verdict on ${DOC_NAME[kind]}`,
  );
  const comment = typeof input.comment === "string" ? input.comment.trim() : "";
  if (verdict === "changes" && !comment)
    throw new ProjectError("invalid", "say what to change: the comment is required");
  if (comment.length > COMMENT_MAX)
    throw new ProjectError("invalid", `the comment takes up to ${COMMENT_MAX} characters`);
  const r = change(home, project, ref, by, (it, folder, docs) => {
    active(it);
    needNoReview(home, project, folder, kind);
    needTexts(home, project, it, docs, needed(it, kind));
    if (it.stages.closing?.state === "done")
      throw new ProjectError("invalid", "this intent is done; what is new is another intent");
    const { outside } = docs[kind];
    const stage = it.stages[kind];
    const state = stage?.state;
    const latest = latestOf(it, kind, docs[kind]);
    if (!latest || (stage?.waiting_for !== kind && !(state === "done" && verdict === "changes")))
      throw new ProjectError(
        "invalid",
        state === "done"
          ? `${DOC_NAME[kind]} ${kind === "prd" ? "are" : "is"} already approved`
          : kind === "prd"
            ? "there are no requirements waiting for a decision"
            : "there is no Spec waiting for a decision",
      );
    if (input.version !== latest) throw stale(kind, latest, input.version);
    /* a file changed by hand again keeps its number until someone decides on it */
    if (input.hash !== undefined && outside !== null && input.hash !== hashOf(outside))
      throw new ProjectError("stale", "the text changed after you read it; read it again");
    if (outside !== null) {
      if (verdict === "approved") need(kind, outside, criteriaFor(home, project, folder, it, kind, docs));
      const requirements = it.documents![kind]!.at(-1)!.requirements;
      addVersion(home, project, folder, it, kind, outside, { via: OUTSIDE }, placeOf(home, project, folder, it), {
        requirements,
      });
      if (kind === "spec" && isShort(it.profile) && verdict === "approved")
        it.plan = planOf(home, project, folder, it, outside, latest, undefined, by);
    }
    const at = stamp(home, by);
    const { commit } = it.documents![kind]!.at(-1)!;
    it.decisions.push({
      what: kind,
      verdict,
      version: latest,
      ...(comment ? { comment } : {}),
      ...(commit ? { commit } : {}),
      who: readUserName(home) ?? "",
      ...at,
    });
    it.stages[kind] = { state: verdict === "approved" ? "done" : "changes", at: at.at };
    return undefined;
  });
  logActivity(home, project, {
    kind: verdict === "approved" ? "intent.approved" : "intent.changes",
    ref: { intent: r.folder, title: r.view.title, via: by.via, ...about(r.view, kind) },
    to: String(input.version),
  });
  return r.view;
}

function textOf(
  home: string,
  project: string,
  folder: string,
  it: IntentFile,
  kind: DocKind,
  doc: Doc,
  version: number,
): string {
  if (it.location) {
    const v = it.documents![kind]!.find((x) => x.version === version)!;
    const { repo, head } = doc.inRepo!;
    const text = repo && v.commit ? textAt(repo, v.commit, it.location.path, kind) : null;
    if (text !== null) return text;
    /* the same text in another commit: the branch was rebased and pushed from elsewhere */
    const now = repo && head?.tip ? textAt(repo, head.tip, it.location.path, kind) : null;
    if (now !== null && hashOf(now) === v.hash) return now;
    throw new ProjectError("not-found", `the text of version ${version} is not on this machine (commit ${v.commit})`);
  }
  const file = versionFile(home, project, folder, kind, version);
  if (existsSync(file)) return readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  throw new ProjectError("not-found", `the text of version ${version} is gone (versions/${kind}-${version}.md)`);
}

/* one version, the latest by default, and what changed since another */
export function readDoc(
  home: string,
  project: string,
  ref: unknown,
  kind: DocKind,
  want: { version?: unknown; compare?: unknown } = {},
): DocRead {
  const folder = folderOf(home, project, ref);
  const i = getIntent(home, project, folder);
  if (i.invalid) throw new ProjectError("invalid", `${folder}: ${i.invalid}`);
  const doc = kind === "prd" ? i.requirements : i.spec;
  if (!doc) throw new ProjectError("not-found", `this intent has no ${kind === "prd" ? "requirements" : "Spec"} yet`);
  const { it, docs } = readOne(home, project, folder);
  const now = docs[kind];
  needTexts(home, project, it, docs, [kind]);
  const latest = doc.version;
  const get = (v: unknown): string => {
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > latest)
      throw new ProjectError("not-found", `no version ${String(v)}; the latest is ${latest}`);
    return now.outside !== null && v === latest
      ? now.outside
      : textOf(home, project, folder, it, kind, now, v as number);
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
    problems:
      doc.outside && version === latest && !(kind === "spec" && !isShort(it.profile) && docs.prd.missing)
        ? problemsOf(kind, text, criteriaFor(home, project, folder, it, kind, docs))
        : [],
    ...(old === null ? {} : { compare: want.compare as number, changes: diffLines(old, text) }),
  };
}
