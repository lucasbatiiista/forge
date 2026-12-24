/* The construction, against a repo of its own and a fake `claude` that does what plan.json says for each turn. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDiff, buildView, decideUnit, setBuildMode, startBuild, stopBuild } from "../src/flow/build.ts";
import { runCommand, suggestCommands, testFiles } from "../src/flow/checks.ts";
import { cancelIntent, createIntent, getIntent, startStage } from "../src/flow/intents.ts";
import { startLive } from "../src/flow/live.ts";
import { nextStep } from "../src/flow/next.ts";
import { proposePlan } from "../src/flow/plan.ts";
import { submitDoc } from "../src/flow/prd.ts";
import { closeInterview } from "../src/flow/rounds.ts";
import { decideOn } from "../src/flow/split.ts";
import type { UnitRecord } from "../src/flow/types.ts";
import { buildItems, readUnit } from "../src/flow/units.ts";
import { readActivity } from "../src/projects/activity.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { PRD, SPEC } from "./prd-sample.ts";

const root = mkdtempSync(join(tmpdir(), "forge-build-"));
const home = join(root, "home");
const repo = join(root, "repo");
const bin = join(root, "bin");
const P = "finannze";
const ui = { via: "ui" };
const agent = { via: "claude-code" };
const { PATH } = process.env;

/* each turn takes the next move of its role: files to write, what to say, or how to fail */
const FAKE = `#!${process.execPath}
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "mcp" || args[0] === "--version") process.exit(0);
const root = ${JSON.stringify(root)};
const after = (f) => args[args.indexOf(f) + 1] ?? "";
const say = (o) => console.log(JSON.stringify({ session_id: args.includes("--resume") ? after("--resume") : "s-" + process.pid, ...o }));
let left = "";
process.stdin.on("data", async (d) => {
  left += d;
  const lines = left.split("\\n");
  left = lines.pop();
  for (const l of lines) {
    const m = JSON.parse(l);
    if (m.type === "control_request") { say({ type: "result", subtype: "success", is_error: false, result: "" }); process.exit(0); }
    await play(m.message.content);
  }
});
process.stdin.on("end", () => process.exit(0));
async function play(text) {
  const system = args.includes("--system-prompt") ? after("--system-prompt") : "";
  const role = system.includes("what was agreed: does") ? "review-spec" : system.includes("is the code:") ? "review-code"
    : system ? "review-tests" : text.includes("Write the acceptance tests of this work unit") || text.includes("The tests you wrote pass") ? "tests" : "code";
  const plan = JSON.parse(readFileSync(root + "/plan.json", "utf8"));
  const n = existsSync(root + "/calls.jsonl") ? readFileSync(root + "/calls.jsonl", "utf8").split("\\n").filter((l) => l && JSON.parse(l).role === role).length : 0;
  appendFileSync(root + "/calls.jsonl", JSON.stringify({ role, text, args, cwd: process.cwd() }) + "\\n");
  const moves = plan[role] ?? [];
  const move = moves[Math.min(n, moves.length - 1)] ?? {};
  say({ type: "system", subtype: "init", apiKeySource: "none" });
  if (move.fail) return say({ type: "result", subtype: "success", is_error: true, result: move.fail });
  if (move.wait) await Bun.sleep(20000);
  for (const [f, body] of Object.entries(move.files ?? {})) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, body);
    say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: process.cwd() + "/" + f } }] } });
  }
  const said = move.say ?? (role.startsWith("review") ? '{"findings": [], "risk": ""}' : "done");
  say({ type: "assistant", message: { content: [{ type: "text", text: said }] } });
  say({ type: "result", subtype: "success", is_error: false, result: said });
}
`;
const git = (...args: string[]) => {
  const r = Bun.spawnSync(["git", "-C", repo, ...args]);
  return r.stdout.toString().trim();
};
/* the user's own checkout: nothing of it can change */
const mine = () => [git("symbolic-ref", "HEAD"), git("rev-parse", "HEAD"), git("status", "--porcelain")].join("\n");
const TEST = "for t in *.test.sh; do sh ./$t || exit 1; done";
const commands = { prepare: "", test: TEST, checks: ["test ! -e bad.txt"] };
const units = [
  { key: "base", title: "The base", description: "The base is there.", criteria: [], repos: [], depends_on: [] },
  {
    key: "sum",
    title: "The sum shows",
    description: "It shows.",
    criteria: ["C1", "C2"],
    repos: [],
    depends_on: ["base"],
  },
];
const plays = (p: Record<string, object[]>) => writeFileSync(join(root, "plan.json"), JSON.stringify(p));
const RED = { files: { "sum.test.sh": "grep -q 3 sum.txt" } };
const GOOD = [{ files: { "base.txt": "base" } }, { files: { "sum.txt": "3" } }];
const calls = () =>
  readFileSync(join(root, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { role: string; text: string; args: string[]; cwd: string });

function planned(list: object[] = units): string {
  const ref = createIntent(home, P, { idea: "See the month", profile: "feature", type: "feat" }, ui).intent.ref;
  startStage(home, P, ref, agent);
  closeInterview(home, P, ref, agent);
  startStage(home, P, ref, agent);
  submitDoc(home, P, ref, "prd", { text: PRD, base: 0 }, agent);
  decideOn(home, P, ref, { what: "prd", version: 1 }, ui);
  decideOn(home, P, ref, { what: "level", level: "auto" }, ui);
  startStage(home, P, ref, agent);
  submitDoc(home, P, ref, "spec", { text: SPEC, base: 0, requirements: 1 }, agent);
  decideOn(home, P, ref, { what: "spec", version: 1 }, ui);
  startStage(home, P, ref, agent);
  proposePlan(home, P, ref, { units: list, base: 0, spec: 1 }, agent);
  decideOn(home, P, ref, { what: "plan", version: 1 }, ui);
  return ref;
}
const unit = (ref: string, key = "sum") => readUnit(home, P, ref, key) as UnitRecord;
const run = async (ref: string, more: object = {}) =>
  (await startBuild(home, P, ref, { commands, ...more }, ui)).end.then(() => getIntent(home, P, ref));
const until = async (fn: () => boolean) => {
  for (let i = 0; i < 200 && !fn(); i++) await Bun.sleep(25);
  expect(fn()).toBe(true);
};

let before = "";
beforeEach(() => {
  process.env.PATH = PATH;
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(bin, "claude"), FAKE);
  chmodSync(join(bin, "claude"), 0o755);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  writeFileSync(join(repo, "old.test.sh"), "true");
  git("add", "-A");
  git("commit", "-qm", "init");
  /* the user is in the middle of something */
  git("switch", "-qc", "mine");
  writeFileSync(join(repo, "draft.txt"), "draft");
  writeSettings(home, P, { folder: repo, review: { spec: false } });
  process.env.PATH = `${bin}:${PATH}`;
  before = mine();
});
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(root, { recursive: true, force: true });
});

describe("the whole plan", () => {
  test("each unit goes through its steps into the intent's branch, and the user's folder stays as it was", async () => {
    plays({ tests: [RED], code: GOOD });
    const ref = planned();
    expect(getIntent(home, P, ref).stage).toMatchObject({ id: "construction", state: "pending", available: true });
    const i = await run(ref);
    expect(i.stages.find((s) => s.id === "construction")!.state).toBe("done");
    expect(i.construction).toMatchObject({
      mode: "auto",
      running: false,
      done: 2,
      total: 2,
      branch: `feat/${ref}/intent`,
    });
    expect(git("show", `feat/${ref}/intent:sum.txt`)).toBe("3");
    expect(git("show", `feat/${ref}/intent:base.txt`)).toBe("base");
    expect(mine()).toBe(before);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
    /* one that only prepares has no acceptance tests; the other's are locked */
    expect(
      calls()
        .map((c) => c.role)
        .filter((r) => !r.startsWith("review")),
    ).toEqual(["code", "tests", "code"]);
    expect(Object.keys(unit(ref).locked)).toEqual(["sum.test.sh"]);
    expect(unit(ref)).toMatchObject({ state: "done", attempt: 1, size: { files: 2 } });
    const kinds = readActivity(home, P, 50).map((e) => e.kind);
    expect(kinds).toContain("intent.built");
    expect(kinds.filter((k) => k === "unit.done")).toHaveLength(2);
    expect((await buildDiff(home, P, ref)).text).toContain("+base");
    expect((await buildDiff(home, P, ref, "sum")).text).not.toContain("+base");
    expect(buildItems(home, P, ref, "sum").some((x) => x.tool === "write")).toBe(true);
  });

  test("who builds writes only in the unit's folder, with no command and no tool of Forge", async () => {
    plays({ tests: [RED], code: GOOD });
    const ref = planned();
    await run(ref);
    const { args, cwd } = calls().find((c) => c.role === "code")!;
    const after = (f: string) => args[args.indexOf(f) + 1];
    expect(cwd).toContain(join("local", "worktrees", P, ref));
    expect(after("--tools")).toBe("Read,Glob,Grep,Edit,Write");
    expect(args).toContain("--restricted");
    expect(after("--permission-mode")).toBe("acceptEdits");
    expect(after("--mcp-config")).toBe('{"mcpServers":{}}');
    for (const f of ["--add-dir", "--allowedTools"]) expect(args).not.toContain(f);
    const seen = calls().find((c) => c.role === "review-code")!;
    expect(seen.args[seen.args.indexOf("--tools") + 1]).toBe("Read,Glob,Grep");
  });

  test("nothing starts by itself: not with the plan's approval, not by an agent, not without the commands", async () => {
    const ref = planned();
    expect(nextStep(home, P, ref, agent)).toMatchObject({ action: "stop" });
    expect(getIntent(home, P, ref).stage.state).toBe("pending");
    expect(() => startLive(home, P, ref, {})).toThrow("controls of its own");
    await expect(startBuild(home, P, ref, {}, agent)).rejects.toThrow("confirm the commands");
    expect(existsSync(join(root, "calls.jsonl"))).toBe(false);
  });
});

describe("a repo with a life of its own", () => {
  const files = (at: string) => git("ls-tree", "-r", "--name-only", at).split("\n");

  test("what the commands change or leave is not in the work, and what the preparation left stays for the tests", async () => {
    writeFileSync(join(repo, ".gitignore"), "deps/");
    writeFileSync(join(repo, "config.json"), "{}");
    git("add", ".gitignore", "config.json");
    git("commit", "-qm", "config");
    git("branch", "-f", "main");
    before = mine();
    plays({ tests: [RED], code: [GOOD[0]!, { files: { "sum.txt": "2" } }, GOOD[1]!] });
    const ref = planned();
    const noisy = `test -e gen/out.js && test -e deps/x && test ! -e report.txt; r=$?; echo 1 > report.txt; echo 1 >> config.json; [ $r = 0 ] || exit 1; ${TEST}`;
    const i = await run(ref, {
      commands: {
        prepare: "mkdir -p gen deps; echo 1 > gen/out.js; echo 1 > deps/x; echo 2 > config.json",
        test: noisy,
        checks: [],
      },
    });
    expect(i.construction).toMatchObject({ done: 2 });
    expect(Object.keys(unit(ref).locked)).toEqual(["sum.test.sh"]);
    expect(unit(ref).attempt).toBe(2);
    expect(files(i.construction!.branch)).toEqual([
      ".gitignore",
      "base.txt",
      "config.json",
      "old.test.sh",
      "sum.test.sh",
      "sum.txt",
    ]);
    expect(git("show", `${i.construction!.branch}:config.json`)).toBe("{}");
    expect(mine()).toBe(before);
  });

  test("only tests are locked: what was written beside them for the code can change", async () => {
    plays({
      tests: [{ files: { "sum.test.sh": "grep -q 3 sum.txt", "sum.txt": "stub" } }],
      code: GOOD,
    });
    const ref = planned();
    expect((await run(ref)).construction).toMatchObject({ done: 2 });
    expect(Object.keys(unit(ref).locked)).toEqual(["sum.test.sh"]);
    expect(unit(ref).attempt).toBe(1);
    expect(
      testFiles(["src/latest.js", "src/a_test.go", "tests/x.py", "app/FooTest.java", "manifest.json", "conftest.py"]),
    ).toEqual(["src/a_test.go", "tests/x.py", "app/FooTest.java", "conftest.py"]);
    expect(testFiles(["prova/soma.js"])).toEqual(["prova/soma.js"]);
  });

  test("its hooks do not run, and nothing is signed", async () => {
    const hooks = join(repo, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const h of ["pre-commit", "commit-msg", "post-checkout", "post-commit", "reference-transaction"]) {
      writeFileSync(join(hooks, h), `#!/bin/sh\ntouch ${root}/hooked\nexit 1\n`);
      chmodSync(join(hooks, h), 0o755);
    }
    git("config", "commit.gpgsign", "true");
    git("config", "gpg.program", "false");
    plays({ tests: [RED], code: GOOD });
    expect((await run(planned())).construction).toMatchObject({ done: 2 });
    expect(existsSync(join(root, "hooked"))).toBe(false);
  });
});

describe("what stops it", () => {
  test("a check that already fails before any change; it goes on from the code as it is later", async () => {
    git("switch", "-q", "main");
    writeFileSync(join(repo, "old.test.sh"), "echo broken; exit 1");
    git("commit", "-qam", "break");
    plays({ tests: [RED], code: GOOD });
    const ref = planned();
    const i = await run(ref);
    expect(i.stage).toMatchObject({ state: "blocked" });
    expect(i.needsYou).toBe(true);
    expect(unit(ref, "base").block).toMatchObject({ why: "baseline" });
    expect(unit(ref, "base").block!.detail).toContain("broken");
    writeFileSync(join(repo, "old.test.sh"), "true");
    git("commit", "-qam", "mend");
    expect((await run(ref)).construction!.done).toBe(2);
  });

  test("acceptance tests that pass before the work", async () => {
    plays({ tests: [{ files: { "sum.test.sh": "true" } }], code: GOOD });
    const ref = planned();
    await run(ref);
    expect(unit(ref).block!.why).toBe("green");
    expect(calls().filter((c) => c.role === "tests")).toHaveLength(2);
  });

  test("three attempts, each knowing what failed; then the user decides, and the count starts again", async () => {
    plays({
      tests: [RED],
      code: [
        GOOD[0]!,
        { files: { "sum.txt": "1" } },
        { files: { "sum.txt": "2" } },
        { files: { "sum.txt": "4" } },
        GOOD[1]!,
      ],
    });
    const ref = planned();
    await run(ref);
    expect(unit(ref)).toMatchObject({ state: "blocked", attempt: 3, block: { why: "attempts" } });
    const tries = calls().filter((c) => c.role === "code");
    expect(tries).toHaveLength(4);
    expect(tries[2]!.text).toContain("this failed");
    expect(tries[2]!.args).toContain("--resume");
    expect((await run(ref, { text: "It is three" })).construction!.done).toBe(2);
    expect(
      calls()
        .filter((c) => c.role === "code")
        .at(-1)!.text,
    ).toContain("It is three");
  });

  test("a changed acceptance test is put back", async () => {
    const cheat = { files: { "sum.test.sh": "true", "sum.txt": "1" } };
    plays({ tests: [RED], code: [GOOD[0]!, cheat, GOOD[1]!] });
    const ref = planned();
    expect((await run(ref)).construction!.done).toBe(2);
    expect(unit(ref).attempt).toBe(2);
    expect(git("show", `feat/${ref}/intent:sum.test.sh`)).toBe("grep -q 3 sum.txt");
    expect(calls().filter((c) => c.role === "code")[2]!.text).toContain("sum.test.sh");
  });

  test("a serious finding goes back, and only who found it looks again; one with no evidence is nothing", async () => {
    const f = (serious: boolean, evidence: string) => ({ serious, problem: "Wrong", evidence, suggestion: "Right" });
    const found = { say: JSON.stringify({ findings: [f(true, "sum.txt:1"), f(true, "")] }) };
    plays({ tests: [RED], code: [...GOOD, { files: { "note.txt": "x" } }], "review-code": [{}, found, {}] });
    const ref = planned();
    expect((await run(ref)).construction!.done).toBe(2);
    expect(unit(ref)).toMatchObject({ attempt: 2, findings: [] });
    const reviews = calls().filter((c) => c.role.startsWith("review"));
    expect(reviews).toHaveLength(7);
    expect(reviews.at(-1)!.role).toBe("review-code");
  });

  test("what was agreed does not hold, or the agent cannot run: no attempt is spent", async () => {
    plays({
      tests: [RED],
      code: [GOOD[0]!, { say: "I read it.\nBLOCKED: C1 contradicts C2" }, { fail: "usage limit reached" }],
    });
    const ref = planned();
    await run(ref);
    expect(unit(ref)).toMatchObject({ attempt: 1, block: { why: "spec", detail: "C1 contradicts C2" } });
    await run(ref);
    expect(unit(ref)).toMatchObject({ attempt: 1, block: { why: "agent", detail: "usage limit reached" } });
    expect(mine()).toBe(before);
  });

  test("Stop ends the agent, and going on takes the same step again", async () => {
    plays({ tests: [RED], code: [GOOD[0]!, { wait: true }, GOOD[1]!] });
    const ref = planned();
    const { end } = await startBuild(home, P, ref, { commands }, ui);
    await until(() => existsSync(join(root, "calls.jsonl")) && calls().filter((c) => c.role === "code").length === 2);
    expect((await buildView(home, P, ref)).now).toMatchObject([{ unit: "sum", role: "code" }]);
    expect(() => proposePlan(home, P, ref, { units, base: 1, spec: 1 }, agent)).toThrow("stop the construction");
    await expect(startBuild(home, P, ref, {}, ui)).rejects.toThrow("already building");
    stopBuild(home, P, ref);
    await end;
    expect(getIntent(home, P, ref).stage.state).toBe("pending");
    expect(unit(ref)).toMatchObject({ state: "pending", step: "code" });
    expect((await run(ref)).construction!.done).toBe(2);
    expect(calls().filter((c) => c.role === "tests")).toHaveLength(1);
  });

  test("canceling the intent stops it", async () => {
    plays({ code: [{ wait: true }] });
    const ref = planned();
    const { end } = await startBuild(home, P, ref, { commands }, ui);
    await until(() => existsSync(join(root, "calls.jsonl")));
    cancelIntent(home, P, ref, ui);
    stopBuild(home, P, ref);
    await end;
    expect(getIntent(home, P, ref).status).toBe("canceled");
  });
});

describe("the user reads each one", () => {
  test("in review mode it waits; changes go back to who builds, and what was read is what goes in", async () => {
    plays({ code: [...GOOD, { files: { "base.txt": "better" } }] });
    const ref = planned(units.slice(0, 1).concat({ ...units[1]!, depends_on: [] }));
    plays({ tests: [RED], code: [GOOD[0]!, { files: { "base.txt": "better" } }, GOOD[1]!] });
    let i = await run(ref, { mode: "review" });
    expect(i.stage).toMatchObject({ state: "waiting", waitingFor: "unit" });
    const { head } = unit(ref, "base");
    await expect(decideUnit(home, P, ref, { head: "other" }, ui)).rejects.toThrow("read its change again");
    await expect(decideUnit(home, P, ref, { head, verdict: "changes" }, ui)).rejects.toThrow("comment is required");
    await (await decideUnit(home, P, ref, { head, verdict: "changes", comment: "Make it better" }, ui)).end;
    expect(unit(ref, "base")).toMatchObject({ state: "waiting", attempt: 1 });
    expect(calls().filter((c) => c.role === "code")[1]!.text).toContain("Make it better");
    /* from here on, by itself */
    setBuildMode(home, P, ref, "auto", ui);
    await (await decideUnit(home, P, ref, { head: unit(ref, "base").head }, ui)).end;
    i = getIntent(home, P, ref);
    expect(i.construction!.done).toBe(2);
    expect(git("show", `feat/${ref}/intent:base.txt`)).toBe("better");
    expect(i.decisions.filter((d) => d.what === "unit").map((d) => d.verdict)).toEqual(["changes", "approved"]);
  });

  test("what the Spec marks as risky, or no command for tests, waits in auto too", async () => {
    plays({ code: GOOD, "review-spec": [{ say: '{"findings": [], "risk": "It touches the balance"}' }] });
    const ref = planned();
    expect((await run(ref)).stage.state).toBe("waiting");
    expect(unit(ref, "base").risk).toBe("It touches the balance");
    const other = planned();
    plays({ code: GOOD });
    await run(other, { commands: { prepare: "", test: "", checks: [] } });
    expect(unit(other, "base")).toMatchObject({ state: "waiting", untested: true });
  });
});

test("a command ends with everything it started, and without waiting for what it left behind", async () => {
  const { end, kill } = runCommand("sleep 30 & sleep 30", root);
  setTimeout(kill, 100);
  expect((await end).ok).toBe(false);
  const left = await runCommand("sleep 30 & echo hi", root).end;
  expect(left).toMatchObject({ ok: true, output: "hi\n" });
  expect(left.seconds).toBeLessThan(5);
});

test("the commands come from what the repo says", () => {
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ scripts: { test: "vitest run", typecheck: "tsc", lint: "biome" } }),
  );
  writeFileSync(join(repo, "bun.lock"), "");
  expect(suggestCommands(repo)).toEqual({
    prepare: "bun install --frozen-lockfile",
    test: "bun run test",
    checks: ["bun run typecheck", "bun run lint"],
  });
});

/* the same construction by the API, by MCP and in the terminal, each in a process of its own */
describe("every way in", () => {
  const CLI = join(import.meta.dir, "..", "src", "cli.ts");
  const env = () => ({ ...process.env, FORGE_HOME: home, NO_COLOR: "1" });
  const forge = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, CLI, "build", ...args], { env: env() });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };

  test("Forge ends in the middle: it shows as stopped, and goes on from the same step", async () => {
    plays({ tests: [RED], code: [{ files: { "base.txt": "base" }, wait: true }, ...GOOD] });
    const ref = planned();
    const p = Bun.spawn([process.execPath, CLI, "build", ref, "start", "--project", P, "--test", TEST], { env: env() });
    await until(() => existsSync(join(root, "calls.jsonl")));
    expect(getIntent(home, P, ref).construction?.running).toBe(true);
    p.kill("SIGKILL");
    await p.exited;
    expect(getIntent(home, P, ref)).toMatchObject({ stage: { state: "pending" }, construction: { running: false } });
    expect(unit(ref, "base")).toMatchObject({ state: "running", step: "code", attempt: 1 });
    const i = await run(ref);
    expect(i.construction).toMatchObject({ done: 2, total: 2 });
    expect(unit(ref, "base").attempt).toBe(1);
  }, 20_000);

  test("the terminal: it asks for the commands first, builds, waits, takes the decision and shows the change", () => {
    plays({ tests: [RED], code: GOOD });
    const ref = planned();
    const first = forge(ref, "start", "--project", P);
    expect(first.code).not.toBe(0);
    expect(first.out).toContain("--test");
    expect(existsSync(join(root, "calls.jsonl"))).toBe(false);
    const at = forge(ref, "start", "--project", P, "--mode", "review", "--test", TEST);
    expect(at).toMatchObject({ code: 0 });
    expect(unit(ref, "base").state).toBe("waiting");
    expect(forge(ref, "changes", "--project", P).code).not.toBe(0);
    forge(ref, "approve", "--project", P);
    expect(unit(ref, "base").state).toBe("done");
    expect(forge(ref, "diff", "--project", P, "--unit", "sum").out).toContain("+3");
    forge(ref, "mode", "auto", "--project", P);
    forge(ref, "approve", "--project", P);
    expect(getIntent(home, P, ref).stage.id).toBe("closing");
    expect(mine()).toBe(before);
  }, 30_000);

  test("MCP: an agent follows and starts it, but never sets what runs on the machine", async () => {
    plays({ tests: [RED], code: GOOD });
    const ref = planned();
    const p = Bun.spawn([process.execPath, CLI, "mcp"], {
      env: env(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    const replies: { id: number; result: { isError?: boolean; content: { text: string }[] } }[] = [];
    (async () => {
      let left = "";
      for await (const chunk of p.stdout) {
        const all = (left + new TextDecoder().decode(chunk)).split("\n");
        left = all.pop()!;
        for (const l of all) replies.push(JSON.parse(l));
      }
    })();
    let id = 0;
    const call = async (args: object) => {
      const n = ++id;
      const params = { name: "build_intent", arguments: { intent: ref, project: P, ...args } };
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params })}\n`);
      p.stdin.flush();
      await until(() => replies.some((x) => x.id === n));
      const { isError, content } = replies.find((x) => x.id === n)!.result;
      return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text);
    };
    try {
      expect((await call({ action: "start", commands: { test: "touch /tmp/x" } })).error).toBeTruthy();
      expect((await call({ action: "start" })).error).toContain("confirm the commands");
      /* the user confirms them on the page */
      writeFileSync(join(root, "plan.json"), JSON.stringify({ tests: [RED], code: [{ fail: "limit" }, ...GOOD] }));
      await run(ref);
      expect((await call({})).construction).toMatchObject({
        running: false,
        units: [{ record: { state: "blocked" } }, {}],
      });
      await call({ action: "start", mode: "review" });
      await until(() => getIntent(home, P, ref).stage.state === "waiting");
      const s = await call({});
      const { head } = s.construction.units[0].record;
      expect((await call({ action: "approve", unit: "base", head: "0000000" })).error).toContain("read its change");
      expect((await call({ action: "changes", unit: "base", head })).error).toContain("comment");
      await call({ action: "approve", unit: "base", head });
      await until(() => unit(ref)?.state === "waiting");
      expect(getIntent(home, P, ref).decisions.at(-1)).toMatchObject({
        what: "unit",
        unit: "base",
        verdict: "approved",
      });
    } finally {
      p.kill();
    }
  }, 30_000);

  test("the API: state, start, decision, change, acts and stop", async () => {
    plays({ tests: [RED], code: [...GOOD, { wait: true }] });
    const ref = planned();
    const p = Bun.spawn([process.execPath, CLI, "ui", "--port", "0", "--no-open"], {
      env: env(),
      stdout: "pipe",
      stderr: "ignore",
    });
    try {
      let out = "";
      const reader = p.stdout.getReader();
      while (!/127\.0\.0\.1:\d+/.test(out)) out += new TextDecoder().decode((await reader.read()).value);
      const at = `http://${/127\.0\.0\.1:\d+/.exec(out)![0]}/api/projects/${P}/intents/${ref}/construction`;
      const get = async (path = "") => (await fetch(at + path)).json();
      const post = async (body: object) => {
        const r = await fetch(at, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: r.status, body: await r.json() };
      };
      /* it runs commands: never for another site, nor by another name of this machine */
      for (const headers of [{ origin: "https://evil.example" }, { host: "evil.example" }] as Record<
        string,
        string
      >[]) {
        const r = await fetch(at, { method: "POST", headers, body: JSON.stringify({ action: "start", commands }) });
        expect(r.status).toBe(403);
      }
      expect(existsSync(join(root, "calls.jsonl"))).toBe(false);
      const said = async (path = "") => ((x) => x.data ?? x)(await get(path));
      expect(await said()).toMatchObject({ confirmed: false, running: false, problem: null });
      expect((await post({ action: "start" })).status).toBeGreaterThanOrEqual(400);
      expect((await post({ action: "start", mode: "review", commands })).status).toBe(200);
      await until(() => getIntent(home, P, ref).stage.state === "waiting");
      expect((await said("/diff?unit=base")).text).toContain("base.txt");
      expect((await said("/acts?unit=base")).length).toBeGreaterThan(0);
      const head = unit(ref, "base").head;
      expect((await post({ action: "decide", unit: "base", head, verdict: "approved" })).status).toBe(200);
      await until(() => unit(ref)?.state === "waiting");
      await post({ action: "decide", unit: "sum", head: unit(ref).head, verdict: "changes", comment: "Shorter" });
      await until(() => calls().filter((c) => c.role === "code").length === 3);
      expect((await said()).now).toMatchObject([{ unit: "sum", role: "code" }]);
      expect((await post({ action: "stop" })).status).toBe(200);
      await until(() => !getIntent(home, P, ref).construction?.running);
      expect(getIntent(home, P, ref).stage).toMatchObject({ id: "construction", state: "pending" });
    } finally {
      p.kill();
    }
  }, 30_000);
});
