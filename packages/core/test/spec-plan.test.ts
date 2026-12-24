/* The Spec and the work plan: how much the dev takes part, the technical rounds, both approvals, and what a change
   before them undoes (docs/intents/0003-spec-work-plan). */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIntent, getIntent, intentHistory, startStage } from "../src/flow/intents.ts";
import { nextStep } from "../src/flow/next.ts";
import { proposePlan } from "../src/flow/plan.ts";
import { checkPlan, mergeUnits, splitUnit, uncovered } from "../src/flow/plan-list.ts";
import { decideDoc, readDoc, submitDoc } from "../src/flow/prd.ts";
import { checkSpec, criteriaOf } from "../src/flow/prd-text.ts";
import { answerQuestions, askQuestions, closeInterview, readInterview, recordFacts } from "../src/flow/rounds.ts";
import { decideOn, setRelations } from "../src/flow/split.ts";
import { type Level, standing } from "../src/flow/types.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { startUi } from "../src/ui-server/server.ts";
import { PRD, SPEC, UNITS } from "./prd-sample.ts";

const root = mkdtempSync(join(tmpdir(), "forge-spec-"));
const home = join(root, "home");
const folder = join(root, "work");
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const P = "finannze";
const agent = { via: "claude-code" };
const ui = { via: "ui" };
const PRD2 = PRD.replace("It shows.", "It shows the total.");
const get = (ref: string) => getIntent(home, P, ref);
const stageAt = (ref: string, id: string) => get(ref).stages.find((s) => s.id === id)!;
const next = (ref: string) => nextStep(home, P, ref, agent);
const decide = (ref: string, input: object, by = ui) => decideOn(home, P, ref, input, by);
const level = (ref: string, l: Level) => decide(ref, { what: "level", level: l });
const spec = (ref: string, text = SPEC, base = 0, requirements = 1, by = agent) =>
  submitDoc(home, P, ref, "spec", { text, base, requirements }, by);
const plan = (ref: string, units: unknown = UNITS, base = 0, of = 1) =>
  proposePlan(home, P, ref, { units, base, spec: of }, agent);
const ask = (ref: string, text = "Which chart?") =>
  askQuestions(home, P, ref, [{ text, recommended: "Bars", options: ["Lines"], why: "Easy to read" }], agent);

/* the requirements approved, as every intent of before this stage existed */
function ready(more: object = {}): string {
  const input = { idea: "See the month", profile: "feature", type: "feat", ...more };
  const ref = createIntent(home, P, input, ui).intent.ref;
  startStage(home, P, ref, agent);
  closeInterview(home, P, ref, agent);
  startStage(home, P, ref, agent);
  submitDoc(home, P, ref, "prd", { text: PRD, base: 0 }, agent);
  decideDoc(home, P, ref, "prd", { version: 1 }, ui);
  return ref;
}
function writing(l: Level = "all"): string {
  const ref = ready();
  level(ref, l);
  startStage(home, P, ref, agent);
  return ref;
}
/* both approved */
function planned(): string {
  const ref = writing();
  spec(ref);
  decide(ref, { what: "spec", version: 1 });
  startStage(home, P, ref, agent);
  plan(ref);
  decide(ref, { what: "plan", version: 1 });
  return ref;
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  mkdirSync(folder, { recursive: true });
  /* the review has tests of its own */
  writeSettings(home, P, { folder, review: { spec: false } });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("taking part in the technical decisions", () => {
  test("it is the first question of the Spec, for an intent of before too, and no agent starts without it", () => {
    const ref = ready();
    const file = join(home, "projects", P, "work", ref, "intent.yaml");
    expect(readFileSync(file, "utf8")).not.toContain("spec:");
    expect(get(ref)).toMatchObject({ needsYou: true, stage: { id: "spec", state: "waiting", waitingFor: "level" } });
    expect(get(ref).stages.map((s) => s.id)).toEqual([
      "triage",
      "interview",
      "prd",
      "spec",
      "plan",
      "construction",
      "closing",
    ]);
    expect(next(ref)).toMatchObject({ action: "ask_the_user", deliver: { fields: { what: "level" } } });
    expect(readFileSync(file, "utf8")).not.toContain("spec:");
    expect(() => spec(ref)).toThrow("not at its Spec");
    expect(() => ask(ref)).toThrow("not at a stage that asks");
    expect(() => decide(ref, { what: "level", level: "some" })).toThrow("all, impact, auto");
    expect(level(ref, "all")).toMatchObject({ participation: "all", needsYou: false, stage: { state: "pending" } });
    expect(next(ref)).toMatchObject({
      action: "work",
      deliver: { tool: "submit_spec" },
      or: { tool: "ask_questions" },
    });
  });

  test("with less asked midway, the open questions go back to the agent and the answers stay", () => {
    const ref = writing();
    ask(ref);
    answerQuestions(home, P, ref, { all_recommended: true }, agent);
    ask(ref, "Which library?");
    expect(get(ref).stage).toMatchObject({ id: "spec", waitingFor: "answers" });
    expect(level(ref, "auto").stage).toMatchObject({ id: "spec", state: "pending" });
    const { rounds } = readInterview(home, P, ref);
    expect(rounds.flatMap((r) => r.questions)).toHaveLength(1);
    const step = next(ref);
    expect(step.or).toBeUndefined();
    expect(step.read).toMatchObject({ answers: [{ answer: "Bars" }] });
    expect(() => ask(ref)).toThrow("left every technical choice to you");
    /* more asked takes nothing back */
    expect(level(ref, "impact").stage.state).toBe("running");
  });

  test("technical answers and facts stay in the Spec, out of the requirements", () => {
    const ref = writing();
    ask(ref);
    recordFacts(home, P, ref, [{ text: "Pages are static", source: "origin" }], agent);
    answerQuestions(home, P, ref, { all_recommended: true }, agent);
    expect(get(ref).stage).toMatchObject({ id: "spec", state: "running" });
    decide(ref, { what: "prd", verdict: "changes", version: 1, comment: "The total" });
    expect(get(ref).stage.id).toBe("prd");
    expect(next(ref).read).toMatchObject({ answers: [], facts: [] });
  });

  test("an answer changed after the Spec was written takes it back to the agent", () => {
    const ref = writing();
    ask(ref);
    answerQuestions(home, P, ref, { all_recommended: true }, agent);
    spec(ref);
    answerQuestions(home, P, ref, { answers: [{ id: "Q1", answer: "Lines" }] }, ui);
    expect(get(ref).stage).toMatchObject({ id: "spec", state: "pending" });
    expect(() => decide(ref, { what: "spec", version: 1 })).toThrow("no Spec waiting");
    expect(next(ref).read).toMatchObject({ answers: [{ answer: "Lines" }], current: { version: 1 } });
    /* right as it is */
    expect(spec(ref, SPEC, 1).spec!.version).toBe(2);
    decide(ref, { what: "spec", version: 2 });
    expect(() => answerQuestions(home, P, ref, { answers: [{ id: "Q1", answer: "Bars" }] }, ui)).toThrow("closed");
  });
});

describe("the Spec", () => {
  test("every criterion says where it is tested, and everything wrong comes at once", () => {
    const ids = criteriaOf(PRD).map((c) => c.id);
    expect(criteriaOf(PRD)).toEqual([
      { id: "C1", text: "It shows." },
      { id: "C2", text: "A month with none says so." },
    ]);
    const say = (text: string) => checkSpec(text, ids).map((p) => `${p.what} ${p.at}`);
    expect(say(SPEC)).toEqual([]);
    const both = SPEC.replace(/- \*\*C1[\s\S]*empty month\./, "- **C1, C2** · On the page.");
    expect(say(both)).toEqual([]);
    expect(say(SPEC.replace("- **C2**", "- **C9**").replace("Nothing new.", ""))).toEqual([
      "empty 5",
      "unknown C9",
      "uncovered C2",
    ]);
    const ref = writing();
    expect(() => spec(ref, SPEC.replace("- **C2** · On", "On").replace("The page.\n", "\n"))).toThrow(
      /2 problems[\s\S]*section 3 is empty[\s\S]*C2 is not in section 6/,
    );
    expect(get(ref).spec).toBeNull();
  });

  test("versions, changes, the exact version read, and the user's own edit", () => {
    const ref = writing();
    expect(() => submitDoc(home, P, ref, "spec", { text: SPEC, base: 0 }, agent)).toThrow("say which version");
    expect(spec(ref)).toMatchObject({ needsYou: true, stage: { waitingFor: "spec" }, spec: { version: 1 } });
    expect(next(ref)).toMatchObject({ action: "ask_the_user", read: { version: 1 } });
    decide(ref, { what: "spec", verdict: "changes", version: 1, comment: "No page" });
    expect(next(ref).read).toMatchObject({ asked_for: { comment: "No page" }, current: { version: 1 } });
    expect(() => spec(ref, SPEC, 1)).toThrow("same text");
    const text = SPEC.replace("One more page.", "On the home.");
    spec(ref, text, 1);
    expect(() => decide(ref, { what: "spec", version: 1 })).toThrow("version 2");
    expect(readDoc(home, P, ref, "spec", { compare: 1 }).changes!.filter((c) => c.kind !== "same")).toHaveLength(2);
    expect(spec(ref, SPEC, 2, 1, ui).spec!.version).toBe(3);
    const done = decide(ref, { what: "spec", version: 3 });
    expect(done).toMatchObject({ stage: { id: "plan", state: "pending" }, spec: { approved: { version: 3 } } });
    expect(intentHistory(home, P, ref)[0]).toMatchObject({ kind: "intent.approved", ref: { doc: "spec" } });
  });

  test("changed by hand: the approval drops, and so does the plan's", () => {
    const ref = planned();
    const file = join(home, "projects", P, "work", ref, "spec.md");
    writeFileSync(file, SPEC.replace("- **C2**", "- **C7**"));
    expect(get(ref)).toMatchObject({ stage: { id: "spec", waitingFor: "spec" }, spec: { version: 2, outside: true } });
    expect(stageAt(ref, "plan").state).toBe("pending");
    expect(readDoc(home, P, ref, "spec").problems.map((p) => p.what)).toEqual(["unknown", "uncovered"]);
    expect(() => decide(ref, { what: "spec", version: 2 })).toThrow("C7 is not a criterion");
    writeFileSync(file, SPEC);
    expect(get(ref)).toMatchObject({ stage: { id: "construction" }, planApproved: { version: 1 } });
  });
});

describe("the work plan", () => {
  test("starts with the Spec approved, covers every criterion and has no circle", () => {
    const ref = writing();
    spec(ref);
    expect(() => plan(ref)).toThrow("not at its work plan");
    decide(ref, { what: "spec", version: 1 });
    const step = next(ref);
    expect(step).toMatchObject({ action: "work", deliver: { tool: "propose_plan" }, read: { spec: { version: 1 } } });
    const bad = [
      { ...UNITS[0]!, depends_on: ["month"], repos: ["nowhere"] },
      { ...UNITS[1]!, criteria: ["C1", "C8"] },
    ];
    expect(() => plan(ref, bad)).toThrow(/4 problems[\s\S]*nowhere[\s\S]*C8[\s\S]*C2 \(A month[\s\S]*circle/);
    expect(() => plan(ref, UNITS, 0, 2)).toThrow("Spec is at version 1");
    expect(plan(ref)).toMatchObject({ stage: { id: "plan", waitingFor: "plan" }, plan: { version: 1, spec: 1 } });
    expect(() => plan(ref)).toThrow("work plan is at version 1");
    expect(next(ref)).toMatchObject({ action: "ask_the_user", read: { version: 1 } });
  });

  test("what the user changed in the list is approved, or goes to the agent with the request", () => {
    const ref = writing();
    spec(ref);
    decide(ref, { what: "spec", version: 1 });
    startStage(home, P, ref, agent);
    plan(ref);
    const mine = mergeUnits(UNITS, "base", "month")!;
    const asked = decide(ref, {
      what: "plan",
      verdict: "changes",
      version: 1,
      comment: "Split it",
      units: [...mine, { key: "new", title: "", description: "" }],
    });
    expect(asked).toMatchObject({ plan: { version: 2, via: "ui" }, stage: { state: "changes" } });
    expect(next(ref).read).toMatchObject({ asked_for: { version: 2, comment: "Split it" }, current: { version: 2 } });
    plan(ref, UNITS, 2);
    expect(() => decide(ref, { what: "plan", version: 3, units: [UNITS[0]] })).toThrow("no work unit covers C1");
    expect(() => decide(ref, { what: "plan", version: 2 })).toThrow("version 3");
    const done = decide(ref, { what: "plan", version: 3, units: mine });
    expect(done).toMatchObject({
      plan: { version: 4, units: mine.map((u) => ({ ...u, repos: [P] })), repos: [{ name: P, folder: "." }] },
      planApproved: { version: 4, via: "ui" },
      stage: { id: "construction", available: true },
      needsYou: false,
    });
    expect(standing(done)).toBe("ready"); // only the user starts the construction
    expect(next(ref)).toMatchObject({ action: "stop" });
    expect(next(ref).instructions).toContain("which Forge runs by itself");
  });

  test("merging and splitting keep criteria and order", () => {
    const three = [...UNITS, { ...UNITS[1]!, key: "print", criteria: ["C3"], depends_on: ["month"] }];
    expect(mergeUnits(three, "print", "month")![1]).toMatchObject({
      criteria: ["C1", "C2", "C3"],
      depends_on: ["base"],
    });
    expect(mergeUnits(three, "print", "base")).toBeNull();
    const split = splitUnit(three, "month")!;
    expect(split.units.map((u) => u.key)).toEqual(["base", "month", "month-2", "print"]);
    expect(split.units[3]!.depends_on).toEqual(["month", "month-2"]);
    expect(uncovered(split.units.slice(0, 1), [{ id: "C1", text: "" }])).toHaveLength(1);
    expect(
      checkPlan(
        UNITS,
        [
          { id: "C1", text: "" },
          { id: "C2", text: "" },
        ],
        ["api"],
      ),
    ).toHaveLength(2);
  });
});

describe("going back", () => {
  test("new requirements drop both approvals, and each revision starts from what changed", () => {
    const ref = planned();
    submitDoc(home, P, ref, "prd", { text: PRD2, base: 1 }, agent);
    expect(get(ref)).toMatchObject({ stage: { id: "prd" }, spec: { approved: null }, planApproved: null });
    expect([stageAt(ref, "spec").state, stageAt(ref, "plan").state]).toEqual(["pending", "pending"]);
    decide(ref, { what: "prd", version: 2 });
    /* the level was already chosen */
    const step = next(ref);
    expect(step).toMatchObject({
      action: "work",
      read: { requirements: { version: 2 }, requirements_changes: { from_version: 1 }, current: { version: 1 } },
    });
    expect(JSON.stringify(step.read)).toContain("+   - **C1** · It shows the total.");
    expect(() => spec(ref, SPEC, 1, 1)).toThrow("requirements are at version 2, not 1");
    spec(ref, SPEC, 1, 2);
    decide(ref, { what: "spec", version: 2 });
    expect(next(ref).read).toMatchObject({ spec: { version: 2 }, current: { version: 1 } });
    plan(ref, UNITS, 1, 2);
    expect(decide(ref, { what: "plan", version: 2 }).stage.id).toBe("construction");
  });

  test("a new Spec drops only the plan", () => {
    const ref = planned();
    decide(ref, { what: "spec", verdict: "changes", version: 1, comment: "On the home" });
    expect(get(ref)).toMatchObject({ stage: { id: "spec", state: "changes" }, requirements: { approved: {} } });
    expect(get(ref).planApproved).toBeNull();
  });

  test("changes asked for in the approved plan drop its approval", () => {
    const ref = planned();
    const back = decide(ref, { what: "plan", verdict: "changes", version: 1, comment: "One unit" });
    expect(back).toMatchObject({ stage: { id: "plan", state: "changes" }, planApproved: null });
    expect(plan(ref, UNITS, 1, 1).stage.waitingFor).toBe("plan");
  });
});

describe("waiting for other intents", () => {
  test("it stops before the first question of the Spec until released", () => {
    const first = createIntent(home, P, { idea: "The base" }, ui).intent.ref;
    const ref = ready({ depends_on: [first] });
    expect(get(ref)).toMatchObject({ held: true, needsYou: false, stage: { id: "spec", state: "pending" } });
    expect(standing(get(ref))).toBe("later");
    expect(next(ref)).toMatchObject({ action: "stop" });
    expect(next(ref).instructions).toContain("waits for 0001");
    expect(() => level(ref, "all")).toThrow("waits for the ones it depends on");
    setRelations(home, P, ref, { release: true }, ui);
    expect(get(ref)).toMatchObject({ needsYou: true, stage: { waitingFor: "level" } });
    /* one that waits again after the choice does not start either */
    level(ref, "all");
    setRelations(home, P, ref, { release: false }, ui);
    expect(startStage(home, P, ref, agent).stage.state).toBe("pending");
  });
});

test("everything in the terminal and through the page's API", async () => {
  const ref = ready();
  const cli = (...args: string[]) => {
    const r = Bun.spawnSync(["bun", CLI, ...args, "--json"], { env: { ...process.env, FORGE_HOME: home } });
    return { code: r.exitCode, out: JSON.parse(r.stdout.toString()) };
  };
  const put = (name: string, data: unknown) => {
    const file = join(root, name);
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  expect(cli("approve", ref, "level", "--level", "auto").out.data.intent.participation).toBe("auto");
  cli("intent", "next", ref);
  const missing = cli("spec", "submit", ref, "--file", put("bad.md", "# x"), "--base", "0", "--requirements", "1");
  expect(missing).toMatchObject({ code: 1, out: { error: { code: "SPEC_SECTION" } } });
  cli("spec", "submit", ref, "--file", put("spec.md", SPEC), "--base", "0", "--requirements", "1");
  expect(cli("spec", "show", ref).out.data.text).toBe(SPEC);
  cli("changes", ref, "spec", "--version", "1", "--file", put("c.txt", "On the home"));
  expect(get(ref).spec!.request!.comment).toBe("On the home");

  const server = startUi(home, 0);
  try {
    const url = `http://127.0.0.1:${server.port}/api/projects/${P}/intents/${ref}`;
    const send = async (path: string, method = "GET", body?: object) =>
      (await (
        await fetch(`${url}${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: body && JSON.stringify(body),
        })
      ).json()) as any;
    const text = SPEC.replace("One more page.", "On the home.");
    expect((await send("/spec", "PUT", { text, base: 1, requirements: 1 })).data.spec.version).toBe(2);
    expect((await send("/spec?compare=1")).data.changes.some((c: any) => c.kind === "new")).toBe(true);
    await send("/decisions", "POST", { what: "spec", version: 2 });
    cli("intent", "next", ref);
    cli("plan", "submit", ref, "--file", put("p.json", { units: UNITS }), "--base", "0", "--spec", "2");
    expect(cli("plan", "show", ref).out.data).toMatchObject({ plan: { version: 1 }, criteria: [{ id: "C1" }, {}] });
    expect((await send("")).data.criteria).toHaveLength(2);
    const last = await send("/decisions", "POST", { what: "plan", version: 1, units: UNITS });
    expect(last.data).toMatchObject({ stage: { id: "construction" }, planApproved: { version: 1 } });
  } finally {
    server.stop(true);
  }
});
