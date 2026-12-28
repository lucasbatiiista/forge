/* The types with one document (Bugfix, Express, Refactor), from the triage into the main branch, with a fake `claude`. */

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildView, decideUnit, evaluateBuild, mergeBuild, startBuild } from "../src/flow/build.ts";
import { createIntent, getIntent, proposeProfile } from "../src/flow/intents.ts";
import { nextStep } from "../src/flow/next.ts";
import { readCriteria, readDoc, submitDoc } from "../src/flow/prd.ts";
import { checkShort, criteriaOf } from "../src/flow/prd-text.ts";
import { answerQuestions, askQuestions, closeInterview } from "../src/flow/rounds.ts";
import { decideOn } from "../src/flow/split.ts";
import { readUnit } from "../src/flow/units.ts";
import { TOOLS } from "../src/mcp/tools.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { fakeClaude } from "./fake-claude.ts";
import { PRD, SPEC } from "./prd-sample.ts";

const root = mkdtempSync(join(tmpdir(), "forge-short-"));
const home = join(root, "home");
const folder = join(root, "app");
const bin = join(root, "bin");
const P = "finannze";
const ui = { via: "ui" };
const agent = { via: "claude-code" };
const { PATH, HOME, XDG_CONFIG_HOME } = process.env;
const ME = { HOME: root, XDG_CONFIG_HOME: root };
const same = { prepare: "", test: "for t in *.test.sh; do sh ./$t || exit 1; done", checks: [] };
const git = (...args: string[]) =>
  Bun.spawnSync(["git", "-C", folder, ...args], { env: { ...process.env, ...ME } })
    .stdout.toString()
    .trim();
const plays = (p: Record<string, object[]>) => writeFileSync(join(root, "plan.json"), JSON.stringify(p));
const calls = () =>
  readFileSync(join(root, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { role: string; text: string });
const TEXT = (more = "") => `# The total

## 1. What happens
The total is **wrong** on the last day.
## 2. Cause
A comparison.
## 3. Criteria
- **C1** · The last day counts
- **C2** · The other days stay as they are
## 4. Correction
In total.txt.
## 5. Out
Nothing.
## 6. Not confirmed
Nothing.${more}
`;
const make = (profile: string, type: string) =>
  createIntent(home, P, { idea: "The total is wrong", profile, type }, ui).intent.ref;
const send = (ref: string, more: object = {}, by = agent) =>
  submitDoc(home, P, ref, "spec", { text: TEXT(), base: 0, ...more }, by);
const start = async (ref: string, more: object = {}) => {
  await (await startBuild(home, P, ref, { commands: same, ...more }, ui)).end;
  return getIntent(home, P, ref);
};
const decideUnitOf = async (ref: string, key: string) => {
  const { head } = readUnit(home, P, ref, key)!;
  const d = await decideUnit(home, P, ref, { unit: key, verdict: "approved", head }, ui);
  await d.end;
  return getIntent(home, P, ref);
};
const unit = (ref: string) => readUnit(home, P, ref, "change")!;
async function toMain(ref: string) {
  const { head } = (await buildView(home, P, ref)).closing;
  const criteria = ["C1", "C2"].map((id) => ({ id, ok: true, note: "" }));
  await (await evaluateBuild(home, P, ref, { criteria, head }, ui)).end;
  return mergeBuild(home, P, ref, { confirm: true }, ui);
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  for (const d of [bin, folder]) mkdirSync(d, { recursive: true });
  writeFileSync(join(root, ".gitconfig"), "[user]\n\tname = Test\n\temail = test@example.com\n");
  writeFileSync(join(bin, "claude"), fakeClaude(root));
  chmodSync(join(bin, "claude"), 0o755);
  Object.assign(process.env, ME, { PATH: `${bin}:${PATH}` });
  git("init", "-q", "-b", "main");
  writeFileSync(join(folder, "total.txt"), "30");
  writeFileSync(join(folder, "old.test.sh"), "test -s total.txt");
  git("add", ".");
  git("commit", "-qm", "init");
  writeSettings(home, P, { folder, repos: [{ name: "app", remote: "", key: "local/finannze/app", path: folder }] });
});
afterAll(() => {
  process.env.PATH = PATH;
  for (const [k, v] of Object.entries({ HOME, XDG_CONFIG_HOME }))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  rmSync(root, { recursive: true, force: true });
});

test("the text: six sections, with its criteria in the third", () => {
  expect(checkShort(TEXT())).toEqual([]);
  expect(criteriaOf(TEXT(), true).map((c) => c.id)).toEqual(["C1", "C2"]);
  expect(checkShort(TEXT().replaceAll("**C", "C")).map((p) => p.what)).toEqual(["no-criteria"]);
  expect(checkShort(TEXT("\n- **C3** · Late")).map((p) => p.what)).toEqual(["elsewhere"]);
  expect(checkShort(TEXT().replace("C2", "C1")).map((p) => p.what)).toEqual(["duplicate"]);
  expect(checkShort("# x").map((p) => p.what)).toEqual(Array(6).fill("missing"));
});

describe("bugfix", () => {
  test("the diagnosis asks for no approval; a test shows the problem, and it goes into the main branch", async () => {
    const ref = make("bugfix", "fix");
    expect(getIntent(home, P, ref).stages.map((s) => s.id)).toEqual(["triage", "spec", "construction", "closing"]);
    const step = nextStep(home, P, ref, agent);
    expect(step).toMatchObject({ action: "work", deliver: { tool: "submit_spec" }, or: { tool: "ask_questions" } });
    expect(step.instructions).toContain("write the diagnosis");
    askQuestions(home, P, ref, [{ text: "Since when?", recommended: "May" }], agent);
    expect(nextStep(home, P, ref, agent).action).toBe("ask_the_user");
    answerQuestions(home, P, ref, { all_recommended: true }, ui);
    expect(nextStep(home, P, ref, agent).read).toMatchObject({ answers: [{ answer: "May" }] });
    expect(() => send(ref, { text: "# x" })).toThrow("6 problems");
    const i = send(ref);
    expect(i.stage).toMatchObject({ id: "construction", state: "pending", available: true });
    expect(i.plan).toMatchObject({
      version: 1,
      spec: 1,
      units: [
        { key: "change", criteria: ["C1", "C2"], repos: ["app"], description: "The total is wrong on the last day." },
      ],
    });
    expect(readCriteria(home, P, ref)).toHaveLength(2);
    expect(nextStep(home, P, ref, agent).instructions).toContain("theirs to start");
    plays({
      tests: [{ files: { "last.test.sh": "grep -q 31 total.txt" } }],
      code: [{ files: { "total.txt": "31" } }],
    });
    const built = await start(ref);
    expect(built.stage).toMatchObject({ id: "closing", waitingFor: "evaluation" });
    expect(calls()[0]!.text).toContain("has to fail now because of it");
    expect(Object.keys(unit(ref).parts[0]!.locked)).toEqual(["last.test.sh"]);
    const done = await toMain(ref);
    expect(done.stage).toMatchObject({ id: "closing", state: "done" });
    expect(readFileSync(join(folder, "total.txt"), "utf8")).toBe("31");
    expect(git("log", "--format=%s")).toContain("fix: ");
  });

  test("a test that never fails shows nothing: it stops, and the diagnosis can be changed", async () => {
    const ref = make("bugfix", "fix");
    nextStep(home, P, ref, agent);
    send(ref);
    plays({ tests: [{ files: { "a.test.sh": "true" } }, { files: { "a.test.sh": "true #" } }] });
    const i = await start(ref);
    expect(i.stage).toMatchObject({ id: "construction", state: "blocked" });
    expect(unit(ref).block?.why).toBe("not-reproduced");
    decideOn(home, P, ref, { what: "spec", verdict: "changes", version: 1, comment: "It is the month" }, ui);
    expect(nextStep(home, P, ref, agent).read).toMatchObject({ asked_for: { comment: "It is the month" } });
    /* something was built from it: this time the user reads it first */
    const again = send(ref, { text: TEXT(" Or else."), base: 1 });
    expect(again.stage).toMatchObject({ id: "spec", waitingFor: "spec" });
    expect(again.plan!.version).toBe(2);
    expect(decideOn(home, P, ref, { what: "spec", version: 2 }, ui).stage.id).toBe("construction");
    plays({
      tests: [{}, {}, { files: { "a.test.sh": "grep -q 31 total.txt" } }],
      code: [{ files: { "total.txt": "31" } }],
    });
    expect((await start(ref)).stage.id).toBe("closing");
  });

  test("changed after it was built: what is new is built on top, and the user reads it", async () => {
    const ref = make("bugfix", "fix");
    nextStep(home, P, ref, agent);
    /* by the terminal, as an agent without the tools does */
    expect(send(ref, {}, { via: "cli" }).stage.id).toBe("construction");
    plays({
      tests: [
        { files: { "last.test.sh": "grep -q 31 total.txt" } },
        { files: { "more.test.sh": "test -s more.txt" } },
        { files: { "again.test.sh": "true" } },
        { files: { "again.test.sh": "true #" } },
      ],
      code: [{ files: { "total.txt": "31" } }, { files: { "more.txt": "x" } }, {}],
    });
    expect((await start(ref)).stage.id).toBe("closing");
    const newer = async (n: number, more: string) => {
      decideOn(home, P, ref, { what: "spec", verdict: "changes", version: n, comment: "And more" }, ui);
      nextStep(home, P, ref, agent);
      const text = TEXT().replace("- **C2**", `${more}- **C2**`);
      expect(send(ref, { text, base: n }).stage).toMatchObject({ id: "spec", waitingFor: "spec" });
      decideOn(home, P, ref, { what: "spec", version: n + 1 }, ui);
      return start(ref);
    };
    const i = await newer(1, "- **C3** · There is more\n");
    expect(i.stage).toMatchObject({ id: "construction", waitingFor: "unit" });
    expect(i.plan!.units.map((u) => u.key)).toEqual(["change-2"]);
    const u = readUnit(home, P, ref, "change-2")!;
    expect(u).toMatchObject({ partly: true, state: "waiting" });
    expect(calls().filter((c) => c.role === "tests")[1]!.text).toContain("already in the code");
    expect((await decideUnitOf(ref, "change-2")).stage.id).toBe("closing");
    /* nothing is missing: it does not say that the problem was not shown */
    const same = await newer(2, "- **C3** · There is more, said otherwise\n");
    expect(same.stage).toMatchObject({ id: "construction", state: "blocked" });
    expect(readUnit(home, P, ref, "change-3")!.block!.why).toBe("nothing");
  });

  test("a test of the repo that already fails is what may have to be corrected", async () => {
    writeFileSync(join(folder, "old.test.sh"), "grep -q 31 total.txt");
    git("commit", "-qam", "red");
    const ref = make("bugfix", "fix");
    nextStep(home, P, ref, agent);
    send(ref);
    plays({
      tests: [{ files: { "last.test.sh": "grep -q 31 total.txt" } }],
      code: [{ files: { "total.txt": "31" } }],
    });
    /* a red test proves less then, whatever it is: the user reads the change */
    expect((await start(ref)).stage).toMatchObject({ id: "construction", waitingFor: "unit" });
    expect(unit(ref).failing).toContain("*.test.sh");
    expect(calls()[0]!.text).toContain("already fail before any work");
    expect((await decideUnitOf(ref, "change")).stage.id).toBe("closing");
  });
});

test("express: the mini-spec waits for the user, and is built as one unit", async () => {
  const ref = make("express", "feat");
  expect(nextStep(home, P, ref, agent).instructions).toContain("mini-spec");
  expect(send(ref).stage).toMatchObject({ id: "spec", waitingFor: "spec" });
  expect(getIntent(home, P, ref).spec!.review.state).toBe("none");
  await expect(startBuild(home, P, ref, {}, ui)).rejects.toThrow("not at its construction");
  /* the user's own edit makes the unit again */
  const text = TEXT().replace("- **C2**", "- **C3** · And one more\n- **C2**");
  submitDoc(home, P, ref, "spec", { text, base: 1 }, ui);
  const i = decideOn(home, P, ref, { what: "spec", version: 2 }, ui);
  expect(i).toMatchObject({ stage: { id: "construction" }, plan: { units: [{ criteria: ["C1", "C3", "C2"] }] } });
  expect(readDoc(home, P, ref, "spec").problems).toEqual([]);
  /* changed by hand: it waits again, and what is built follows it */
  writeFileSync(join(home, "projects", P, "work", ref, "spec.md"), TEXT(" By hand."));
  expect(getIntent(home, P, ref).stage.id).toBe("spec");
  const on = decideOn(home, P, ref, { what: "spec", version: 3 }, ui);
  expect(on).toMatchObject({ stage: { id: "construction" }, plan: { spec: 3, units: [{ criteria: ["C1", "C2"] }] } });
  plays({
    tests: [{ files: { "last.test.sh": "grep -q 31 total.txt" } }],
    code: [{ files: { "total.txt": "31" } }],
  });
  expect((await start(ref)).stage).toMatchObject({ id: "closing", waitingFor: "evaluation" });
});

describe("refactor", () => {
  test("the tests there are hold it: locked, and put back when someone changes them", async () => {
    const ref = make("refactor", "refactor");
    expect(nextStep(home, P, ref, agent).instructions).toContain("The tests there are the acceptance tests");
    send(ref);
    decideOn(home, P, ref, { what: "spec", version: 1 }, ui);
    plays({
      code: [{ files: { "total.txt": "31", "old.test.sh": "true" } }, { files: { "total.txt": "32" } }],
    });
    const i = await start(ref);
    expect(i.stage.id).toBe("closing");
    const all = calls();
    expect(all.some((c) => c.role === "tests")).toBe(false);
    expect(all[0]!.text).toContain("changes the structure of the code");
    expect(all.find((c) => c.text.includes("This is a refactor"))).toBeDefined();
    expect(unit(ref)).toMatchObject({ attempt: 2, untested: false });
    expect(Object.keys(unit(ref).parts[0]!.locked)).toEqual(["old.test.sh"]);
    await toMain(ref);
    expect(readFileSync(join(folder, "old.test.sh"), "utf8")).toBe("test -s total.txt");
  });

  test("with no test to hold it, the user reads the change", async () => {
    git("rm", "-q", "old.test.sh");
    git("commit", "-qm", "none");
    const ref = make("refactor", "refactor");
    nextStep(home, P, ref, agent);
    send(ref);
    decideOn(home, P, ref, { what: "spec", version: 1 }, ui);
    plays({ code: [{ files: { "total.txt": "31" } }] });
    const i = await start(ref, { commands: { ...same, test: "true" } });
    expect(i.stage).toMatchObject({ id: "construction", waitingFor: "unit" });
    expect(unit(ref).untested).toBe(true);
  });
});

test("another type, before anything is built: what was asked and written stays", async () => {
  const ref = make("bugfix", "fix");
  nextStep(home, P, ref, agent);
  askQuestions(home, P, ref, [{ text: "Since when?", recommended: "May" }], agent);
  answerQuestions(home, P, ref, { all_recommended: true }, ui);
  nextStep(home, P, ref, agent);
  send(ref);
  const larger = { profile: "feature", type: "feat", title: "The total", reason: "It needs decisions" };
  expect(proposeProfile(home, P, ref, larger, agent).stage).toMatchObject({ id: "triage", waitingFor: "profile" });
  const i = decideOn(home, P, ref, { what: "triage", profile: "feature", type: "feat" }, ui);
  expect(i).toMatchObject({
    profile: "feature",
    stage: { id: "interview", state: "pending" },
    plan: null,
    invalid: null,
  });
  expect(i.spec!.version).toBe(1);
  /* the interview starts from all of it, and the Spec is a new one */
  const step = nextStep(home, P, ref, agent);
  expect(step).toMatchObject({ action: "work", read: { answers: [{ answer: "May" }] } });
  expect(step.read!.already_written).toContain("on the last day");
  expect(step.instructions).toContain("never ask again what was answered");
  expect(() => proposeProfile(home, P, ref, larger, agent)).toThrow("already decided");
  closeInterview(home, P, ref, agent);
  nextStep(home, P, ref, agent);
  submitDoc(home, P, ref, "prd", { text: PRD, base: 0 }, agent);
  decideOn(home, P, ref, { what: "prd", version: 1 }, ui);
  decideOn(home, P, ref, { what: "level", level: "auto" }, ui);
  expect(nextStep(home, P, ref, agent).read).not.toHaveProperty("current");
  /* and a Feature's Spec still has to say which requirements it answers to */
  expect(() => submitDoc(home, P, ref, "spec", { text: SPEC, base: 1 }, agent)).toThrow("requirements");
  expect(submitDoc(home, P, ref, "spec", { text: SPEC, base: 1, requirements: 1 }, agent).spec!.version).toBe(2);
  /* keeping the type changes nothing of what was done */
  const other = make("express", "feat");
  nextStep(home, P, other, agent);
  send(other);
  proposeProfile(home, P, other, larger, agent);
  expect(decideOn(home, P, other, { what: "triage", profile: "express", type: "feat" }, ui).stage).toMatchObject({
    id: "spec",
    waitingFor: "spec",
  });
});

test("no repo, or several of them", () => {
  writeSettings(home, P, { repos: [] });
  const none = make("express", "feat");
  nextStep(home, P, none, agent);
  expect(send(none).plan).toMatchObject({ repos: [{ name: P, folder: "." }], units: [{ repos: [P] }] });
  const at = (name: string) => ({ name, remote: `https://github.com/acme/${name}`, path: null });
  writeSettings(home, P, { repos: [at("web"), at("api")] });
  const ref = make("bugfix", "fix");
  expect(nextStep(home, P, ref, agent).deliver!.fields).toHaveProperty("repos");
  expect(() => send(ref)).toThrow("say which repos");
  expect(() => send(ref, { repos: ["app"] })).toThrow("is not one of");
  const tool = TOOLS.find((x) => x.name === "submit_spec")!;
  tool.run(home, { project: P, intent: ref, text: TEXT(), base: 0, repos: ["api"] }, agent as never);
  expect(getIntent(home, P, ref).plan!.units[0]!.repos).toEqual(["api"]);
  expect(existsSync(join(home, "projects", P, "work", ref, "spec.md"))).toBe(true);
});
