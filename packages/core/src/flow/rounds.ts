/* The interview (S16, S17): questions to the dev, in rounds, answered on the page or in the chat, and the facts the
   agent found, each with its source:
     projects/<id>/work/<intent>/interview.yaml
   A round waits until every question of it is settled. The split of a large idea and the Spec ask in the same file. */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity } from "../projects/activity.ts";
import { isoNow, ProjectError } from "../projects/projects.ts";
import { expand, readSettings } from "../projects/settings.ts";
import {
  type Actor,
  active,
  change,
  folderOf,
  getIntent,
  type IntentView,
  isObject,
  LEVELS,
  oneLine,
  pick,
  stageOf,
  stamp,
  waitsBeforeSpec,
  workDir,
} from "./intents.ts";
import { openFindings } from "./reviews.ts";
import type { Fact, IntentFile, Question, Round, StageId } from "./types.ts";

const QUESTIONS_MAX = 12;
const TEXT_MAX = 600;
const ANSWER_MAX = 4_000;
const FACTS_MAX = 20;
const SOURCE_MAX = 500;
/* the stages that ask */
const ASKING: readonly StageId[] = ["split", "interview", "spec"];

type Interview = { rounds: Round[]; facts: Fact[] };

const fileOf = (home: string, project: string, folder: string) =>
  join(workDir(home, project), folder, "interview.yaml");

function read(home: string, project: string, folder: string): Interview {
  const file = fileOf(home, project, folder);
  if (!existsSync(file)) return { rounds: [], facts: [] };
  let raw: unknown;
  try {
    raw = Bun.YAML.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new ProjectError("invalid", `${folder}: interview.yaml is not valid YAML: ${(e as Error).message}`);
  }
  const rounds = isObject(raw) ? raw.rounds : null;
  if (
    !Array.isArray(rounds) ||
    !rounds.every((r) => isObject(r) && Array.isArray(r.questions) && r.questions.every((q) => isObject(q) && q.id))
  )
    throw new ProjectError("invalid", `${folder}: interview.yaml has no valid rounds`);
  const facts = (raw as Record<string, unknown>).facts ?? [];
  if (
    !Array.isArray(facts) ||
    !facts.every((f) => isObject(f) && [f.id, f.text, f.source].every((x) => typeof x === "string"))
  )
    throw new ProjectError("invalid", `${folder}: interview.yaml has no valid facts`);
  return { rounds: rounds as Round[], facts: facts as Fact[] };
}

function write(home: string, project: string, folder: string, { rounds, facts }: Interview) {
  const file = fileOf(home, project, folder);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${Bun.YAML.stringify({ schema: 1, rounds, ...(facts.length ? { facts } : {}) }, null, 2)}\n`);
  renameSync(tmp, file);
}

export const readInterview = (home: string, project: string, ref: unknown): Interview =>
  read(home, project, folderOf(home, project, ref));
export const readRounds = (home: string, project: string, ref: unknown): Round[] =>
  readInterview(home, project, ref).rounds;

/* Only the current stage's questions count as open: a split given up can leave some that nobody will answer. */
export const openIn = (rounds: Round[], stage: StageId): Question[] =>
  rounds.filter((r) => r.stage === stage).flatMap((r) => r.questions.filter((q) => q.state === "open"));
const numbered = (ids: string[]) => Math.max(0, ...ids.map((id) => Number(id.slice(1)) || 0));

/* the stage that asks and is running now, never one still to come */
function asking(it: IntentFile): StageId | null {
  active(it);
  const now = stageOf(it);
  if (now.id === "spec" && now.waitingFor === "level") return null;
  return ASKING.includes(now.id) && now.available && now.state !== "done" ? now.id : null;
}

/* the requirements are being written: what comes up then goes back to the interview (S11) */
function writing(it: IntentFile): boolean {
  active(it);
  const now = stageOf(it);
  return now.id === "prd" && now.available && now.state === "running";
}

/* open questions out of the rounds; what was answered or said stays */
function withoutOpen(rounds: Round[], stage: StageId): Round[] {
  for (const x of rounds) if (x.stage === stage) x.questions = x.questions.filter((q) => q.state !== "open");
  return rounds.filter((x) => x.questions.length || x.comments?.length);
}

/* A diagnosis or a mini-spec asks and finds in its own stage. When the intent becomes a larger type, that is what is
   known of the product, for the interview to start from. */
export function toInterview(home: string, project: string, ref: unknown, by: Actor): IntentView {
  return change(home, project, ref, by, (_it, folder) => {
    const all = read(home, project, folder);
    const rounds = withoutOpen(all.rounds, "spec");
    for (const x of [...rounds, ...all.facts]) if (x.stage === "spec") x.stage = "interview";
    write(home, project, folder, { rounds, facts: all.facts });
    return undefined;
  }).view;
}

/* How much of the technical decisions goes through the dev (R1). It can change while the Spec is being made and holds
   from there on (C4): with less asked, what was still open goes back to the agent. */
export function chooseLevel(home: string, project: string, ref: unknown, level: unknown, by: Actor): IntentView {
  const chosen = pick(level, LEVELS, "the level of participation");
  const r = change(home, project, ref, by, (it, folder) => {
    active(it);
    const now = stageOf(it);
    if (now.id !== "spec" || !now.available)
      throw new ProjectError("invalid", "the level of participation is chosen while the Spec is being made");
    if (waitsBeforeSpec(getIntent(home, project, folder)))
      throw new ProjectError(
        "invalid",
        "this intent waits for the ones it depends on before its Spec; the user can let it go on without waiting",
      );
    const before = it.participation?.level;
    if (before === chosen) return false;
    const at = stamp(home, by);
    const who = readUserName(home) ?? "";
    it.participation = { level: chosen, who, ...at };
    it.decisions.push({ what: "level", verdict: "approved", level: chosen, who, ...at });
    if (!it.stages.spec) it.stages.spec = { state: "pending", at: at.at };
    if (before && LEVELS.indexOf(chosen) > LEVELS.indexOf(before) && it.stages.spec.waiting_for === "answers") {
      const all = read(home, project, folder);
      write(home, project, folder, { ...all, rounds: withoutOpen(all.rounds, "spec") });
      it.stages.spec = { state: "pending", at: at.at };
    }
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.level",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: chosen,
  });
  return r.view;
}

/* one more round, from the agent; the intent then waits for the dev */
export function askQuestions(home: string, project: string, ref: unknown, questions: unknown, by: Actor): IntentView {
  if (!Array.isArray(questions) || !questions.length || questions.length > QUESTIONS_MAX)
    throw new ProjectError("invalid", `a round has from 1 to ${QUESTIONS_MAX} questions`);
  const clean = questions.map((q, n): Omit<Question, "id"> => {
    const at = `question ${n + 1}`;
    if (!isObject(q)) throw new ProjectError("invalid", `${at} is not an object`);
    const options =
      q.options === undefined || q.options === null || (Array.isArray(q.options) && !q.options.length)
        ? undefined
        : Array.isArray(q.options) && q.options.length <= 8
          ? q.options.map((o) => oneLine(o, `${at}: an option`, 200))
          : null;
    if (options === null) throw new ProjectError("invalid", `${at}: options is a list of up to 8 texts`);
    return {
      text: oneLine(q.text, `${at}: the text`, TEXT_MAX),
      ...(options ? { options } : {}),
      recommended: oneLine(q.recommended, `${at}: the recommended answer`, TEXT_MAX),
      ...(q.why ? { why: oneLine(q.why, `${at}: the reason`, TEXT_MAX) } : {}),
      state: "open",
    };
  });
  const r = change(home, project, ref, by, (it, folder) => {
    const reopens =
      writing(it) ||
      (stageOf(it).waitingFor === "prd" && !!openFindings(getIntent(home, project, folder), "prd").length);
    const stage = reopens ? "interview" : asking(it);
    if (!stage) throw new ProjectError("invalid", "this intent is not at a stage that asks questions; call next_step");
    const all = read(home, project, folder);
    /* a finding of the review can be a choice of the user's: asked before they read the document */
    const found = openFindings(getIntent(home, project, folder), stage === "spec" ? "spec" : "prd").length > 0;
    if (it.stages[stage]?.state === "waiting" && !(found && it.stages[stage]?.waiting_for === "spec"))
      throw new ProjectError("invalid", "the intent already waits for the user; call next_step to see for what");
    if (stage === "spec") {
      if (it.stages.spec?.state !== "running" && !found)
        throw new ProjectError("invalid", "this intent is not at its Spec yet; call next_step");
      if (it.participation?.level === "auto")
        throw new ProjectError(
          "invalid",
          "the user left every technical choice to you: decide, and list each choice with its reason in the Spec",
        );
    }
    const first = numbered(all.rounds.flatMap((x) => x.questions.map((q) => q.id))) + 1;
    /* Still open while the stage is not waiting: a write cut in the middle, or a split given up and taken again. This
       round takes the place of what is open; what was answered stays. */
    all.rounds = withoutOpen(all.rounds, stage);
    all.rounds.push({
      at: isoNow(),
      via: by.via,
      stage,
      questions: clean.map((q, n) => ({ id: `Q${first + n}`, ...q })),
    });
    write(home, project, folder, all);
    it.stages[stage] = { state: "waiting", at: isoNow(), waiting_for: "answers" };
    if (reopens) it.stages.prd = { state: "pending", at: isoNow() };
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.asked",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: String(clean.length),
  });
  return r.view;
}

export type AnswersInput = { answers?: unknown; all_recommended?: unknown; comment?: unknown };

/* The dev's answers: a text, the recommended one, "leave it out" or "not decided yet". Some can come now and the rest later; one already given
   can change, and the earlier one is kept. `comment`: anything else they want taken into account. */
export function answerQuestions(
  home: string,
  project: string,
  ref: unknown,
  input: AnswersInput,
  by: Actor,
): IntentView {
  const given = input.answers === undefined || input.answers === null ? [] : input.answers;
  if (!Array.isArray(given) || !given.every(isObject)) throw new ProjectError("invalid", "answers is a list");
  if (input.comment !== undefined && input.comment !== null && typeof input.comment !== "string")
    throw new ProjectError("invalid", "the comment is a text");
  const comment = input.comment?.trim();
  if (comment && comment.length > ANSWER_MAX)
    throw new ProjectError("invalid", `the comment takes up to ${ANSWER_MAX} characters`);
  if (!given.length && input.all_recommended !== true && !comment)
    throw new ProjectError("invalid", "there is no answer to record");
  let n = 0;
  const r = change(home, project, ref, by, (it, folder) => {
    const stage = asking(it);
    const file = read(home, project, folder);
    if (!file.rounds.length) throw new ProjectError("invalid", "this intent has no questions");
    if (!stage) throw new ProjectError("invalid", "this stage is already closed; its answers do not change");
    if (comment && !file.rounds.some((x) => x.stage === stage))
      throw new ProjectError("invalid", "nothing was asked at this stage yet, so there is no round to comment on");
    const all = file.rounds.filter((x) => x.stage === stage).flatMap((x) => x.questions);
    const settle = (q: Question, state: Question["state"], answer?: string) => {
      if (q.state === state && q.answer === answer) return;
      const previous =
        q.state === "answered" ? [...(q.previous ?? []), { answer: q.answer!, at: q.at!, via: q.via! }] : q.previous;
      q.answer = answer;
      if (answer === undefined) delete q.answer;
      Object.assign(q, { state, who: readUserName(home) ?? "", via: by.via, at: isoNow() }, previous && { previous });
      n++;
    };
    for (const a of given as Record<string, unknown>[]) {
      const q = all.find((x) => x.id === a.id);
      if (!q) throw new ProjectError("not-found", `no question "${String(a.id)}" at this stage`);
      if (a.out_of_scope === true) settle(q, "out-of-scope");
      else if (a.unspecified === true) settle(q, "unspecified");
      else if (a.recommended === true) settle(q, "answered", q.recommended);
      else {
        if (typeof a.answer !== "string" || !a.answer.trim())
          throw new ProjectError("invalid", `${q.id}: give an answer, recommended, out_of_scope or unspecified`);
        if (a.answer.length > ANSWER_MAX)
          throw new ProjectError("invalid", `${q.id}: an answer takes up to ${ANSWER_MAX} characters`);
        settle(q, "answered", a.answer.trim());
      }
    }
    if (input.all_recommended === true)
      for (const q of all) if (q.state === "open") settle(q, "answered", q.recommended);
    if (!n && !comment) return false;
    if (comment) {
      const round = file.rounds.findLast((x) => x.stage === stage)!;
      const said = { text: comment, who: readUserName(home) ?? "", at: isoNow(), via: by.via };
      round.comments = [...(round.comments ?? []), said];
    }
    write(home, project, folder, file);
    /* answered in the chat, the agent goes on by itself; on the page, it has to be called */
    const waits = it.stages[stage]?.waiting_for;
    if ((waits === "answers" && !openIn(file.rounds, stage).length) || waits === "spec")
      /* a Spec already written came from the answers before: it goes back to the agent */
      it.stages[stage] = { state: by.via === "ui" || by.via === "cli" ? "pending" : "running", at: isoNow() };
    return undefined;
  });
  if (n)
    logActivity(home, project, {
      kind: "intent.answered",
      ref: { intent: r.folder, title: r.view.title, via: by.via },
      to: String(n),
    });
  else if (comment)
    logActivity(home, project, {
      kind: "intent.commented",
      ref: { intent: r.folder, title: r.view.title, via: by.via },
    });
  return r.view;
}

/* "origin", a link, or a file that exists in the project: a source nobody can open proves nothing. An absolute path is
   kept from the project's implementation folder (or as "<repo>/…"), since the file syncs to machines with other folders. */
function sourceOf(home: string, project: string, v: unknown, at: string): string {
  const s = oneLine(v, `${at}: the source`, SOURCE_MAX);
  if (s === "origin") return s;
  if (/^https?:\/\//i.test(s)) {
    if (!URL.canParse(s)) throw new ProjectError("invalid", `${at}: "${s}" is not a valid link`);
    return s;
  }
  const [, path, line] = /^(.*?)(:\d+(?:-\d+)?)?$/.exec(s)!;
  const set = readSettings(home, project);
  const notes = join(home, "projects", project, "notes");
  const roots = [
    ...(set.folder?.exists ? [{ dir: expand(set.folder.path), as: "" }] : []),
    ...set.repos.flatMap((r) => (r.found && r.path ? [{ dir: expand(r.path), as: `${r.name}/` }] : [])),
    { dir: notes, as: "notes/" },
  ];
  for (const { dir, as } of roots) {
    const given = as && path!.startsWith(as) ? path!.slice(as.length) : path!;
    /* the folder itself is no source */
    const inside = relative(dir, isAbsolute(given) ? given : join(dir, given));
    if (!inside || isAbsolute(inside) || inside.split(sep)[0] === ".." || !existsSync(join(dir, inside))) continue;
    return `${as}${inside.split(sep).join("/")}${line ?? ""}`;
  }
  throw new ProjectError(
    "invalid",
    `${at}: "${s}" is not a file of the project; a source is a file (from the project's implementation folder, with ":line"), a note ("notes/…"), a link, or "origin" for what the intent started from`,
  );
}

/* What the agent found by itself, so the dev is not asked about it (C26). Also while a round waits: finding out does not
   depend on the answers. One already recorded is not repeated. */
export function recordFacts(home: string, project: string, ref: unknown, facts: unknown, by: Actor): IntentView {
  if (!Array.isArray(facts) || !facts.length || facts.length > FACTS_MAX)
    throw new ProjectError("invalid", `record from 1 to ${FACTS_MAX} facts at a time`);
  const clean = facts.map((f, n) => {
    const at = `fact ${n + 1}`;
    if (!isObject(f)) throw new ProjectError("invalid", `${at} is not an object`);
    return { text: oneLine(f.text, `${at}: the text`, TEXT_MAX), source: sourceOf(home, project, f.source, at) };
  });
  let added = 0;
  const r = change(home, project, ref, by, (it, folder) => {
    const stage = asking(it);
    if (!stage && !writing(it))
      throw new ProjectError("invalid", "this intent is not at a stage that records facts; call next_step");
    const all = read(home, project, folder);
    let last = numbered(all.facts.map((f) => f.id));
    for (const f of clean) {
      if (all.facts.some((x) => x.text === f.text && x.source === f.source)) continue;
      all.facts.push({ id: `F${++last}`, ...f, at: isoNow(), via: by.via, ...(stage === "spec" ? { stage } : {}) });
      added++;
    }
    if (!added) return false;
    write(home, project, folder, all);
    return undefined;
  });
  if (added)
    logActivity(home, project, {
      kind: "intent.facts",
      ref: { intent: r.folder, title: r.view.title, via: by.via },
      to: String(added),
    });
  return r.view;
}

/* C27: only with every question settled: answered, left out or not decided yet */
export function closeInterview(home: string, project: string, ref: unknown, by: Actor): IntentView {
  const r = change(home, project, ref, by, (it, folder) => {
    if (asking(it) !== "interview")
      throw new ProjectError("invalid", "this intent is not at the interview; call next_step");
    const open = openIn(read(home, project, folder).rounds, "interview").map((q) => q.id);
    if (open.length)
      throw new ProjectError(
        "invalid",
        `the interview cannot close with open questions (${open.join(", ")}): the user answers each one, leaves it out or says it is not decided yet; call next_step`,
      );
    it.stages.interview = { state: "done", at: isoNow() };
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.interviewed",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
  });
  return r.view;
}
