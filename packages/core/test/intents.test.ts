/* Intents, part 1: creating, listing and canceling, through the core, the CLI and the API (Spec C1-C5, C10, C13, C15). */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cancelIntent,
  createIntent,
  decide,
  findIntent,
  getIntent,
  intentHistory,
  intentOfTask,
  isStalled,
  listIntents,
  proposeProfile,
  reopenIntent,
  titleFrom,
} from "../src/flow/intents.ts";
import { withLock } from "../src/flow/lock.ts";
import { nextStep } from "../src/flow/next.ts";
import { readActivity } from "../src/projects/activity.ts";
import { homeSignature } from "../src/projects/home.ts";
import { ProjectError } from "../src/projects/projects.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { createTask, deleteTask } from "../src/projects/tasks.ts";
import { startUi } from "../src/ui-server/server.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const by = { via: "test" };
let home: string;
let folder: string;

function fresh() {
  home = mkdtempSync(join(tmpdir(), "forge-intents-"));
  folder = mkdtempSync(join(tmpdir(), "forge-folder-"));
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeSettings(home, "finannze", { folder });
}
const clean = () => {
  rmSync(home, { recursive: true, force: true });
  rmSync(folder, { recursive: true, force: true });
};
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ProjectError) return e.code;
    throw e;
  }
  return null;
};
const idea = (title: string) => createIntent(home, "finannze", { title }, by).intent;
const fileOf = (ref: string) => join(home, "projects", "finannze", "work", ref, "intent.yaml");

describe("core", () => {
  beforeEach(() => {
    if (home) clean();
    fresh();
  });
  afterAll(clean);

  test("an idea becomes an intent with a number, its origin and a pending first stage", () => {
    const { intent, existing } = createIntent(home, "finannze", { title: " Monthly  view ", idea: "See months" }, by);
    expect(existing).toBe(false);
    expect(intent).toMatchObject({
      id: "0001",
      ref: "0001-monthly-view",
      title: "Monthly view",
      origin: { kind: "idea", text: "See months" },
      profile: null,
      status: "active",
      needsYou: false,
      stage: { id: "triage", state: "pending", available: true },
      last: { via: "test" },
    });
    expect(getIntent(home, "finannze", "1")).toEqual(intent);
    expect(getIntent(home, "finannze", "0001-monthly-view")).toEqual(intent);
  });

  test("an idea needs only its description: the title comes from it", () => {
    const from = (text: string) => createIntent(home, "finannze", { idea: text }, by).intent;
    expect(from("O cliente não vê os lançamentos do mês. Ele liga para perguntar.")).toMatchObject({
      title: "O cliente não vê os lançamentos do mês",
      slug: "o-cliente-nao-ve-os-lancamentos-do-mes",
    });
    expect(titleFrom("\n---\n## **Export** to `CSV`:\nmore")).toBe("Export to CSV");
    expect(titleFrom("- [ ] see [the docs](http://x.y) v1.2 now")).toBe("see the docs v1.2 now");
    expect(titleFrom("---")).toBe("Idea");
    const long = titleFrom("word ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long).toEndWith("word…");
    expect(code(() => createIntent(home, "finannze", { idea: "  " }, by))).toBe("invalid");
  });

  test("a profile confirmed in the conversation closes the triage", () => {
    const { intent } = createIntent(home, "finannze", { title: "x", profile: "feature", type: "feat" }, by);
    expect(intent.stage).toMatchObject({ id: "interview", state: "pending", available: false });
    expect(intent.decisions[0]).toMatchObject({ what: "triage", verdict: "approved", via: "test" });
    /* the other profiles are recorded and stop there (C24) */
    const bug = createIntent(home, "finannze", { title: "y", profile: "bugfix", type: "fix" }, by).intent;
    expect(bug.stage).toMatchObject({ id: "interview", state: "pending", available: false });
    expect(code(() => createIntent(home, "finannze", { title: "z", profile: "feature" }, by))).toBe("invalid");
    expect(code(() => createIntent(home, "finannze", { title: "z", profile: "huge", type: "feat" }, by))).toBe(
      "invalid",
    );
  });

  test("a project without a folder here is refused and nothing is created", () => {
    expect(code(() => createIntent(home, "spanish-b2", { title: "x" }, by))).toBe("invalid");
    expect(existsSync(join(home, "projects", "spanish-b2", "work"))).toBe(false);
    writeSettings(home, "finannze", { folder: "" });
    expect(code(() => idea("x"))).toBe("invalid");
  });

  test("a task starts one intent at a time", () => {
    const task = createTask(home, "finannze", { title: "Export to CSV" });
    const first = createIntent(home, "finannze", { task: task.id }, by);
    expect(first.intent).toMatchObject({ title: "Export to CSV", origin: { kind: "task", task: task.id } });
    expect(createIntent(home, "finannze", { task: task.id }, by)).toEqual({ intent: first.intent, existing: true });
    expect(intentOfTask(home, "finannze", task.id)?.ref).toBe(first.intent.ref);
    /* canceled: the task can start another, and then the first cannot come back */
    cancelIntent(home, "finannze", "1", by);
    const second = createIntent(home, "finannze", { task: task.id }, by);
    expect(second).toMatchObject({ existing: false, intent: { id: "0002" } });
    expect(intentOfTask(home, "finannze", task.id)?.id).toBe("0002");
    expect(code(() => reopenIntent(home, "finannze", "1", by))).toBe("exists");
    /* the task goes, the intent keeps its title */
    deleteTask(home, "finannze", task.id);
    expect(getIntent(home, "finannze", "2").origin).toMatchObject({ title: "Export to CSV" });
    expect(code(() => createIntent(home, "finannze", { task: "tnope1" }, by))).toBe("not-found");
    expect(code(() => createIntent(home, "_general", { task: task.id }, by))).toBe("invalid");
  });

  test("canceling keeps the intent, its number and its stage", () => {
    idea("one");
    const c = cancelIntent(home, "finannze", "1", by);
    expect(c.status).toBe("canceled");
    expect(code(() => cancelIntent(home, "finannze", "1", by))).toBe("invalid");
    expect(idea("two").id).toBe("0002");
    expect(reopenIntent(home, "finannze", "1", by)).toMatchObject({ status: "active", stage: { id: "triage" } });
    expect(intentHistory(home, "finannze", "1").map((e) => e.kind)).toEqual([
      "intent.reopened",
      "intent.canceled",
      "intent.created",
    ]);
    expect(readActivity(home, "finannze", 1)[0]!.ref).toMatchObject({ intent: "0001-one", title: "one", via: "test" });
  });

  test("triage: an agent starts it, suggests, and only the user's answer closes it", () => {
    const i = idea("Export CSV");
    const agent = { via: "some-agent" };
    const first = nextStep(home, "finannze", i.ref, agent);
    expect(first).toMatchObject({ action: "work", deliver: { tool: "propose_profile" }, read: { folder } });
    expect(first.instructions).toContain("too large for one intent");
    expect(first.intent).toMatchObject({ stage: { state: "running" }, last: { via: "some-agent" } });
    expect(nextStep(home, "finannze", i.ref, agent).action).toBe("work"); // asking again is safe

    const suggestion = { profile: "express", type: "feat", title: "Export the month", reason: "Small\nand clear" };
    const waiting = proposeProfile(home, "finannze", i.ref, suggestion, agent);
    expect(waiting).toMatchObject({
      title: "Export CSV",
      profile: null,
      needsYou: true,
      stage: { state: "waiting", waitingFor: "profile" },
      proposal: { profile: "express", title: "Export the month", reason: "Small and clear", via: "some-agent" },
    });
    /* waiting: exactly that, and nothing changes (C21) */
    const again = nextStep(home, "finannze", i.ref, { via: "other-agent" });
    expect(again).toMatchObject({ action: "ask_the_user", read: { proposal: { profile: "express" } } });
    expect(again.intent.stage.state).toBe("waiting");
    expect(again.intent.last.via).toBe("some-agent");

    /* the decision says what the user saw, whatever is proposed meanwhile */
    expect(code(() => decide(home, "finannze", i.ref, { what: "triage" }, by))).toBe("invalid");
    expect(code(() => decide(home, "finannze", i.ref, { what: "prd", profile: "feature", type: "feat" }, by))).toBe(
      "invalid",
    );
    const done = decide(
      home,
      "finannze",
      i.ref,
      { what: "triage", profile: "feature", type: "feat", title: "Export the month" },
      { via: "ui" },
    );
    expect(done).toMatchObject({
      ref: "0001-export-csv",
      title: "Export the month",
      profile: "feature",
      type: "feat",
      needsYou: false,
      stage: { id: "interview", state: "pending", available: false },
      decisions: [{ what: "triage", verdict: "approved", via: "ui" }],
    });
    expect(code(() => proposeProfile(home, "finannze", i.ref, suggestion, agent))).toBe("invalid");
    expect(code(() => decide(home, "finannze", i.ref, { what: "triage", profile: "feature", type: "feat" }, by))).toBe(
      "invalid",
    );
    /* the interview does not run in this version: it is said, and not marked as running */
    const after = nextStep(home, "finannze", i.ref, agent);
    expect(after).toMatchObject({ action: "stop", intent: { stage: { id: "interview", state: "pending" } } });
    /* three entries, whatever the time between them; sorted, because a machine's clock can step back */
    expect(
      intentHistory(home, "finannze", i.ref)
        .map((e) => `${e.kind} ${e.to ?? ""}`.trim())
        .sort(),
    ).toEqual(["intent.created", "intent.profile feature · feat", "intent.proposed express · feat"]);
  });

  test("another profile is recorded and stops there", () => {
    const i = idea("x");
    decide(home, "finannze", i.ref, { what: "triage", profile: "bugfix", type: "fix" }, by);
    const step = nextStep(home, "finannze", i.ref, by);
    expect(step.action).toBe("stop");
    expect(step.instructions).toContain("bugfix");
  });

  test("the next step hands over the whole task, and stops on a canceled or broken intent", () => {
    const task = createTask(home, "finannze", { title: "Export", body: "The whole month" });
    const { intent } = createIntent(home, "finannze", { task: task.id }, by);
    expect(nextStep(home, "finannze", intent.ref, by).read).toMatchObject({
      origin: { kind: "task", title: "Export", description: "The whole month", comments: [] },
    });
    deleteTask(home, "finannze", task.id);
    expect(JSON.stringify(nextStep(home, "finannze", intent.ref, by).read)).toContain("no longer exists");
    cancelIntent(home, "finannze", intent.ref, by);
    const file = readFileSync(fileOf(intent.ref), "utf8");
    expect(nextStep(home, "finannze", intent.ref, by).action).toBe("stop");
    expect(readFileSync(fileOf(intent.ref), "utf8")).toBe(file);
    expect(
      code(() => proposeProfile(home, "finannze", intent.ref, { profile: "feature", type: "feat", reason: "r" }, by)),
    ).toBe("invalid");
    writeFileSync(fileOf(intent.ref), "schema: 1\n");
    expect(code(() => nextStep(home, "finannze", intent.ref, by))).toBe("invalid");
  });

  test("an agent quiet for 15 minutes may have stopped; one that waits for the user has not", () => {
    const i = idea("x");
    const min = 60_000;
    expect(isStalled(i, Date.now() + 60 * min)).toBe(false);
    const running = nextStep(home, "finannze", i.ref, by).intent;
    const at = Date.parse(running.last.at);
    expect(isStalled(running, at + 14 * min)).toBe(false);
    expect(isStalled(running, at + 15 * min)).toBe(true);
    /* the agent comes back: the sign is new, and the notice goes away */
    const file = readFileSync(fileOf(i.ref), "utf8");
    const last = file.lastIndexOf("last:");
    writeFileSync(
      fileOf(i.ref),
      file.slice(0, last) + file.slice(last).replace(/at: .*/, "at: 2026-01-01T00:00:00-03:00"),
    );
    expect(isStalled(getIntent(home, "finannze", i.ref), Date.now())).toBe(true);
    const back = nextStep(home, "finannze", i.ref, { via: "other-agent" }).intent;
    expect(back.last.via).toBe("other-agent");
    expect(isStalled(back, Date.now())).toBe(false);
    const waiting = proposeProfile(home, "finannze", i.ref, { profile: "feature", type: "feat", reason: "r" }, by);
    expect(isStalled(waiting, at + 60 * min)).toBe(false);
  });

  test("the ones waiting for the user come first", () => {
    idea("one");
    idea("two");
    const f = fileOf("0001-one");
    const y = Bun.YAML.parse(readFileSync(f, "utf8")) as { stages: { triage: unknown } };
    y.stages.triage = { state: "waiting", at: null, waiting_for: "profile" };
    writeFileSync(f, Bun.YAML.stringify(y, null, 2));
    const list = listIntents(home, "finannze");
    expect(list.map((i) => [i.id, i.needsYou])).toEqual([
      ["0001", true],
      ["0002", false],
    ]);
    expect(list[0]!.stage.waitingFor).toBe("profile");
  });

  test("a broken file is reported and the others still show", () => {
    idea("one");
    idea("two");
    writeFileSync(fileOf("0001-one"), "schema: 1\ntitle: [");
    const bad = listIntents(home, "finannze").find((i) => i.id === "0001")!;
    expect(bad.invalid).toContain("YAML");
    expect(listIntents(home, "finannze")).toHaveLength(2);
    expect(code(() => cancelIntent(home, "finannze", "1", by))).toBe("invalid");
    writeFileSync(fileOf("0001-one"), "schema: 9\n");
    expect(getIntent(home, "finannze", "1").invalid).toContain("newer");
  });

  test("an incomplete file is reported too, whatever is missing", () => {
    idea("one");
    idea("two");
    const f = fileOf("0001-one");
    const whole = readFileSync(f, "utf8");
    for (const k of ["last", "created", "origin", "stages", "title", "schema"]) {
      const y = Bun.YAML.parse(whole) as Record<string, unknown>;
      delete y[k];
      writeFileSync(f, Bun.YAML.stringify(y, null, 2));
      const list = listIntents(home, "finannze");
      expect(list.map((i) => !!i.invalid).sort()).toEqual([false, true]);
    }
    const y = Bun.YAML.parse(whole) as Record<string, unknown>;
    writeFileSync(f, Bun.YAML.stringify({ ...y, origin: { kind: "task" } }, null, 2));
    expect(getIntent(home, "finannze", "1").invalid).toContain("origin");
  });

  test("any text survives the file", () => {
    const titles = [
      "123",
      "true",
      "null",
      "1.0",
      "2026-12-22",
      "a: b # c",
      "- x",
      "'q\" \\",
      "Lançamentos ção",
      "~",
      "@a",
      "日本",
    ];
    const text = "---\n  indented\n\n```ts\nconst a = 1; # no\n```\n- [ ] ação\n\ttab: |\n---\nend";
    for (const title of titles) {
      const made = createIntent(home, "finannze", { title, idea: text }, by).intent;
      expect(getIntent(home, "finannze", made.ref)).toEqual(made);
      expect(made).toMatchObject({ title, origin: { kind: "idea", text } });
    }
  });

  test("the same number from two machines needs the full name", () => {
    idea("one");
    cpSync(join(fileOf("0001-one"), ".."), join(home, "projects", "finannze", "work", "0001-other"), {
      recursive: true,
    });
    expect(code(() => getIntent(home, "finannze", "0001"))).toBe("invalid");
    expect(getIntent(home, "finannze", "0001-other").ref).toBe("0001-other");
    expect(code(() => getIntent(home, "finannze", "../0001-one"))).toBe("not-found");
    expect(findIntent(home, "0001-one")).toEqual({ project: "finannze", ref: "0001-one" });
  });

  test("the live signature sees an intent change", () => {
    const before = homeSignature(home);
    idea("one");
    expect(homeSignature(home)).not.toBe(before);
  });

  test("a lock left by a dead process is taken over", () => {
    const dir = join(home, "local", "locks");
    mkdirSync(dir, { recursive: true });
    const dead = Bun.spawnSync(["true"]).pid;
    writeFileSync(join(dir, "x.lock"), String(dead));
    expect(withLock(home, "x", () => 42)).toBe(42);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("processes creating at once never share a number", async () => {
    const procs = Array.from({ length: 6 }, (_, i) =>
      Bun.spawn(["bun", CLI, "intent", "create", "--project", "finannze", "--title", `n ${i}`, "--json"], {
        env: { ...process.env, FORGE_HOME: home },
        stdout: "pipe",
      }),
    );
    const out = await Promise.all(procs.map((p) => new Response(p.stdout).json()));
    expect(out.map((o) => o.data.intent.id).sort()).toEqual(["0001", "0002", "0003", "0004", "0005", "0006"]);
  });
});

describe("CLI", () => {
  beforeAll(fresh);
  afterAll(clean);
  const cli = (args: string[], stdin?: string) => {
    const r = Bun.spawnSync(["bun", CLI, ...args], {
      env: { ...process.env, FORGE_HOME: home },
      stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    });
    return { exit: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  test("create, show, status, cancel, reopen", () => {
    const made = cli(
      ["intent", "create", "--project", "finannze", "--title", "CSV", "--idea-file", "-", "--json"],
      "details",
    );
    expect(JSON.parse(made.out).data.intent).toMatchObject({ id: "0001", origin: { text: "details" } });
    expect(cli(["intent", "show", "1"]).out).toContain("Triage");
    expect(cli(["status"]).out).toContain("0001  CSV");
    expect(cli(["intent", "cancel", "0001"]).exit).toBe(0);
    expect(cli(["status"]).out).toContain("no intents");
    expect(cli(["status", "--all"]).out).toContain("canceled");
    expect(JSON.parse(cli(["intent", "reopen", "1", "--json"]).out).data.intent.status).toBe("active");
  });
  test("exit codes", () => {
    expect(cli(["intent", "show", "99"]).exit).toBe(2);
    expect(cli(["intent", "create", "--title", "x"]).exit).toBe(2);
    expect(cli(["intent", "create", "--project", "spanish-b2", "--title", "x"]).exit).toBe(1);
    expect(cli(["intent", "nope"]).exit).toBe(2);
    expect(cli(["status", "--nope"]).exit).toBe(2);
    expect(JSON.parse(cli(["intent", "show", "99", "--json"]).out)).toMatchObject({ ok: false });
  });
});

describe("API", () => {
  let server: ReturnType<typeof startUi>;
  beforeAll(() => {
    fresh();
    server = startUi(home, 0);
  });
  afterAll(() => {
    server.stop(true);
    clean();
  });
  const api = async (path: string, method = "GET", body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${server.port}/api${path}`, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: await r.json() };
  };
  test("create, read, list across projects, cancel", async () => {
    const made = await api("/projects/finannze/intents", "POST", { title: "CSV" });
    expect(made.body.data.intent).toMatchObject({ id: "0001", last: { via: "ui" } });
    const one = await api("/projects/finannze/intents/0001-csv");
    expect(one.body.data.history[0].kind).toBe("intent.created");
    expect((await api("/projects/finannze/intents")).body.data).toHaveLength(1);
    expect((await api("/home/intents")).body.data[0].project).toBe("finannze");
    expect((await api("/projects/finannze/intents/1/cancel", "POST")).body.data.status).toBe("canceled");
    expect((await api("/projects/finannze/intents/1/cancel", "POST")).status).toBe(400);
    expect((await api("/projects/finannze/intents/7")).status).toBe(404);
    expect((await api("/projects/spanish-b2/intents", "POST", { title: "x" })).status).toBe(400);
  });
});
