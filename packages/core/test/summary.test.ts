/* A summary past its validity, and the user's own agent as the AI model (D221), against a fake model server and fake
   agents. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLlm, writeLlm } from "../src/llm/llm.ts";
import { handle, summaryServer } from "../src/mcp/server.ts";
import { readActivity } from "../src/projects/activity.ts";
import { loadHome } from "../src/projects/index.ts";
import { pulseFile, updateProject } from "../src/projects/projects.ts";
import { readSettings, writeSettings } from "../src/projects/settings.ts";
import { readSeen, refreshSummary, summaryState, writeSummary } from "../src/projects/summary-run.ts";
import { readSummaryTtl, writeSummaryTtl } from "../src/projects/summary-ttl.ts";
import { startUi } from "../src/ui-server/server.ts";

const root = mkdtempSync(join(tmpdir(), "forge-summary-"));
const home = join(root, "home");
const bin = join(root, "bin");
const calls = join(root, "calls.jsonl");
const P = "finannze";
const { PATH, HOME } = process.env;
const ANSWER = { title: "Written again", summary: "All **new**." };

/* ---- a model server that answers when told to ---- */
let asked = 0;
let broken = false;
let gate: Promise<void> = Promise.resolve();
const model = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch() {
    asked++;
    await gate;
    if (broken) return new Response("down", { status: 500 });
    return Response.json({ choices: [{ message: { content: JSON.stringify(ANSWER) } }] });
  },
});
const hold = () => {
  let open = () => {};
  gate = new Promise((r) => {
    open = r;
  });
  return open;
};

const FAKE_CLAUDE = `#!${process.execPath}
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "mcp" || args[0] === "--version") process.exit(0);
const say = (o) => console.log(JSON.stringify(o));
for await (const l of console) {
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, cwd: process.cwd(), text: JSON.parse(l).message.content }) + "\\n");
  if (process.env.FAKE_LOGIN) say({ type: "result", subtype: "success", is_error: true, result: "Please run /login" });
  else {
    say({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__forge__read_activity", input: {} }, { type: "text", text: "Let me see." }] } });
    say({ type: "assistant", message: { content: [{ type: "text", text: ${JSON.stringify(`Here:\n${JSON.stringify(ANSWER)}`)} }] } });
    say({ type: "result", subtype: "success", is_error: false });
  }
  process.exit(0);
}
`;
const FAKE_CODEX = `#!${process.execPath}
import { appendFileSync } from "node:fs";
if (process.argv[2] !== "app-server") process.exit(0);
const out = (m) => console.log(JSON.stringify(m));
process.stdin.on("end", () => process.exit(0));
for await (const l of console) {
  const m = JSON.parse(l);
  appendFileSync(${JSON.stringify(calls)}, l + "\\n");
  const ok = (result) => out({ id: m.id, result });
  if (m.method === "account/read") ok({ account: { type: "chatgpt" } });
  else if (m.method === "config/read") ok({ config: { mcp_servers: { mail: { command: "x" } } } });
  else if (m.method === "thread/start") ok({ thread: { id: "T" }, approvalPolicy: "never", sandbox: { type: "readOnly" } });
  else if (m.method === "turn/start") {
    ok({ turn: { id: "1" } });
    out({ method: "item/completed", params: { threadId: "T", item: { type: "agentMessage", text: ${JSON.stringify(JSON.stringify(ANSWER))} } } });
    out({ method: "turn/completed", params: { threadId: "T", turn: { status: "completed" } } });
  } else if (m.id !== undefined) ok({});
}
`;
const FAKE_AGY = `#!${process.execPath}
import { appendFileSync } from "node:fs";
if (process.argv[2] !== "acp") process.exit(0);
const out = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
process.stdin.on("end", () => process.exit(0));
for await (const l of console) {
  const m = JSON.parse(l);
  appendFileSync(${JSON.stringify(calls)}, l + "\\n");
  if (m.method === "session/new") out({ id: m.id, result: { sessionId: "S" } });
  else if (m.method === "session/prompt") {
    out({ method: "session/update", params: { sessionId: "S", update: { sessionUpdate: "agent_message_chunk", content: { text: ${JSON.stringify(JSON.stringify(ANSWER))} } } } });
    out({ id: m.id, result: { stopReason: "end_turn" } });
  } else if (m.id !== undefined) out({ id: m.id, result: {} });
}
`;

const HOUR = 3_600_000;
const ago = (h: number) => new Date(Date.now() - h * HOUR).toISOString();
const pulse = (extra: string) =>
  writeFileSync(
    pulseFile(home, P),
    `---\nschema: 1\nname: "Finannze"\nstatus: "active"\nheadline: "Old one"\n${extra}\nmachine: "PC"\n---\n\n## Summary\nOld text.\n`,
  );
const state = () => summaryState(home, P, readSeen(home, P));
const settled = async () => {
  for (let i = 0; state().generating; i++) {
    if (i > 500) throw new Error("still going on");
    await Bun.sleep(5);
  }
};
const sent = () =>
  readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

beforeEach(async () => {
  rmSync(home, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  for (const [name, text] of Object.entries({ claude: FAKE_CLAUDE, codex: FAKE_CODEX, agy: FAKE_AGY })) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  rmSync(calls, { force: true });
  process.env.PATH = bin;
  process.env.HOME = root;
  delete process.env.FAKE_LOGIN;
  asked = 0;
  broken = false;
  gate = Promise.resolve();
  pulse(`updated: "${ago(30)}"`);
  await writeLlm(home, { provider: "local", baseUrl: `http://127.0.0.1:${model.port}/v1`, model: "m" });
});
afterAll(() => {
  process.env.PATH = PATH;
  process.env.HOME = HOME;
  model.stop(true);
  rmSync(root, { recursive: true, force: true });
});

describe("validity", () => {
  test("two hours unless set; a project's own wins, and null goes back to the general one", () => {
    expect(readSummaryTtl(home)).toBe(120);
    pulse(`summary_updated: "${ago(3)}"\nupdated: "${ago(3)}"`);
    expect(state().due).toBe(true);
    writeSummaryTtl(home, 240);
    expect(state().expired).toBe(false);
    expect(writeSettings(home, P, { summaryTtl: 60 }).summaryTtl).toBe(60);
    expect(state().expired).toBe(true);
    writeSettings(home, P, { summaryTtl: 0 }); // only when asked
    expect(state()).toMatchObject({ expired: false, expiresAt: null });
    writeSettings(home, P, { summaryTtl: null });
    expect(readSettings(home, P).summaryTtl).toBeNull();
    expect(state().expired).toBe(false);
    for (const bad of [-1, 3, 1.5, 99_999, "60"]) expect(() => writeSummaryTtl(home, bad)).toThrow("validity");
    expect(() => writeSettings(home, P, { summaryTtl: 2 })).toThrow("validity");
  });

  test("another change to the project does not renew it, also in a file that did not date it", () => {
    updateProject(home, P, { deadline: "2030-01-01" });
    expect(state().due).toBe(true);
    updateProject(home, P, { headline: "By an agent", summary: "x" });
    expect(state().expired).toBe(false);
  });

  test("not due: nothing written yet, archived, no model, or a clock that is only a little ahead", async () => {
    pulse(`summary_updated: "${new Date(Date.now() + 60_000).toISOString()}"`);
    expect(state().expired).toBe(false);
    pulse(`summary_updated: "${new Date(Date.now() + HOUR).toISOString()}"`);
    expect(state().expired).toBe(true);
    updateProject(home, P, { status: "archived" });
    expect(state().due).toBe(false);
    updateProject(home, P, { status: "active", headline: "", summary: "" });
    expect(state().due).toBe(false);
    pulse(`updated: "${ago(30)}"`);
    await writeLlm(home, { baseUrl: "" });
    expect(state()).toMatchObject({ expired: true, due: false });
  });
});

describe("writing it again", () => {
  test("by itself: once however many ask, and it does not count as work on the project", async () => {
    const before = loadHome(home).projects.find((p) => p.id === P)!;
    const events = readActivity(home, P, 100).length;
    const open = hold();
    expect(refreshSummary(home, P, "en").generating).toBe(true);
    refreshSummary(home, P, "en");
    const byHand = writeSummary(home, P, "en");
    updateProject(home, P, { deadline: "2030-01-01" }); // meanwhile
    const during = readFileSync(pulseFile(home, P), "utf8");
    open();
    expect((await byHand).before.headline).toBe("Old one");
    expect(asked).toBe(1);
    const after = loadHome(home).projects.find((p) => p.id === P)!;
    expect(after).toMatchObject({ headline: "Written again", summary: "All **new**.", deadline: "2030-01-01" });
    expect(after.lastSession!.at).toBe(/^updated: "(.*)"$/m.exec(during)![1]!);
    expect(before.lastSession!.at).not.toBe(after.summaryAt!);
    expect(state()).toMatchObject({ generating: false, expired: false, failure: null });
    expect(readActivity(home, P, 100).length).toBe(events + 1); // only the deadline
  });

  test("by hand: logged, and dated as work", async () => {
    await writeSummary(home, P, "en");
    expect(readActivity(home, P, 1)[0]!.kind).toBe("project.summary");
    const p = loadHome(home).projects.find((x) => x.id === P)!;
    expect(p.lastSession!.at).toBe(p.summaryAt!);
  });

  test("a failure keeps the old one and is not tried again and again; by hand it is", async () => {
    broken = true;
    refreshSummary(home, P, "en");
    await settled();
    expect(readSeen(home, P).headline).toBe("Old one");
    expect(state()).toMatchObject({ expired: true, due: false, failure: { code: "unreachable" } });
    refreshSummary(home, P, "en");
    await settled();
    expect(asked).toBe(1);
    broken = false;
    await writeSummary(home, P, "en");
    expect(state().failure).toBeNull();
  });

  test("the page: it sees it going on, whoever asked; one still valid is left alone", async () => {
    const ui = startUi(home, 0);
    const base = `http://127.0.0.1:${ui.port}/api`;
    const read = async (path: string) => {
      const { data } = (await (await fetch(`${base}/${path}`)).json()) as any;
      return data.projects.find((p: { id: string }) => p.id === P).summaryState;
    };
    const post = async (body: object) =>
      (
        (await (
          await fetch(`${base}/projects/${P}/summary`, { method: "POST", body: JSON.stringify(body) })
        ).json()) as any
      ).data;
    try {
      expect(await read("projects")).toMatchObject({ due: true, generating: false });
      /* files that cannot be read: theirs is left alone, and the others still show */
      const other = join(home, "projects", "spanish-b2");
      writeFileSync(join(other, "config.yaml"), "sync: [");
      writeFileSync(
        join(home, "projects", "travel-map", "pulse.md"),
        '---\nname: "Map"\nstatus: "odd"\nheadline: "x"\n---\n',
      );
      for (const list of ["home", "projects"]) {
        const { data } = (await (await fetch(`${base}/${list}`)).json()) as any;
        const due = Object.fromEntries(data.projects.map((p: any) => [p.id, p.summaryState.due]));
        expect(due).toMatchObject({ [P]: true, "spanish-b2": false, "travel-map": false });
      }
      const open = hold();
      expect((await post({ lang: "en" })).generating).toBe(true);
      expect((await read("projects")).generating).toBe(true);
      expect((await read("home")).generating).toBe(true);
      open();
      await settled();
      expect((await post({ lang: "en" })).generating).toBe(false);
      expect(asked).toBe(1);
      expect((await post({ lang: "en", force: true })).model).toBe("m");
      const put = await fetch(`${base}/summary/prefs`, { method: "PUT", body: '{"ttlMinutes":30}' });
      expect(((await put.json()) as any).data.ttlMinutes).toBe(30);
      expect((await fetch(`${base}/summary/prefs`, { method: "PUT", body: "{}" })).status).toBe(400);
    } finally {
      ui.stop(true);
    }
  });
});

describe("the user's own agent", () => {
  const choose = (agent: string) =>
    writeLlm(home, { provider: "agent", agent }, ["claude-code", "codex", "antigravity"]);

  test("is kept as the choice; one that is not here is refused", async () => {
    await choose("claude-code");
    expect(readLlm(home)).toEqual({ provider: "agent", agent: "claude-code" });
    await expect(writeLlm(home, { provider: "agent", agent: "codex" }, ["claude-code"])).rejects.toThrow("installed");
    expect(readLlm(home)).toEqual({ provider: "agent", agent: "claude-code" });
  });

  test("Claude Code: only this project's reading tools, no built-in one, no folder of the project, nothing kept", async () => {
    await choose("claude-code");
    const d = await writeSummary(home, P, "en");
    expect(d).toMatchObject({ headline: "Written again", model: "Claude Code", used: ["read_activity"] });
    const { args, cwd, text } = sent()[0];
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(after("--tools")).toBe("");
    expect(args).toContain("--no-session-persistence");
    expect(args).not.toContain("--add-dir");
    expect(JSON.parse(after("--mcp-config")).mcpServers.forge.args.slice(-2)).toEqual(["--summary", P]);
    expect(after("--allowedTools")).toContain("mcp__forge__repo_log");
    expect(cwd).toBe(join(home, "local", "agent"));
    expect(text).toContain("Project data:");
  });

  test("Codex: read-only, not in the user's conversations, no other server", async () => {
    await choose("codex");
    expect((await writeSummary(home, P, "en")).model).toBe("Codex");
    const start = sent().find((m) => m.method === "thread/start").params;
    expect(start).toMatchObject({ ephemeral: true, sandbox: "read-only", approvalPolicy: "never" });
    expect(start.config.mcp_servers.mail).toEqual({ enabled: false });
    expect(start.config.mcp_servers.forge_page.args.slice(-2)).toEqual(["--summary", P]);
    expect(start.developerInstructions).not.toContain("intent");
  });

  test("Antigravity: the same tools, and its answer", async () => {
    await choose("antigravity");
    expect((await writeSummary(home, P, "en")).headline).toBe("Written again");
    const start = sent().find((m) => m.method === "session/new").params;
    expect(start.mcpServers[0].args.slice(-2)).toEqual(["--summary", P]);
  });

  test("not signed in, or no longer installed: said as such", async () => {
    await choose("claude-code");
    process.env.FAKE_LOGIN = "1";
    await expect(writeSummary(home, P, "en")).rejects.toMatchObject({ code: "not-signed-in" });
    expect(state().failure!.code).toBe("not-signed-in");
    rmSync(join(bin, "claude"));
    await expect(writeSummary(home, P, "en")).rejects.toMatchObject({ code: "not-installed" });
    expect(state()).toMatchObject({ due: false, failure: { code: "not-installed" } }); // or the page would wait forever
  });

  test("its server reads this project only, and a few times", async () => {
    const session = { via: "agent", summary: summaryServer(home, P) };
    const rpc = (method: string, params = {}) =>
      handle(home, { jsonrpc: "2.0", id: 1, method, params }, session) as any;
    const names = (await rpc("tools/list")).result.tools.map((x: { name: string }) => x.name);
    expect(names).toEqual(["read_activity", "read_task", "read_note", "search_notes", "repo_log"]);
    expect((await rpc("tools/call", { name: "create_task", arguments: {} })).error).toBeTruthy();
    const read = async () => (await rpc("tools/call", { name: "search_notes", arguments: { query: "x" } })).result;
    for (let i = 0; i < 6; i++) expect((await read()).content[0].text).not.toContain("no calls left");
    expect((await read()).content[0].text).toContain("no calls left");
  });
});
