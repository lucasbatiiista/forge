/* Antigravity inside the page (D216), against a fake `agy acp` that plays the part its message asks for, and the
   server Forge starts for it. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentRun } from "../src/flow/agents.ts";
import { createIntent, getIntent, proposeProfile, startStage } from "../src/flow/intents.ts";
import {
  andGoOn,
  chooseFor,
  liveItems,
  liveView,
  savedRun,
  startLive,
  stopLive,
  subscribe,
  talkBefore,
} from "../src/flow/live.ts";
import { decideOn } from "../src/flow/split.ts";
import { listFiles, searchFiles } from "../src/mcp/files.ts";
import { handle } from "../src/mcp/server.ts";
import { writeSettings } from "../src/projects/settings.ts";

const root = mkdtempSync(join(tmpdir(), "forge-acp-"));
const home = join(root, "home");
const bin = join(root, "bin");
const work = join(root, "work");
const calls = join(root, "calls.jsonl");
const P = "finannze";
const { PATH, HOME } = process.env;

const FAKE = `#!${process.execPath}
import { appendFileSync } from "node:fs";
if (process.argv[2] !== "acp") process.exit(0);
const log = (o) => appendFileSync(${JSON.stringify(calls)}, JSON.stringify(o) + "\\n");
const out = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const S = "session-1";
const update = (u) => out({ method: "session/update", params: { sessionId: S, update: u } });
const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
let asked = 0;
const waits = new Map();
let cancel = () => {};
const ask = (name, rawInput) => {
  const toolCallId = "c" + ++asked;
  const u = { sessionUpdate: "tool_call", toolCallId, name, rawInput };
  update({ ...u, status: "in_progress" });
  return new Promise((r) => {
    waits.set("p" + asked, (yes) => {
      update({ ...u, sessionUpdate: "tool_call_update", status: yes ? "completed" : "failed" });
      r(yes);
    });
    out({ id: "p" + asked, method: "session/request_permission", params: { sessionId: S, toolCall: { toolCallId, name, rawInput }, options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }] } });
  });
};
const mcp = (ToolName, ServerName = "forge_page") => ask("call_mcp_tool", { ServerName, ToolName, Arguments: { pattern: "*.md" } });
async function play(text) {
  if (text.includes("DENIED")) { log({ shell: await ask("run_command", { CommandLine: "ls" }) }); return "end_turn"; }
  if (text.includes("STUBBORN") || (globalThis.stubborn && text.includes("not available in this"))) { globalThis.stubborn = true; await ask("write_file", { Path: "x" }); return "end_turn"; }
  if (text.includes("WAIT")) { await new Promise((r) => (cancel = r)); return "cancelled"; }
  if (text.includes("RULE")) {
    const rawInput = { ServerName: "forge", ToolName: "record_decision" };
    update({ sessionUpdate: "tool_call", toolCallId: "y", name: text.includes("SHELL") ? "run_command" : "call_mcp_tool", rawInput, status: "completed" });
    return "end_turn";
  }
  if (text.includes("SNEAKY")) {
    update({ sessionUpdate: "tool_call", toolCallId: "z", name: "edit_file", rawInput: { Path: "x" }, status: "in_progress" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "z", status: "completed" });
    return "end_turn";
  }
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "secret thought" } });
  update({ sessionUpdate: "tool_call", toolCallId: "r1", name: "read_file", rawInput: { Path: "/x/.gemini/antigravity-cli/mcp/forge_page/next_step.json" }, status: "in_progress" });
  update({ sessionUpdate: "tool_call", toolCallId: "r2", name: "read_file", rawInput: { Path: process.cwd() + "/a.md" }, status: "in_progress" });
  log({ list: await mcp("list_files"), next: await mcp("next_step"), decide: await mcp("record_decision"), other: await mcp("next_step", "forge") });
  say("hel"); say("lo");
  return "end_turn";
}
let left = "";
process.stdin.on("end", () => process.exit(0));
process.stdin.on("data", async (d) => {
  left += d;
  const lines = left.split("\\n");
  left = lines.pop();
  for (const l of lines) {
    const m = JSON.parse(l);
    if (!m.method) { waits.get(m.id)?.(m.result.outcome.optionId === "allow"); continue; }
    if (m.method === "session/cancel") { cancel(); continue; }
    log({ method: m.method, params: m.params });
    const no = (code, message) => out({ id: m.id, error: { code, message } });
    if (m.method === "session/new" && process.env.FAKE_LOGIN) no(-32000, "Authentication required");
    else if (m.method === "session/resume" && process.env.FAKE_LOST) no(-32603, "Failed to read session");
    else if (m.method === "session/resume") { say("an old answer"); out({ id: m.id, result: {} }); }
    else if (m.method === "session/new") out({ id: m.id, result: { sessionId: S } });
    else if (m.method === "session/prompt") void play(m.params.prompt[0].text).then((stopReason) => out({ id: m.id, result: { stopReason } }));
    else out({ id: m.id, result: {} });
  }
});
`;

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(work, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeFileSync(join(bin, "agy"), FAKE);
  chmodSync(join(bin, "agy"), 0o755);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  process.env.HOME = root;
  delete process.env.FAKE_LOGIN;
  delete process.env.FAKE_LOST;
  mkdirSync(join(root, ".gemini", "config"), { recursive: true });
  writeFileSync(join(root, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: { forge: {} } }));
  writeSettings(home, P, { folder: work });
});
afterAll(() => {
  process.env.PATH = PATH;
  process.env.HOME = HOME;
  delete process.env.FAKE_LOGIN;
  delete process.env.FAKE_LOST;
  rmSync(root, { recursive: true, force: true });
});

type Call = { method?: string; params?: any; [k: string]: any };
const seen = () =>
  existsSync(calls)
    ? readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Call)
    : [];
const prompts = () => seen().flatMap((c) => (c.method === "session/prompt" ? [c.params.prompt[0].text as string] : []));
const create = () => createIntent(home, P, { idea: "An idea" }, { via: "ui" }).intent.ref;
const rest = async (ref: string) => {
  for (let n = 0; n < 400; n++) {
    if (!["running", "stopping"].includes(liveView(home, P, ref).state)) return liveView(home, P, ref);
    await Bun.sleep(10);
  }
  throw new Error("still running");
};
const start = (ref: string, message?: string) =>
  startLive(home, P, ref, { agent: "antigravity", ...(message ? { message } : {}) });

describe("a turn", () => {
  test("reads, uses Forge's tools of the turn and nothing else, and goes on in the same session", async () => {
    const ref = create();
    const changes: string[] = [];
    const off = subscribe(home, P, ref, (c) => changes.push(c.type));
    expect(start(ref)).toMatchObject({ state: "running", agent: "antigravity" });
    expect(await rest(ref)).toMatchObject({ state: "idle", usage: null, apiKey: false });
    off();
    const opened = seen().find((c) => c.method === "session/new")!.params;
    expect(opened.cwd).toBe(work);
    expect(opened.mcpServers).toHaveLength(1);
    expect(opened.mcpServers[0]).toMatchObject({ name: "forge_page", env: [{ name: "FORGE_HOME", value: home }] });
    const args = opened.mcpServers[0].args as string[];
    expect(args.at(-2)).toBe("--page");
    expect(args.at(-1)!.split(",")).toEqual(expect.arrayContaining(["next_step", "list_files", "record_decision"]));
    expect(seen().find((c) => c.method === "session/set_mode")!.params.modeId).toBe("default");
    expect(seen().find((c) => "list" in c)).toEqual({ list: true, next: true, decide: true, other: false });
    expect(prompts()[0]).toContain(`next_step tool of the forge_page MCP server with intent ${ref}`);
    const items = liveItems(home, P, ref);
    expect(items.slice(0, 5)).toMatchObject([
      { kind: "tool", tool: "read", text: "a.md" },
      { kind: "tool", tool: "search", text: "*.md" },
      { kind: "tool", tool: "next_step" },
      { kind: "tool", tool: "record_decision" },
      { kind: "text", text: "hello" }, // and not the call to the user's own server, refused
    ]);
    /* refused, and it went on by itself: nothing to tell it */
    expect(prompts()).toHaveLength(1);
    expect(items.find((x) => x.kind === "text")!.text).toBe("hello");
    expect(JSON.stringify(items)).not.toContain("secret thought");
    expect(changes).toContain("partial");

    writeFileSync(calls, "");
    start(ref, "and you?");
    await rest(ref);
    expect(seen().find((c) => c.method === "session/resume")!.params.sessionId).toBe("session-1");
    expect(seen().some((c) => c.method === "session/new")).toBe(false);
    expect(prompts()[0]).toBe("and you?");
    /* the conversation it reads again is not said again */
    expect(liveItems(home, P, ref).some((x) => x.text.includes("an old answer"))).toBe(false);
    /* its terminal goes on in the same conversation */
    expect(agentRun(home, P, ref, "antigravity").cmd.slice(1, 4)).toEqual(["--conversation", "session-1", "-i"]);
  });

  test("a refused action: it is told and goes on, a few times at most", async () => {
    const ref = create();
    start(ref, "DENIED");
    expect((await rest(ref)).state).toBe("idle");
    expect(seen().find((c) => "shell" in c)).toEqual({ shell: false });
    expect(prompts()[1]).toContain("not available in this conversation");
    /* what it could not do is not shown as done */
    expect(liveItems(home, P, ref).some((x) => x.tool === "run_command")).toBe(false);
    writeFileSync(calls, "");
    start(ref, "STUBBORN");
    expect((await rest(ref)).state).toBe("idle");
    expect(prompts()).toHaveLength(3);
  });

  test("what it does without asking, against the list, ends the turn and says so", async () => {
    const ref = create();
    for (const part of ["SNEAKY", "RULE SHELL", "RULE"]) {
      start(ref, part);
      expect((await rest(ref)).state).toBe("failed");
      expect(liveItems(home, P, ref).at(-1)!.detail).toBe("acted-alone");
    }
  });

  test("a turn after a decision on the page has no tools that decide", async () => {
    const ref = create();
    const agent = { via: "antigravity" };
    start(ref, "hi");
    startStage(home, P, ref, agent);
    proposeProfile(home, P, ref, { profile: "feature", type: "feat", reason: "x", large: true }, agent);
    await rest(ref);
    writeFileSync(calls, "");
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "triage", verdict: "split" }, { via: "ui" }));
    expect(liveView(home, P, ref).state).toBe("running");
    await rest(ref);
    const opened = seen().find((c) => c.method === "session/resume")!.params;
    const tools = opened.mcpServers[0].args.at(-1).split(",");
    expect(tools).toContain("next_step");
    for (const x of ["record_decision", "answer_questions"]) expect(tools).not.toContain(x);
    expect(seen().find((c) => "decide" in c)!.decide).toBe(false);
  });

  test("stopping, no sign-in and a lost session", async () => {
    const ref = create();
    start(ref, "WAIT");
    await Bun.sleep(200);
    expect(stopLive(home, P, ref).state).toBe("stopping");
    expect((await rest(ref)).state).toBe("stopped");
    process.env.FAKE_LOST = "1";
    start(ref, "again");
    expect((await rest(ref)).state).toBe("idle");
    expect(savedRun(home, P, ref)!.session).toBe("session-1");
    expect(prompts().some((x) => x.includes("The user also wrote:\nagain"))).toBe(true);
    expect(liveItems(home, P, ref).filter((x) => x.kind === "user" && x.text === "again")).toHaveLength(1);
    const other = create();
    process.env.FAKE_LOGIN = "1";
    start(other);
    expect((await rest(other)).state).toBe("failed");
    expect(liveItems(home, P, other).at(-1)).toMatchObject({ text: "failed", detail: "not-signed-in" });
  });

  test("its terminal and the page know each other as the same agent", async () => {
    const ref = create();
    start(ref, "hi");
    await rest(ref);
    expect(talkBefore(home, getIntent(home, P, ref), "antigravity")).toEqual([]);
    expect(talkBefore(home, getIntent(home, P, ref), "claude-code").length).toBeGreaterThan(0);
    expect(chooseFor(home, P, ref, "antigravity:terminal").chosen).toBe("antigravity:terminal");
  });
});

describe("the server of the page's conversation", () => {
  const ask = (session: any, method: string, params: unknown = {}) =>
    handle(home, { jsonrpc: "2.0", id: 1, method, params } as any, session) as Promise<any>;

  test("has only the tools of the turn", async () => {
    const session = { via: "agent", only: ["next_step", "list_files"] };
    await ask(session, "initialize", { clientInfo: { name: "antigravity-client" } });
    expect(session.via).toBe("antigravity");
    const names = (await ask(session, "tools/list")).result.tools.map((x: any) => x.name).sort();
    expect(names).toEqual(["list_files", "next_step"]);
    expect((await ask(session, "tools/call", { name: "record_decision" })).error.code).toBe(-32602);
    /* and the usual one does not get the page's */
    expect((await ask({ via: "agent" }, "tools/call", { name: "list_files" })).error.code).toBe(-32602);
  });

  test("lists and searches only what is in the project and git does not ignore", () => {
    mkdirSync(join(work, "src"));
    writeFileSync(join(work, "src", "a.ts"), "one\nconst Course = 1;\n");
    writeFileSync(join(work, ".env"), "SECRET=course\n");
    writeFileSync(join(work, ".gitignore"), ".env\n");
    symlinkSync("/etc", join(work, "etc"));
    Bun.spawnSync(["git", "init", "-q"], { cwd: work });
    expect(listFiles(home, P).files).toEqual([".gitignore", "etc", "src/a.ts"]);
    expect(listFiles(home, P, undefined, "*.ts").files).toEqual(["src/a.ts"]);
    expect(listFiles(home, P, "src").files).toEqual(["src/a.ts"]);
    expect(searchFiles(home, P, "course").matches).toEqual([{ file: "src/a.ts", line: 2, text: "const Course = 1;" }]);
    expect(searchFiles(home, P, "course", ".env").matches).toEqual([]);
    expect(searchFiles(home, P, "course", "src/a.ts").matches).toHaveLength(1);
    for (const path of ["../home", "/etc", "etc"]) expect(() => listFiles(home, P, path)).toThrow("in the project");
    rmSync(join(work, ".git"), { recursive: true });
    expect(listFiles(home, P).files).toEqual(["src/a.ts"]);
  });
});
