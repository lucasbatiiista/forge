/* Codex inside the page (D217), against a fake `codex app-server` that plays the part its message asks for. What the
   real one does with these settings was tried by hand (Codex 0.179). */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentRun } from "../src/flow/agents.ts";
import { createIntent, proposeProfile, startStage } from "../src/flow/intents.ts";
import { andGoOn, liveItems, liveView, savedRun, startLive, stopLive } from "../src/flow/live.ts";
import { decideOn } from "../src/flow/split.ts";
import { readFile } from "../src/mcp/files.ts";
import { writeSettings } from "../src/projects/settings.ts";

const root = mkdtempSync(join(tmpdir(), "forge-codex-"));
const home = join(root, "home");
const bin = join(root, "bin");
const work = join(root, "work");
const calls = join(root, "calls.jsonl");
const P = "finannze";
const { PATH, HOME } = process.env;
const FLAGS = ["FAKE_LOGIN", "FAKE_LOST", "FAKE_LOOSE"];

const FAKE = `#!${process.execPath}
import { appendFileSync } from "node:fs";
if (process.argv[2] !== "app-server") process.exit(0);
const T = "thread-1";
const out = (m) => console.log(JSON.stringify(m));
const tell = (method, params) => out({ method, params: { threadId: T, ...params } });
const item = (method, x) => tell("item/" + method, { item: x });
let over = () => {};
const play = async (text) => {
  if (text.includes("WAIT")) return new Promise((r) => (over = () => r({ status: "interrupted" })));
  if (text.includes("BROKEN")) return { status: "failed", error: { message: "no quota", codexErrorInfo: "usageLimitExceeded" } };
  if (text.includes("EXPIRED")) return { status: "failed", error: { message: "401", codexErrorInfo: "unauthorized" } };
  if (text.includes("SHELL")) item("completed", { type: "commandExecution", id: "x", status: "completed", command: "ls" });
  if (text.includes("APP")) item("completed", { type: "mcpToolCall", id: "x", server: "mail", tool: "send", status: "completed" });
  if (text.includes("PATCH")) item("completed", { type: "fileChange", id: "x", status: "declined", changes: [] });
  const call = { type: "mcpToolCall", id: "1", server: "forge_page", tool: "read_file", arguments: { path: "a.md" } };
  item("started", { ...call, status: "inProgress" });
  item("completed", { ...call, status: "completed" });
  out({ method: "item/completed", params: { threadId: "another", item: { type: "agentMessage", text: "not mine" } } });
  item("started", { type: "agentMessage", id: "2", text: "" });
  tell("item/agentMessage/delta", { delta: "hel" });
  item("completed", { type: "agentMessage", id: "2", text: "hello" });
  return { status: "completed" };
};
process.stdin.on("end", () => process.exit(0));
for await (const l of console) {
  const m = JSON.parse(l);
  appendFileSync(${JSON.stringify(calls)}, l + "\\n");
  const ok = (result) => out({ id: m.id, result });
  const no = (message) => out({ id: m.id, error: { code: -32600, message } });
  if (m.method === "account/read")
    ok(process.env.FAKE_LOGIN ? { account: null, requiresOpenaiAuth: true } : { account: { type: "chatgpt" }, requiresOpenaiAuth: true });
  else if (m.method === "account/rateLimits/read")
    ok({ rateLimits: { primary: { usedPercent: 12.4, windowDurationMins: 10080 }, secondary: { usedPercent: 40, windowDurationMins: 300 } } });
  else if (m.method === "config/read") ok({ config: { mcp_servers: { forge: { command: "x" }, "a.b": { command: "y" } } } });
  else if (m.method === "thread/resume" && process.env.FAKE_LOST) no("no rollout found for thread id x");
  else if (m.method === "thread/start" || m.method === "thread/resume")
    ok({ thread: { id: T }, approvalPolicy: "never", sandbox: { type: process.env.FAKE_LOOSE ? "dangerFullAccess" : "readOnly" } });
  else if (m.method === "turn/start") {
    ok({ turn: { id: "turn-1" } });
    tell("turn/started", { turn: { id: "turn-1" } });
    void play(m.params.input[0].text).then((turn) => tell("turn/completed", { turn: { id: "turn-1", ...turn } }));
  } else if (m.method === "turn/interrupt") { ok({}); over(); }
  else if (m.id !== undefined) ok({});
}
`;

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const d of [bin, work, join(root, ".codex")]) mkdirSync(d, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeFileSync(join(bin, "codex"), FAKE);
  chmodSync(join(bin, "codex"), 0o755);
  writeFileSync(join(root, ".codex", "config.toml"), '[mcp_servers.forge]\ncommand = "forge"\n');
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  process.env.HOME = root;
  for (const f of FLAGS) delete process.env[f];
  writeSettings(home, P, { folder: work });
});
afterAll(() => {
  process.env.PATH = PATH;
  process.env.HOME = HOME;
  for (const f of FLAGS) delete process.env[f];
  rmSync(root, { recursive: true, force: true });
});

const seen = () =>
  existsSync(calls)
    ? readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { method: string; params: any })
    : [];
const of = (method: string) => seen().find((c) => c.method === method)?.params;
const create = () => createIntent(home, P, { idea: "An idea" }, { via: "ui" }).intent.ref;
const rest = async (ref: string) => {
  for (let n = 0; n < 400; n++) {
    if (!["running", "stopping"].includes(liveView(home, P, ref).state)) return liveView(home, P, ref);
    await Bun.sleep(10);
  }
  throw new Error("still running");
};
const start = (ref: string, message?: string) =>
  startLive(home, P, ref, { agent: "codex", ...(message ? { message } : {}) });
const lastItem = (ref: string) => liveItems(home, P, ref).at(-1);

describe("a turn", () => {
  test("starts closed whatever the user's config says, tells what it does and goes on", async () => {
    const ref = create();
    start(ref);
    expect(await rest(ref)).toMatchObject({ state: "idle", apiKey: false, usage: { session: 40, week: 12 } });
    const opened = of("thread/start");
    expect(opened).toMatchObject({ cwd: work, sandbox: "read-only", approvalPolicy: "never" });
    expect(opened.config).toMatchObject({ web_search: "disabled", "features.shell_tool": false });
    const { forge_page, ...others } = opened.config.mcp_servers;
    expect(others).toEqual({ forge: { enabled: false }, "a.b": { enabled: false } });
    expect(forge_page).toMatchObject({ required: true, env: { FORGE_HOME: home } });
    expect(forge_page.args.at(-1).split(",")).toEqual(expect.arrayContaining(["next_step", "read_file", "list_files"]));
    expect(of("turn/start").input[0].text).toContain("next_step tool of the forge_page MCP server");
    expect(liveItems(home, P, ref)).toMatchObject([
      { kind: "tool", tool: "read", text: "a.md" },
      { kind: "text", text: "hello" },
    ]);
    writeFileSync(calls, "");
    start(ref, "and you?");
    await rest(ref);
    expect(of("thread/resume")).toMatchObject({ threadId: "thread-1", sandbox: "read-only" });
    expect(of("turn/start").input[0].text).toBe("and you?");
    const cmd = agentRun(home, P, ref, "codex").cmd;
    expect(cmd.slice(1, 3)).toEqual(["resume", "thread-1"]);
    expect(cmd[3]).toStartWith("You are in a terminal now");
  });

  test("it does not run when it was not accepted as read-only", async () => {
    process.env.FAKE_LOOSE = "1";
    const ref = create();
    start(ref);
    expect((await rest(ref)).state).toBe("failed");
    expect(of("turn/start")).toBeUndefined();
  });

  test("what got through ends the turn; what was refused does not", async () => {
    const ref = create();
    for (const part of ["SHELL", "APP"]) {
      start(ref, part);
      expect((await rest(ref)).state).toBe("failed");
      expect(lastItem(ref)!.detail).toBe("acted-alone");
    }
    start(ref, "PATCH");
    expect((await rest(ref)).state).toBe("idle");
  });

  test("stopping, a failure, no sign-in and a lost conversation", async () => {
    const ref = create();
    start(ref, "WAIT");
    await Bun.sleep(200);
    stopLive(home, P, ref);
    expect((await rest(ref)).state).toBe("stopped");
    expect(of("turn/interrupt")).toEqual({ threadId: "thread-1", turnId: "turn-1" });
    start(ref, "BROKEN");
    expect((await rest(ref)).state).toBe("failed");
    expect(lastItem(ref)!.detail).toBe("no quota");
    start(ref, "EXPIRED");
    await rest(ref);
    expect(lastItem(ref)!.detail).toBe("not-signed-in");
    process.env.FAKE_LOST = "1";
    start(ref, "again");
    expect((await rest(ref)).state).toBe("idle");
    expect(savedRun(home, P, ref)!.session).toBe("thread-1");
    process.env.FAKE_LOGIN = "1";
    const other = create();
    start(other);
    expect((await rest(other)).state).toBe("failed");
    expect(lastItem(other)!.detail).toBe("not-signed-in");
  });

  test("a turn after a decision on the page has no tools that decide", async () => {
    const ref = create();
    const agent = { via: "codex" };
    start(ref, "hi");
    startStage(home, P, ref, agent);
    proposeProfile(home, P, ref, { profile: "feature", type: "feat", reason: "x", large: true }, agent);
    await rest(ref);
    expect(of("thread/start").config.mcp_servers.forge_page.args.at(-1)).toContain("record_decision");
    writeFileSync(calls, "");
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "triage", verdict: "split" }, { via: "ui" }));
    await rest(ref);
    const tools = of("thread/resume").config.mcp_servers.forge_page.args.at(-1).split(",");
    expect(tools).toContain("next_step");
    for (const x of ["record_decision", "answer_questions"]) expect(tools).not.toContain(x);
  });
});

test("reading a file: only text, only in the project and not what git ignores", () => {
  writeFileSync(join(work, "a.md"), "one\ntwo\nthree");
  writeFileSync(join(work, ".env"), "SECRET=1");
  writeFileSync(join(work, ".gitignore"), ".env\n");
  writeFileSync(join(work, "b.bin"), "a\0b");
  Bun.spawnSync(["git", "init", "-q"], { cwd: work });
  expect(readFile(home, P, "a.md")).toMatchObject({ file: "a.md", lines: 3, text: "one\ntwo\nthree" });
  expect(readFile(home, P, join(work, "a.md"), 2, 1).text).toBe("two");
  expect(() => readFile(home, P, ".env")).toThrow("git ignores");
  expect(() => readFile(home, P, "b.bin")).toThrow("not text");
  expect(() => readFile(home, P, ".")).toThrow("not a file");
  for (const path of ["/etc/hostname", "../home/config.yaml", "nope"])
    expect(() => readFile(home, P, path)).toThrow("in the project");
});
