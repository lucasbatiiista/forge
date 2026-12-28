/* The interview: facts, the user's decisions in rounds, and closing (C22, C25-C28, C49). */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childrenOf, createIntent, getIntent, intentHistory } from "../src/flow/intents.ts";
import { nextStep } from "../src/flow/next.ts";
import { answerQuestions, askQuestions, closeInterview, readInterview, recordFacts } from "../src/flow/rounds.ts";
import { decideOn, proposeSplit } from "../src/flow/split.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { startUi } from "../src/ui-server/server.ts";

const root = mkdtempSync(join(tmpdir(), "forge-interview-"));
const home = join(root, "home");
const folder = join(root, "work");
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const P = "finannze";
const agent = { via: "claude-code" };
const other = { via: "codex" };
const ui = { via: "ui" };
const create = (more: object = { profile: "feature", type: "feat" }) =>
  createIntent(home, P, { idea: "See the month", ...more }, ui).intent.ref;
const ask = (ref: string, ...texts: string[]) =>
  askQuestions(
    home,
    P,
    ref,
    texts.map((text) => ({ text, recommended: `R ${text}` })),
    agent,
  );
const answer = (ref: string, answers: object[], by = ui) => answerQuestions(home, P, ref, { answers }, by);
const fact = (ref: string, text: string, source: string, by = agent) =>
  recordFacts(home, P, ref, [{ text, source }], by);
const file = (ref: string) => join(home, "projects", P, "work", ref, "interview.yaml");

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  mkdirSync(join(folder, "src"), { recursive: true });
  writeFileSync(join(folder, "src", "statement.ts"), "export {};\n");
  writeSettings(home, P, { folder });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the interview", () => {
  test("facts first, then rounds, until it closes", () => {
    const ref = create();
    const step = nextStep(home, P, ref, agent);
    expect(step).toMatchObject({
      action: "work",
      intent: { stage: { id: "interview", state: "running" } },
      deliver: { tool: "ask_questions" },
      or: { tool: "close_interview" },
      also: { tool: "record_fact" },
      read: { answers: [], facts: [], origin: { text: "See the month" } },
    });
    fact(ref, "Statements are read here", "src/statement.ts:1");
    expect(readInterview(home, P, ref)).toMatchObject({ rounds: [], facts: [{ id: "F1", via: "claude-code" }] });
    expect(ask(ref, "Who?", "Months?", "Print?", "Colors?")).toMatchObject({
      needsYou: true,
      stage: { state: "waiting", waitingFor: "answers" },
    });
    /* finding out goes on while the user answers, and moves nothing */
    expect(fact(ref, "It is monthly", "origin").stage.state).toBe("waiting");
    expect(() => closeInterview(home, P, ref, agent)).toThrow("open questions (Q1, Q2, Q3, Q4)");
    answer(ref, [
      { id: "Q1", answer: "Me" },
      { id: "Q3", out_of_scope: true },
      { id: "Q4", unspecified: true },
    ]);
    const waiting = nextStep(home, P, ref, other);
    expect(waiting.action).toBe("ask_the_user");
    expect(waiting.read!.questions).toMatchObject([{ id: "Q2" }]);
    expect(() => closeInterview(home, P, ref, agent)).toThrow("(Q2)");
    /* through the page, the agent is called to go on; and it is another one, with all of it */
    expect(answer(ref, [{ id: "Q2", recommended: true }]).stage.state).toBe("pending");
    const on = nextStep(home, P, ref, other);
    expect(on).toMatchObject({
      action: "work",
      read: {
        answers: [
          { question: "Who?", answer: "Me" },
          { question: "Months?", answer: "R Months?" },
          { question: "Print?", answer: "out of scope" },
          { question: "Colors?", answer: "not decided yet" },
        ],
        facts: [{ text: "Statements are read here", source: "src/statement.ts:1" }, { source: "origin" }],
      },
    });
    /* changed while it is open; the earlier answer is kept */
    answer(ref, [{ id: "Q1", answer: "Me and Ana" }]);
    ask(ref, "More?");
    answer(ref, [{ id: "Q5", recommended: true }], other);
    const { rounds, facts } = readInterview(home, P, ref);
    expect(rounds.map((r) => r.questions.length)).toEqual([4, 1]);
    expect(rounds[0]!.questions[0]).toMatchObject({ answer: "Me and Ana", previous: [{ answer: "Me" }] });
    expect(facts).toHaveLength(2);
    const done = closeInterview(home, P, ref, other);
    expect(done.stages.find((s) => s.id === "interview")!.state).toBe("done");
    expect(done).toMatchObject({ needsYou: false, stage: { id: "prd", state: "pending", available: true } });
    expect(() => answer(ref, [{ id: "Q1", answer: "x" }])).toThrow("closed");
    expect(() => ask(ref, "Late?")).toThrow("not at a stage");
    expect(() => fact(ref, "Late", "origin")).toThrow("not at a stage");
    expect(() => closeInterview(home, P, ref, other)).toThrow("not at the interview");
    expect(nextStep(home, P, ref, other)).toMatchObject({ action: "work", deliver: { tool: "submit_prd" } });
    const kinds = intentHistory(home, P, ref).map((e) => e.kind);
    expect(kinds.filter((k) => k === "intent.facts")).toHaveLength(2);
    expect(kinds).toContain("intent.interviewed");
  });

  test("what the user adds beside the answers reaches the agent, here and in the requirements", () => {
    const ref = create();
    nextStep(home, P, ref, agent);
    const say = (input: object) => answerQuestions(home, P, ref, input, ui);
    expect(() => say({ comment: "Early" })).toThrow("no questions");
    ask(ref, "Who?", "Print?");
    expect(() => say({ comment: " " })).toThrow("no answer");
    expect(say({ comment: "Start small" }).stage.state).toBe("waiting");
    say({ all_recommended: true, comment: "And keep it in Portuguese" });
    const user_comments = ["Start small", "And keep it in Portuguese"];
    expect(readInterview(home, P, ref).rounds[0]!.comments).toMatchObject([{ via: "ui" }, { text: user_comments[1] }]);
    expect(nextStep(home, P, ref, agent).read).toMatchObject({ user_comments });
    ask(ref, "More?");
    say({ all_recommended: true });
    closeInterview(home, P, ref, agent);
    expect(nextStep(home, P, ref, agent).read).toMatchObject({ user_comments });
    expect(intentHistory(home, P, ref).map((e) => e.kind)).toContain("intent.commented");
  });
  test("not before the triage ends, nor for the other types", () => {
    for (const ref of [create({}), create({ profile: "exploration", type: "feat" })]) {
      expect(() => ask(ref, "Who?")).toThrow("not at a stage");
      expect(() => fact(ref, "x", "origin")).toThrow("not at a stage");
      expect(() => closeInterview(home, P, ref, agent)).toThrow("not at the interview");
      expect(existsSync(file(ref))).toBe(false);
    }
  });

  test("a source has to be something one can open", () => {
    const ref = create();
    for (const bad of ["", "I think so", "src/nope.ts:3", "../home/config.toml", "/etc/passwd", "javascript:x", "."])
      expect(() => fact(ref, "x", bad)).toThrow();
    expect(existsSync(file(ref))).toBe(false);
    /* an absolute path is of this machine only */
    fact(ref, "a", `${join(folder, "src", "statement.ts")}:4-9`);
    fact(ref, "b", "https://example.com/a?b=1:2");
    fact(ref, "b", "https://example.com/a?b=1:2");
    expect(readInterview(home, P, ref).facts.map((f) => [f.id, f.source])).toEqual([
      ["F1", "src/statement.ts:4-9"],
      ["F2", "https://example.com/a?b=1:2"],
    ]);
    expect(readFileSync(file(ref), "utf8")).not.toContain(root);
    expect(() => recordFacts(home, P, ref, [{ text: "good", source: "origin" }, { text: "no source" }], agent)).toThrow(
      "fact 2: the source is required",
    );
    expect(readInterview(home, P, ref).facts).toHaveLength(2);
  });

  test("a note of the project is a source too", () => {
    const ref = create();
    const notes = join(home, "projects", P, "notes");
    mkdirSync(join(notes, "Plans"), { recursive: true });
    writeFileSync(join(notes, "Plans", "x.md"), "x");
    fact(ref, "a", "Plans/x.md");
    fact(ref, "b", "notes/Plans/x.md");
    expect(readInterview(home, P, ref).facts.map((f) => f.source)).toEqual(["notes/Plans/x.md", "notes/Plans/x.md"]);
  });

  test("a split given up in the middle of its questions loses no answer and blocks nothing", () => {
    const ref = create({});
    decideOn(home, P, ref, { what: "triage", verdict: "split" }, ui);
    nextStep(home, P, ref, agent);
    ask(ref, "First?", "Never answered?");
    answer(ref, [{ id: "Q1", answer: "Cards" }]);
    decideOn(home, P, ref, { what: "split", verdict: "one" }, ui);
    decideOn(home, P, ref, { what: "triage", profile: "feature", type: "feat" }, ui);
    expect(nextStep(home, P, ref, agent)).toMatchObject({
      action: "work",
      read: { answers: [{ question: "First?", answer: "Cards" }] },
    });
    ask(ref, "Who?");
    expect(nextStep(home, P, ref, agent).read!.questions).toMatchObject([{ id: "Q3", text: "Who?" }]);
    expect(() => answer(ref, [{ id: "Q2", answer: "x" }])).toThrow('no question "Q2" at this stage');
    answerQuestions(home, P, ref, { all_recommended: true }, agent);
    expect(readInterview(home, P, ref).rounds[0]!.questions).toMatchObject([
      { id: "Q1", state: "answered" },
      { id: "Q2", state: "open" },
    ]);
    expect(closeInterview(home, P, ref, agent).stage.id).toBe("prd");
  });

  test("a delivery of a split one starts from the parent's answers", () => {
    const ref = create({});
    decideOn(home, P, ref, { what: "triage", verdict: "split" }, ui);
    fact(ref, "There is a bank file", "origin");
    ask(ref, "Who?", "When?");
    answer(ref, [
      { id: "Q1", answer: "Me" },
      { id: "Q2", unspecified: true },
    ]);
    const items = ["a", "b"].map((key) => ({
      key,
      title: `Title ${key}`,
      description: "d",
      profile: "feature",
      type: "feat",
      reason: "r",
      depends_on: [],
    }));
    proposeSplit(home, P, ref, { overview: "The whole", items }, agent);
    decideOn(home, P, ref, { what: "split", version: 1, items }, ui);
    const child = childrenOf(home, P, ref)[0]!.ref;
    decideOn(home, P, child, { what: "triage", profile: "feature", type: "feat" }, ui);
    const step = nextStep(home, P, child, agent);
    expect(step.instructions).toContain("one delivery of a larger one");
    expect(step.read!.parent).toMatchObject({
      overview: "The whole",
      answers: [
        { question: "Who?", answer: "Me" },
        { question: "When?", answer: "not decided yet" },
      ],
      facts: [{ text: "There is a bank file", source: "origin" }],
    });
  });

  test("a file touched by hand is reported, not guessed", () => {
    const ref = create();
    writeFileSync(file(ref), "schema: 1\nrounds: []\nfacts: [{ id: F1 }]\n");
    expect(() => nextStep(home, P, ref, agent)).toThrow("no valid facts");
  });
});

test("the CLI does the whole interview", () => {
  const ref = create();
  const cli = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, CLI, "interview", ...args, "--project", P, "--json"], {
      env: { ...process.env, FORGE_HOME: home },
    });
    return { exit: r.exitCode, out: JSON.parse(r.stdout.toString()) };
  };
  const put = (name: string, data: unknown) => {
    writeFileSync(join(root, name), JSON.stringify(data));
    return join(root, name);
  };
  const facts = [{ text: "x", source: "src/statement.ts" }];
  expect(cli("fact", ref, "--file", put("f.json", { facts })).out.data.facts).toMatchObject(facts);
  cli("ask", ref, "--file", put("q.json", { questions: [{ text: "Who?", recommended: "Me" }] }));
  expect(cli("close", ref)).toMatchObject({ exit: 1, out: { ok: false } });
  cli("answer", ref, "--file", put("a.json", { answers: [{ id: "Q1", unspecified: true }] }));
  expect(cli("close", ref).out.data).toMatchObject({
    intent: { stage: { id: "prd" } },
    interview: [{ questions: [{ state: "unspecified" }] }],
  });
  expect(cli("finish", ref).exit).toBe(2);
});

test("the API shows the facts and takes the three kinds of answer", async () => {
  const ref = create();
  fact(ref, "x", "origin");
  ask(ref, "A?", "B?", "C?");
  const server = startUi(home, 0);
  try {
    const url = `http://127.0.0.1:${server.port}/api/projects/${P}/intents/${ref}`;
    const r = await fetch(`${url}/answers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        answers: [
          { id: "Q1", answer: "a" },
          { id: "Q2", out_of_scope: true },
          { id: "Q3", unspecified: true },
        ],
      }),
    });
    expect(r.status).toBe(200);
    expect((await (await fetch(url)).json()).data).toMatchObject({
      facts: [{ id: "F1", source: "origin" }],
      rounds: [{ questions: [{ state: "answered" }, { state: "out-of-scope" }, { state: "unspecified" }] }],
    });
    expect(getIntent(home, P, ref).stage).toMatchObject({ id: "interview", state: "pending" });
  } finally {
    server.stop(true);
  }
});
