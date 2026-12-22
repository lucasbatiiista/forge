/* Questions to the dev, in rounds, answered on the page or in the chat (S16):
     projects/<id>/work/<intent>/interview.yaml
   A round waits until every question of it is settled. */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity } from "../projects/activity.ts";
import { isoNow, ProjectError } from "../projects/projects.ts";
import { type Actor, active, change, folderOf, type IntentView, isObject, oneLine, workDir } from "./intents.ts";
import type { Question, Round, StageId } from "./types.ts";

const QUESTIONS_MAX = 12;
const TEXT_MAX = 600;
const ANSWER_MAX = 4_000;
/* the stages that ask */
const ASKING: readonly StageId[] = ["split"];

const fileOf = (home: string, project: string, folder: string) =>
  join(workDir(home, project), folder, "interview.yaml");

function read(home: string, project: string, folder: string): Round[] {
  const file = fileOf(home, project, folder);
  if (!existsSync(file)) return [];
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
  return rounds as Round[];
}

function write(home: string, project: string, folder: string, rounds: Round[]) {
  const file = fileOf(home, project, folder);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${Bun.YAML.stringify({ schema: 1, rounds }, null, 2)}\n`);
  renameSync(tmp, file);
}

export const readRounds = (home: string, project: string, ref: unknown): Round[] =>
  read(home, project, folderOf(home, project, ref));

const isOpen = (r: Round | undefined) => !!r?.questions.some((q) => q.state === "open");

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
    active(it);
    const stage = ASKING.find((s) => it.stages[s] && it.stages[s].state !== "done");
    if (!stage) throw new ProjectError("invalid", "this intent is not at a stage that asks questions; call next_step");
    const rounds = read(home, project, folder);
    if (it.stages[stage]!.state === "waiting")
      throw new ProjectError("invalid", "the intent already waits for the user; call next_step to see for what");
    /* still open while the stage is not waiting: a write cut in the middle. This round takes its place. */
    if (isOpen(rounds.at(-1))) rounds.pop();
    const first = rounds.reduce((n, x) => n + x.questions.length, 0) + 1;
    rounds.push({
      at: isoNow(),
      via: by.via,
      stage,
      questions: clean.map((q, n) => ({ id: `Q${first + n}`, ...q })),
    });
    write(home, project, folder, rounds);
    it.stages[stage] = { state: "waiting", at: isoNow(), waiting_for: "answers" };
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.asked",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: String(clean.length),
  });
  return r.view;
}

export type AnswersInput = { answers?: unknown; all_recommended?: unknown };

/* The dev's answers: a text, the recommended one, or "not now". Some can come now and the rest later; one already given
   can change, and the earlier one is kept. */
export function answerQuestions(
  home: string,
  project: string,
  ref: unknown,
  input: AnswersInput,
  by: Actor,
): IntentView {
  const given = input.answers === undefined || input.answers === null ? [] : input.answers;
  if (!Array.isArray(given) || !given.every(isObject)) throw new ProjectError("invalid", "answers is a list");
  if (!given.length && input.all_recommended !== true)
    throw new ProjectError("invalid", "there is no answer to record");
  let n = 0;
  const r = change(home, project, ref, by, (it, folder) => {
    active(it);
    const rounds = read(home, project, folder);
    const all = rounds.flatMap((x) => x.questions);
    const stage = rounds.at(-1)?.stage;
    if (!stage || !it.stages[stage]) throw new ProjectError("invalid", "this intent has no questions");
    if (it.stages[stage].state === "done")
      throw new ProjectError("invalid", "this stage is already closed; its answers do not change");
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
      if (!q) throw new ProjectError("not-found", `no question "${String(a.id)}"`);
      if (a.out_of_scope === true) settle(q, "out-of-scope");
      else if (a.recommended === true) settle(q, "answered", q.recommended);
      else {
        if (typeof a.answer !== "string" || !a.answer.trim())
          throw new ProjectError("invalid", `${q.id}: give an answer, recommended or out_of_scope`);
        if (a.answer.length > ANSWER_MAX)
          throw new ProjectError("invalid", `${q.id}: an answer takes up to ${ANSWER_MAX} characters`);
        settle(q, "answered", a.answer.trim());
      }
    }
    if (input.all_recommended === true)
      for (const q of all) if (q.state === "open") settle(q, "answered", q.recommended);
    if (!n) return false;
    write(home, project, folder, rounds);
    /* answered in the chat, the agent goes on by itself; on the page, it has to be called */
    if (it.stages[stage].waiting_for === "answers" && !isOpen(rounds.at(-1)))
      it.stages[stage] = { state: by.via === "ui" || by.via === "cli" ? "pending" : "running", at: isoNow() };
    return undefined;
  });
  if (n)
    logActivity(home, project, {
      kind: "intent.answered",
      ref: { intent: r.folder, title: r.view.title, via: by.via },
      to: String(n),
    });
  return r.view;
}
