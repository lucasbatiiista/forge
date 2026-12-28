/* A construction that starts from an empty folder, in one repo or two, and its closing into the main branch; with a fake
   `claude`, `gh` and `glab`. */

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildDiff,
  buildView,
  chosen,
  decideUnit,
  evaluateBuild,
  mergeBuild,
  refreshBuild,
  startBuild,
} from "../src/flow/build.ts";
import { placesOf, problemOf } from "../src/flow/build-repos.ts";
import { deleteIntent } from "../src/flow/delete.ts";
import { flowAt } from "../src/flow/flow-state.ts";
import { cancelIntent, createIntent, getIntent, startStage } from "../src/flow/intents.ts";
import { nextStep } from "../src/flow/next.ts";
import { proposePlan } from "../src/flow/plan.ts";
import { submitDoc } from "../src/flow/prd.ts";
import { closeInterview } from "../src/flow/rounds.ts";
import { decideOn } from "../src/flow/split.ts";
import { CLOSING, type UnitRecord, unmet } from "../src/flow/types.ts";
import { flowEvents, readClosing, readUnit } from "../src/flow/units.ts";
import { TOOLS } from "../src/mcp/tools.ts";
import { readSettings, tilde, writeSettings } from "../src/projects/settings.ts";
import { fakeClaude } from "./fake-claude.ts";
import { PRD, SPEC } from "./prd-sample.ts";

const root = mkdtempSync(join(tmpdir(), "forge-closing-"));
const home = join(root, "home");
const folder = join(root, "app");
const bin = join(root, "bin");
const P = "finannze";
const ui = { via: "ui" };
const agent = { via: "claude-code" };
const { PATH } = process.env;
/* the commands are written for sh; on Windows Forge gives them to cmd */
const sh = (c: string) => (process.platform === "win32" ? `sh -c "${c}"` : c);
const TEST = sh("for t in *.test.sh; do sh ./$t || exit 1; done");
const same = { prepare: "", test: TEST, checks: [] };

const git = (dir: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: { ...process.env, ...ME } });
  return r.stdout.toString().trim();
};
/* git's settings are the test's own, with the sites of the remotes in a folder: nothing goes to the network */
const ME = { HOME: root, XDG_CONFIG_HOME: root };
const { HOME, XDG_CONFIG_HOME } = process.env;
const USER = "[user]\n\tname = Test\n\temail = test@example.com\n";
const plays = (p: Record<string, object[]>) => writeFileSync(join(root, "plan.json"), JSON.stringify(p));
const calls = () =>
  existsSync(join(root, "calls.jsonl"))
    ? readFileSync(join(root, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { role: string; text: string; cwd: string })
    : [];
type U = { key: string; criteria?: string[]; repos?: string[]; depends_on?: string[] };
const units = (...all: U[]) =>
  all.map((u) => ({
    title: `The ${u.key}`,
    description: "It is there.",
    criteria: [],
    repos: [],
    depends_on: [],
    ...u,
  }));
function planned(list: object[], repos?: object[], depends_on?: string[]): string {
  const input = { idea: "See the month", profile: "feature", type: "feat", depends_on };
  const { ref } = createIntent(home, P, input, ui).intent;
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
  proposePlan(home, P, ref, { units: list, repos, base: 0, spec: 1 }, agent);
  decideOn(home, P, ref, { what: "plan", version: 1 }, ui);
  return ref;
}
const unit = (ref: string, key: string) => readUnit(home, P, ref, key) as UnitRecord;
const closing = (ref: string) => readClosing(home, P, ref)!;
const start = async (ref: string, more: object = {}) => {
  await (await startBuild(home, P, ref, more, ui)).end;
  return getIntent(home, P, ref);
};
const all = (ok = true, note = "") => ["C1", "C2"].map((id) => ({ id, ok, note }));
const evaluate = async (ref: string, criteria = all()) => {
  const { head } = (await buildView(home, P, ref)).closing;
  await (await evaluateBuild(home, P, ref, { criteria, head }, ui)).end;
  return getIntent(home, P, ref);
};
const COMMANDS = `COMMANDS: ${JSON.stringify(same)}`;
const ONE = units({ key: "base", criteria: ["C1", "C2"] });
const BASE = { files: { "base.txt": "base", "base.test.sh": "grep -q base base.txt" }, say: `Done.\n${COMMANDS}` };

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  for (const d of [bin, folder]) mkdirSync(d, { recursive: true });
  writeFileSync(join(root, ".gitconfig"), `${USER}[init]\n\tdefaultBranch = trunk\n`);
  writeFileSync(join(bin, "claude"), fakeClaude(root));
  chmodSync(join(bin, "claude"), 0o755);
  writeSettings(home, P, { folder, review: { spec: false } });
  Object.assign(process.env, ME, { PATH: `${bin}:${PATH}` });
});
afterAll(() => {
  process.env.PATH = PATH;
  for (const [k, v] of Object.entries({ HOME, XDG_CONFIG_HOME }))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  rmSync(root, { recursive: true, force: true });
});

describe("from an empty folder", () => {
  test("the repo is made and linked, its first unit says how it is checked, and the user confirms it", async () => {
    plays({ code: [BASE] });
    const ref = planned(ONE);
    expect(getIntent(home, P, ref).plan!.repos).toEqual([{ name: P, folder: "." }]);
    const v = await buildView(home, P, ref);
    expect(v).toMatchObject({ problem: null, commandsFor: [], repos: [{ state: "new", empty: true, key: null }] });
    expect(existsSync(join(folder, ".git"))).toBe(false);
    const i = await start(ref);
    expect(i.stage).toMatchObject({ id: "construction", state: "waiting", waitingFor: "commands" });
    expect(readSettings(home, P).repos).toMatchObject([{ name: P, remote: "", found: true, key: `local/${P}/${P}` }]);
    expect(git(folder, "symbolic-ref", "--short", "HEAD")).toBe("main");
    const waiting = await buildView(home, P, ref);
    expect(waiting).toMatchObject({ commandsFor: [P], repos: [{ commands: same }] });
    expect(calls()[0]!.text).toContain("starts a repo that has no code yet");
    /* an agent cannot say that the user confirmed them */
    await expect(startBuild(home, P, ref, {}, agent)).rejects.toThrow("confirm the commands");
    await expect(startBuild(home, P, ref, { commands: same }, agent)).rejects.toThrow("only the user");
    const on = await start(ref, { commands: same });
    /* it waits once more: nobody wrote acceptance tests before the work */
    expect(on.stage).toMatchObject({ state: "waiting", waitingFor: "unit" });
    await (await decideUnit(home, P, ref, { head: unit(ref, "base").head }, ui)).end;
    expect(getIntent(home, P, ref).stage).toMatchObject({ id: "closing", waitingFor: "evaluation" });
  });

  test("the user puts the repo in any folder of the machine; an agent cannot, and never undoes it", async () => {
    const other = join(root, "elsewhere", "shop");
    plays({ code: [BASE] });
    const ref = planned(ONE);
    const at = (dir: string) => [{ name: P, folder: dir }];
    const look = async (dir: string) =>
      (await buildView(home, P, ref, chosen(home, getIntent(home, P, ref), at(dir)))).repos[0]!;
    expect(await look(other)).toMatchObject({ state: "new", folder: other, path: tilde(other) });
    /* inside the project's folder it is kept from there, so that it holds on another machine */
    expect(await look(join(folder, "web"))).toMatchObject({ folder: "web" });
    expect(await look(folder)).toMatchObject({ folder: "." });
    for (const no of [homedir(), dirname(homedir()), join(home, "x")]) expect((await look(no)).state).toBe("cannot");
    await expect(look(`${other}/../x`)).rejects.toThrow("full path");
    writeFileSync(join(root, "a-file"), "x");
    expect((await look(join(root, "a-file", "x"))).state).toBe("cannot");
    /* said in the plan, it is stopped all the same */
    const plan0 = getIntent(home, P, ref).plan!;
    expect(
      problemOf(await placesOf(home, { ...getIntent(home, P, ref), plan: { ...plan0, repos: at("~/") } })),
    ).toMatchObject({ code: "cannot" });
    mkdirSync(join(root, "taken", "in"), { recursive: true });
    git(join(root, "taken"), "init", "-q");
    git(join(root, "taken"), "commit", "-q", "--allow-empty", "-m", "x");
    expect((await look(join(root, "taken", "in"))).state).toBe("inside");
    expect((await look(join(root, "taken"))).state).toBe("link");
    await expect(startBuild(home, P, ref, { repos: at(other) }, agent)).rejects.toThrow("only the user");
    const plan = { units: units({ key: "base", criteria: ["C1", "C2"], repos: [P] }), spec: 1 };
    expect(() => proposePlan(home, P, ref, { ...plan, base: 1, repos: at(other) }, agent)).toThrow("only the user");
    proposePlan(home, P, ref, { ...plan, base: 1, repos: at(other) }, ui);
    proposePlan(home, P, ref, { ...plan, base: 2, repos: at(".") }, agent);
    expect(getIntent(home, P, ref).plan!.repos).toEqual(at(other));
    expect(nextStep(home, P, ref, agent).read).toMatchObject({ repos_to_create: [{ created_in: other }] });
    decideOn(home, P, ref, { what: "plan", version: 3 }, ui);
    await start(ref);
    expect(existsSync(join(other, "base.txt")) || existsSync(join(other, ".git"))).toBe(true);
    expect(existsSync(join(folder, ".git"))).toBe(false);
    expect(readSettings(home, P).repos).toMatchObject([{ found: true }]);
  });

  test("a project with no folder here: it asks where, instead of sending the user to the settings", async () => {
    const ref = planned(ONE);
    writeSettings(home, P, { folder: "" });
    const v = await buildView(home, P, ref);
    expect(v).toMatchObject({ problem: { code: "no-folder" }, repos: [{ state: "nowhere", path: "" }] });
    await expect(startBuild(home, P, ref, {}, ui)).rejects.toThrow("say in which folder");
    plays({ code: [BASE] });
    const i = await start(ref, { repos: [{ name: P, folder: join(root, "new", "place") }] });
    expect(i.stage.waitingFor).toBe("commands");
    expect(existsSync(join(root, "new", "place", ".git"))).toBe(true);
  });

  test("two repos, a unit in each and one in both; everything goes to both main branches", async () => {
    const two = units(
      { key: "web", repos: ["web"] },
      { key: "api", repos: ["api"] },
      { key: "both", repos: ["web", "api"], criteria: ["C1", "C2"], depends_on: ["web", "api"] },
    );
    plays({
      code: [BASE, BASE, { files: { "web/sum.txt": "3", "api/sum.txt": "4" } }],
      tests: [{ files: { "web/sum.test.sh": "grep -q 3 sum.txt", "api/sum.test.sh": "grep -q 4 sum.txt" } }],
    });
    const ref = planned(two, [
      { name: "web", folder: "web" },
      { name: "api", folder: "services/api" },
    ]);
    await start(ref);
    await start(ref, { commands: { web: same } });
    const i = await start(ref, { commands: { api: same } });
    expect(i.stage).toMatchObject({ id: "closing", state: "waiting" });
    const both = unit(ref, "both");
    expect(both.parts.map((p) => [p.name, Object.keys(p.locked)])).toEqual([
      ["web", ["sum.test.sh"]],
      ["api", ["sum.test.sh"]],
    ]);
    expect(both.head).toBe(both.parts.map((p) => p.head).join("+"));
    expect((await buildDiff(home, P, ref, "both")).text).toContain("b/api/sum.txt");
    expect((await buildView(home, P, ref)).closing.folders).toHaveLength(2);
    await evaluate(ref);
    const done = await mergeBuild(home, P, ref, {}, ui);
    expect(done.stage).toMatchObject({ id: "closing", state: "done" });
    expect(readFileSync(join(folder, "web", "sum.txt"), "utf8")).toBe("3");
    expect(readFileSync(join(folder, "services/api", "sum.txt"), "utf8")).toBe("4");
    expect(git(join(folder, "web"), "status", "--porcelain")).toBe("");
    expect(existsSync(join(home, "local", "worktrees", P, ref, CLOSING))).toBe(false);
    /* what it did is still there to read, and the next intent starts from it */
    expect((await buildDiff(home, P, ref)).text).toContain("b/web/sum.txt");
    expect(nextStep(home, P, ref, agent).instructions).toContain("is done");
  }, 30_000);

  test("files that are there only go in after the user sees them, and secrets never do", async () => {
    writeFileSync(join(folder, "notes.md"), "mine");
    writeFileSync(join(folder, "app.js"), "1");
    writeFileSync(join(folder, ".env"), "KEY=1");
    mkdirSync(join(folder, "node_modules/x"), { recursive: true });
    writeFileSync(join(folder, "node_modules/x/a.js"), "1");
    const ref = planned(ONE);
    const [r] = (await buildView(home, P, ref)).repos;
    expect(r).toMatchObject({ state: "files", files: ["app.js", "notes.md"], out: [".env", "node_modules/"] });
    await expect(startBuild(home, P, ref, { commands: same }, ui)).rejects.toThrow("already has files");
    expect(existsSync(join(folder, ".git"))).toBe(false);
    plays({ code: [BASE] });
    await start(ref, { commands: same, files: true });
    expect(git(folder, "ls-tree", "-r", "--name-only", "main").split("\n")).toEqual(["app.js", "notes.md"]);
  });

  test("cut between the repo and its link, it goes on; inside another repo of the project, it does not", async () => {
    git(folder, "init", "-q", "-b", "main");
    plays({ code: [BASE] });
    const ref = planned(ONE);
    expect((await buildView(home, P, ref)).repos[0]!.state).toBe("new");
    await start(ref);
    expect(git(folder, "log", "--format=%s", "main")).toBe("chore: start app");
    const other = planned(units({ key: "x", criteria: ["C1", "C2"], repos: ["inner"] }), [
      { name: "inner", folder: "inner" },
    ]);
    expect(await buildView(home, P, other)).toMatchObject({ problem: { code: "inside" } });
    await expect(startBuild(home, P, other, {}, ui)).rejects.toThrow("another git repo");
  });

  test("a plan approved before plans had repos: the user confirms the new one, an agent cannot", async () => {
    const ref = planned(ONE);
    const file = join(home, "projects", P, "work", ref, "intent.yaml");
    const old = Bun.YAML.parse(readFileSync(file, "utf8")) as {
      plan: { repos?: unknown; units: { repos: string[] }[] };
    };
    delete old.plan.repos;
    old.plan.units[0]!.repos = [];
    writeFileSync(file, Bun.YAML.stringify(old, null, 2));
    expect((await buildView(home, P, ref)).repos).toMatchObject([{ name: P, state: "new", folder: "." }]);
    await expect(startBuild(home, P, ref, {}, agent)).rejects.toThrow("does not say where the code lives");
    plays({ code: [BASE] });
    const i = await start(ref, { repos: [{ name: "gastos", folder: "gastos" }] });
    expect(i.construction!.repos).toEqual([{ name: "gastos", folder: "gastos" }]);
    expect(i.plan!.version).toBe(1);
    expect(existsSync(join(folder, "gastos", ".git"))).toBe(true);
    expect(i.stage.waitingFor).toBe("commands");
  });
});

/* from a repo that has code, with one unit built */
const code = join(folder);
function repoWithCode() {
  git(code, "init", "-q", "-b", "main");
  writeFileSync(join(code, "old.test.sh"), "true");
  writeFileSync(join(code, "old.txt"), "old");
  git(code, "add", "-A");
  git(code, "commit", "-qm", "init");
}
const RED = { files: { "sum.test.sh": "grep -q 3 sum.txt" } };
const SUM = { files: { "sum.txt": "3" } };

describe("the closing", () => {
  test("it goes to the main branch the user has open, but never over what they did not commit", async () => {
    repoWithCode();
    plays({ tests: [RED], code: [SUM] });
    const ref = planned(ONE);
    await start(ref, { commands: same });
    await expect(mergeBuild(home, P, ref, {}, ui)).rejects.toThrow("after the user evaluates");
    await evaluate(ref);
    writeFileSync(join(code, "old.txt"), "in the middle");
    expect((await buildView(home, P, ref)).closing.ways).toMatchObject([{ into: "main", modes: ["local"] }]);
    expect((await buildView(home, P, ref)).closing.ways[0]!.problem).toBeTruthy();
    let i = await mergeBuild(home, P, ref, {}, ui);
    expect(i.stage).toMatchObject({ state: "waiting", waitingFor: "merge" });
    expect(closing(ref).merges).toMatchObject([{ state: "failed" }]);
    expect(readFileSync(join(code, "old.txt"), "utf8")).toBe("in the middle");
    git(code, "stash", "-q");
    i = await mergeBuild(home, P, ref, {}, ui);
    expect(i.stage.state).toBe("done");
    expect(readFileSync(join(code, "sum.txt"), "utf8")).toBe("3");
    expect(git(code, "status", "--porcelain")).toBe("");
    /* the next one that depends on it can start */
    expect(i.stages.find((s) => s.id === "closing")!.state).toBe("done");
  });

  test("what only shows in the whole becomes a correction by itself, twice; then the user decides", async () => {
    repoWithCode();
    const f = { serious: true, problem: "The parts disagree", evidence: "sum.txt:1", suggestion: "" };
    const found = {
      say: JSON.stringify({ findings: [f], criteria: [{ id: "C1", met: false, evidence: "x", how: "Open it" }] }),
    };
    plays({
      tests: [RED],
      code: [SUM, { files: { "a.txt": "1" } }, { files: { "a.txt": "2" } }, { files: { "a.txt": "3" } }],
      "whole-spec": [found],
    });
    const ref = planned(ONE);
    let i = await start(ref, { commands: same });
    expect(i.stage).toMatchObject({ id: "closing", state: "blocked" });
    expect(i.construction).toMatchObject({ done: 3, total: 3 });
    expect(i.plan!.units).toHaveLength(1);
    expect(closing(ref).block).toMatchObject({ why: "failed" });
    expect(closing(ref).seen[0]).toMatchObject({ id: "C1", how: "Open it" });
    expect(calls().filter((c) => c.role === "code")[1]!.text).toContain("The parts disagree");
    /* the user goes on as it is */
    await expect(startBuild(home, P, ref, { accept: true }, agent)).rejects.toThrow("only the user");
    i = await start(ref, { accept: true });
    expect(i.stage).toMatchObject({ state: "waiting", waitingFor: "evaluation" });
  }, 20_000);

  test("what the user says is wrong goes back with their words, and the whole is looked at again", async () => {
    repoWithCode();
    plays({ tests: [RED], code: [SUM, { files: { "label.txt": "Total" } }] });
    const ref = planned(ONE);
    await start(ref, { commands: same });
    const { head } = (await buildView(home, P, ref)).closing;
    await expect(evaluateBuild(home, P, ref, { criteria: all(), head: "x" }, ui)).rejects.toThrow("look at it again");
    await expect(evaluateBuild(home, P, ref, { criteria: all(false), head }, ui)).rejects.toThrow("note is required");
    await expect(evaluateBuild(home, P, ref, { criteria: all().slice(1), head }, ui)).rejects.toThrow("C1");
    const i = await evaluate(ref, [
      { id: "C1", ok: false, note: "There is no label" },
      { id: "C2", ok: true, note: "" },
    ]);
    expect(calls().filter((c) => c.role === "code")[1]!.text).toContain("There is no label");
    expect(i.stage).toMatchObject({ id: "closing", waitingFor: "evaluation" });
    expect(i.construction!.fixes).toMatchObject([{ key: "fix-1", title: "There is no label" }]);
    expect((await evaluate(ref)).stage.waitingFor).toBe("merge");
  });

  test("the main branch moved after the evaluation: it is joined and checked first", async () => {
    repoWithCode();
    plays({ tests: [RED], code: [SUM] });
    const ref = planned(ONE);
    await start(ref, { commands: same });
    await evaluate(ref);
    writeFileSync(join(code, "other.txt"), "x");
    git(code, "add", "-A");
    git(code, "commit", "-qm", "other");
    await expect(mergeBuild(home, P, ref, {}, ui)).rejects.toThrow("something new");
    expect((await start(ref)).stage.waitingFor).toBe("evaluation");
    await evaluate(ref);
    expect((await mergeBuild(home, P, ref, {}, ui)).stage.state).toBe("done");
    expect(existsSync(join(code, "other.txt"))).toBe(true);
  });

  test("the log, read to its end, says where everything stands, and to a moment, where it stood", async () => {
    repoWithCode();
    plays({ tests: [RED], code: [{ files: { "sum.txt": "1" } }, SUM] });
    const ref = planned(ONE);
    await start(ref, { commands: same });
    const events = flowEvents(home, P, ref);
    const { trails, now } = flowAt(events);
    expect(now).toBeNull();
    expect(trails.get("base")).toMatchObject({ state: "done", attempt: 2, step: "merge", title: "The base" });
    expect(trails.get("base")!.backs).toHaveLength(1);
    expect(trails.get(CLOSING)).toMatchObject({ state: "waiting", step: "evaluate" });
    const back = events.find((e) => e.kind === "back")!;
    const then = flowAt(events.slice(0, events.indexOf(back)));
    expect(then.trails.get("base")).toMatchObject({ state: "running", step: "checks", attempt: 1, backs: [] });
    expect(then.trails.has(CLOSING)).toBe(false);
    expect(flowEvents(home, P, ref, 5)[0]!.n).toBe(5);
  });
});

describe("the other ways in, and what was there before", () => {
  const CLI = join(import.meta.dir, "..", "src", "cli.ts");
  const env = () => ({ ...process.env, FORGE_HOME: home, NO_COLOR: "1" });
  const forge = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, CLI, "build", ...args, "--project", P], { env: env() });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };

  test("the terminal: it says what it is going to create, and closes with the user's answers", async () => {
    plays({ code: [BASE] });
    const ref = planned(ONE);
    const first = forge(ref, "start");
    expect(first.code).not.toBe(0);
    expect(first.out).toContain("new repo in ~/app");
    expect(first.out).toContain("--yes");
    expect(existsSync(join(folder, ".git"))).toBe(false);
    expect(forge(ref, "start", "--yes").code).toBe(0);
    expect(forge(ref, "start", "--test", TEST).code).toBe(0);
    expect(forge(ref, "approve").code).toBe(0);
    expect(forge(ref, "status").out).toContain("C1");
    expect(forge(ref, "merge").code).not.toBe(0);
    expect(forge(ref, "evaluate").out).toContain("--ok");
    expect(forge(ref, "evaluate", "--ok").code).toBe(0);
    expect(forge(ref, "merge").code).toBe(0);
    expect(getIntent(home, P, ref).stage).toMatchObject({ id: "closing", state: "done" });
    expect(readFileSync(join(folder, "base.txt"), "utf8")).toBe("base");
    const { data } = JSON.parse(forge(ref, "log", "--json").out);
    expect(data.summary.turns).toBeGreaterThan(0);
    /* done: there is nothing to cancel, and it can be deleted */
    expect(() => cancelIntent(home, P, ref, ui)).toThrow("is done");
    expect(deleteIntent(home, P, ref).refs).toEqual([ref]);
  }, 40_000);

  test("a correction that changes nothing never goes in as done: the user reads why and decides", async () => {
    repoWithCode();
    const words = "It is already so: the total is right.";
    plays({ tests: [RED], code: [SUM, { say: words }, { say: words }, { say: words }] });
    const ref = planned(ONE);
    await start(ref, { commands: same });
    const wrong = [
      { id: "C1", ok: false, note: "The name is cut" },
      { id: "C2", ok: true, note: "" },
    ];
    const i = await evaluate(ref, wrong);
    expect(i.stage).toMatchObject({ id: "construction", state: "blocked" });
    expect(unit(ref, "fix-1")).toMatchObject({ state: "blocked", block: { why: "nothing", detail: words } });
    await expect(startBuild(home, P, ref, { accept: true }, agent)).rejects.toThrow("only the user");
    expect((await start(ref, { accept: true })).stage).toMatchObject({ id: "closing", waitingFor: "evaluation" });
    expect(unit(ref, "fix-1").state).toBe("done");
  });

  test("an intent that depends on another waits for its merge, and starts from its code", async () => {
    repoWithCode();
    plays({
      tests: [RED, { files: { "more.test.sh": "grep -q 4 more.txt" } }],
      code: [SUM, { files: { "more.txt": "4" } }],
    });
    const a = planned(ONE);
    await start(a, { commands: same });
    await evaluate(a);
    const input = { idea: "Later", profile: "feature", type: "feat", depends_on: [a] };
    const early = createIntent(home, P, input, ui).intent.ref;
    expect(unmet(getIntent(home, P, early)).map((d) => d.ref)).toEqual([a]);
    await mergeBuild(home, P, a, {}, ui);
    expect(unmet(getIntent(home, P, early))).toEqual([]);
    const b = planned(units({ key: "base", criteria: ["C1", "C2"], repos: [P] }), undefined, [a]);
    expect(unmet(getIntent(home, P, b))).toEqual([]);
    expect((await start(b)).stage.id).toBe("closing");
    const { base } = unit(b, "base").parts[0]!;
    expect(git(code, "show", `${base}:sum.txt`)).toBe("3");
  });

  test("MCP: what the user said of each criterion, the merge and the log", async () => {
    repoWithCode();
    plays({ tests: [RED], code: [SUM] });
    const ref = planned(ONE);
    await start(ref, { commands: same });
    const tool = TOOLS.find((x) => x.name === "build_intent")!;
    const call = (args: object) => tool.run(home, { intent: ref, project: P, ...args }, agent) as Promise<any>;
    const { construction } = await call({});
    const { head } = construction.closing;
    await expect(call({ action: "merge" })).rejects.toThrow("after the user evaluates");
    await expect(call({ action: "evaluate", criteria: all(), head: "old" })).rejects.toThrow();
    await expect(call({ action: "evaluate", criteria: all().slice(1), head })).rejects.toThrow();
    expect((await call({ action: "evaluate", criteria: all(), head })).stage.waiting_for ?? "merge").toBe("merge");
    await call({ action: "merge", merge_mode: "local" });
    expect(getIntent(home, P, ref).stage.state).toBe("done");
    const log = await call({ action: "log", unit: CLOSING });
    expect(log.events.at(-1)).toMatchObject({ kind: "state", state: "done" });
    expect((await call({ action: "log", after: log.events.at(-1).n })).events).toEqual([]);
  });

  test("a work unit written before one could be in several repos goes on", async () => {
    repoWithCode();
    plays({ tests: [RED], code: [{ fail: "limit" }, SUM] });
    const ref = planned(ONE);
    await start(ref, { commands: same });
    expect(unit(ref, "base").state).toBe("blocked");
    const file = join(home, "projects", P, "work", ref, "units", "base.yaml");
    const old = Bun.YAML.parse(readFileSync(file, "utf8")) as Record<string, any>;
    const { base, tests, locked, head, merged } = old.parts[0];
    delete old.parts;
    writeFileSync(file, Bun.YAML.stringify({ ...old, base, tests, locked, head, merged }, null, 2));
    const i = await start(ref);
    expect(i.stage).toMatchObject({ id: "closing", waitingFor: "evaluation" });
    expect(unit(ref, "base").parts).toHaveLength(1);
  });

  test("the first install of a new repo writes its lock file, which goes in with the first unit", async () => {
    const prepare = sh("echo '{}' > package-lock.json; echo x > other.tmp");
    plays({ code: [{ ...BASE, files: { ...BASE.files, "package.json": "{}" } }] });
    const ref = planned(ONE);
    await start(ref);
    await start(ref, { commands: { ...same, prepare } });
    const files = git(folder, "ls-tree", "-r", "--name-only", unit(ref, "base").head!);
    expect(files).toContain("package-lock.json");
    expect(files).not.toContain("other.tmp");
  });
});

describe("on GitHub and GitLab, by the user's own gh and glab", () => {
  /* keeps the request in a file; `up`: where the repo is */
  const tool = (name: string) => {
    writeFileSync(
      join(bin, name),
      `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const a = process.argv.slice(2);
const root = ${JSON.stringify(root)};
appendFileSync(root + "/host.jsonl", JSON.stringify(a) + "\\n");
const file = root + "/request";
const git = (...x) => Bun.spawnSync(["git", ...x]).stdout.toString().trim();
if (a[0] === "auth") process.exit(0);
if (a[1] === "create" && a[0] === "repo") {
  if (existsSync(root + "/refuse")) { console.error("name already exists"); process.exit(1); }
  git("init", "-q", "--bare", "-b", "main", root + "/up.git");
  git("remote", "add", "origin", "https://${name === "gh" ? "github" : "gitlab"}.com/me/" + a[2] + ".git");
  process.exit(0);
}
if (a[1] === "create") { writeFileSync(file, "open"); console.log("https://${name === "gh" ? "github.com/me/app/pull" : "gitlab.com/me/app/-/merge_requests"}/7"); process.exit(0); }
if (a[1] === "view") {
  if (!existsSync(file)) process.exit(1);
  const s = readFileSync(file, "utf8");
  console.log(JSON.stringify(${name === "gh" ? "{ url: 'https://github.com/me/app/pull/7', state: s.toUpperCase() }" : "{ web_url: 'https://gitlab.com/me/app/-/merge_requests/7', state: s === 'open' ? 'opened' : s }"}));
  process.exit(0);
}
if (a[1] === "merge") {
  const up = root + "/up.git";
  const branch = git("-C", up, "for-each-ref", "--format=%(refname:short)", "refs/heads/feat");
  git("-C", up, "update-ref", "refs/heads/main", branch);
  writeFileSync(file, "merged");
}
`,
    );
    chmodSync(join(bin, name), 0o755);
    /* the address is of the site, and git goes to the folder */
    writeFileSync(
      join(root, ".gitconfig"),
      `${USER}[url "${root.replaceAll("\\", "/")}/up.git"]\n\tinsteadOf = https://${name === "gh" ? "github" : "gitlab"}.com/me/app.git\n\tinsteadOf = https://${name === "gh" ? "github" : "gitlab"}.com/me/${P}.git\n`,
    );
  };
  const asked = () =>
    readFileSync(join(root, "host.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as string[]);

  test("a private repo only when the user asks for it; one that fails leaves the local one, and goes on without it", async () => {
    tool("gh");
    writeFileSync(join(root, "refuse"), "");
    plays({ code: [BASE] });
    expect(() =>
      proposePlan(
        home,
        P,
        planned(ONE),
        { units: ONE, repos: [{ name: P, folder: ".", host: "github" }], base: 1, spec: 1 },
        agent,
      ),
    ).toThrow("only the user");
    const ref = planned(ONE);
    const there = [{ name: P, folder: ".", host: "github" }];
    await expect(startBuild(home, P, ref, { repos: there }, agent)).rejects.toThrow("only the user");
    await expect(startBuild(home, P, ref, { repos: there }, ui)).rejects.toThrow("name already exists");
    expect(readSettings(home, P).repos).toMatchObject([{ name: P, remote: "" }]);
    expect(calls()).toHaveLength(0);
    rmSync(join(root, "refuse"));
    await start(ref, { repos: there });
    expect(asked().find((a) => a[0] === "repo")).toContain("--private");
    /* its key stays the one it was born with */
    expect(readSettings(home, P).repos[0]).toMatchObject({
      key: `local/${P}/${P}`,
      remote: expect.stringContaining("github.com/me/"),
    });
    expect(git(join(root, "up.git"), "log", "--format=%s", "main")).toBe("chore: start app");
  });

  for (const [name, host] of [
    ["gh", "github"],
    ["glab", "gitlab"],
  ] as const)
    test(`the merge on ${host}: opened, merged there, and known here`, async () => {
      repoWithCode();
      tool(name);
      git(root, "init", "-q", "--bare", "-b", "main", join(root, "up.git"));
      git(code, "remote", "add", "origin", `https://${host}.com/me/app.git`);
      git(code, "push", "-q", "origin", "main");
      plays({ tests: [RED], code: [SUM] });
      const ref = planned(ONE);
      await start(ref, { commands: same });
      await evaluate(ref);
      expect((await buildView(home, P, ref)).closing.ways[0]!.modes).toEqual(["mr", "local"]);
      let i = await mergeBuild(home, P, ref, {}, ui);
      expect(i.stage).toMatchObject({ state: "waiting", waitingFor: "merge" });
      expect(closing(ref).merges).toMatchObject([{ mode: "mr", state: "open", url: expect.stringContaining("/7") }]);
      expect((await refreshBuild(home, P, ref, ui)).stage.state).toBe("waiting");
      i = await mergeBuild(home, P, ref, {}, ui);
      expect(i.stage.state).toBe("done");
      expect(git(code, "show", "origin/main:sum.txt")).toBe("3");
      /* the user's own branch is theirs to update */
      expect(existsSync(join(code, "sum.txt"))).toBe(false);
    });
});
