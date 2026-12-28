/* The MCP server end to end (D194): `forge mcp` spawned on a copy of the fixtures, spoken to over stdio. */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { writeSettings } from "../src/projects/settings.ts";
import { SPEC, UNITS } from "./prd-sample.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
let home: string;
let proc: Subprocess<"pipe", "pipe", "pipe">;
let buffer = "";
const lines: string[] = [];
let nextId = 1;

async function readLine(): Promise<string> {
  const deadline = performance.now() + 10_000; // not the wall clock, which can jump
  while (!lines.length) {
    if (performance.now() > deadline) throw new Error("no reply from forge mcp");
    await Bun.sleep(5);
  }
  return lines.shift()!;
}

async function rpc(method: string, params?: unknown) {
  const id = nextId++;
  proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  proc.stdin.flush();
  const reply = JSON.parse(await readLine());
  expect(reply.id).toBe(id);
  return reply;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await rpc("tools/call", { name, arguments: args });
  const text = r.result.content[0].text as string;
  return { error: r.result.isError === true, text, data: r.result.isError ? null : JSON.parse(text) };
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "forge-mcp-"));
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  proc = Bun.spawn(["bun", CLI, "mcp"], {
    env: { ...process.env, FORGE_HOME: home, TZ: "America/Sao_Paulo" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      buffer += decoder.decode(chunk);
      let i = buffer.indexOf("\n");
      while (i >= 0) {
        lines.push(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        i = buffer.indexOf("\n");
      }
    }
  })();
});

afterAll(() => {
  proc.kill();
  rmSync(home, { recursive: true, force: true });
});

describe("protocol", () => {
  test("initialize echoes a supported version and names the server", async () => {
    const r = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(r.result.protocolVersion).toBe("2025-06-18");
    expect(r.result.serverInfo.name).toBe("forge");
    expect(r.result.capabilities.tools).toBeDefined();
    /* a notification gets no reply: the next reply belongs to the next request */
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    expect((await rpc("ping")).result).toEqual({});
  });
  test("an unknown version gets the newest", async () => {
    const r = await rpc("initialize", { protocolVersion: "1999-01-01", capabilities: {} });
    expect(r.result.protocolVersion).toBe("2025-11-25");
  });
  test("tools/list lists read and write tools with schemas", async () => {
    const r = await rpc("tools/list");
    const names = r.result.tools.map((t: { name: string }) => t.name);
    for (const n of [
      "overview",
      "list_projects",
      "get_task",
      "get_activity",
      "search_notes",
      "create_task",
      "add_comment",
    ])
      expect(names).toContain(n);
    for (const t of r.result.tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.run).toBeUndefined();
    }
  });
  test("unknown method and unknown tool are JSON-RPC errors", async () => {
    expect((await rpc("resources/list")).error.code).toBe(-32601);
    expect((await rpc("tools/call", { name: "nope" })).error.code).toBe(-32602);
  });
});

describe("where the requirements go", () => {
  test("the programs of this machine", async () => {
    const { tools } = (await call("list_tools_installed")).data;
    expect(tools.find((x: { id: string }) => x.id === "git")).toMatchObject({ installed: true });
  });
  test("read, changed to a repo of the project and back", async () => {
    const project = "finannze";
    writeSettings(home, project, { repos: [{ name: "app-docs", remote: "https://github.com/someone/app-docs" }] });
    const key = "github.com/someone/app-docs";
    expect((await call("get_intent_settings", { project })).data).toMatchObject({
      requirements_in: "forge",
      repos: [{ name: "app-docs", repo: key, cloned_here: false }],
      suggested: key,
    });
    expect((await call("set_intent_settings", { project })).text).toContain("say what to change");
    expect((await call("set_intent_settings", { repo: "app-docs" })).text).toContain("say which");
    expect((await call("set_intent_settings", { project, repo: "app-docs", path: "docs" })).text).toContain("{id}");
    expect((await call("set_intent_settings", { project, repo: "app-docs" })).data).toMatchObject({
      requirements_in: "repo",
      repo: key,
      path: "docs/intents/{id}-{slug}",
    });
    /* the review by another agent: general, and of the project; the documents stay where they are */
    expect((await call("get_intent_settings")).data).toEqual({
      review_spec: true,
      review_requirements: false,
      review_code: true,
      review_agent: "intent",
    });
    expect((await call("set_intent_settings", { review_requirements: true })).data.review_requirements).toBe(true);
    expect((await call("set_intent_settings", { project, review_spec: false })).data).toMatchObject({
      review_spec: false,
      review_requirements: true,
      own_review_settings: { spec: false, requirements: null, code: null, agent: null },
      requirements_in: "repo",
    });
    expect((await call("set_intent_settings", { project, review_agent: "nope" })).text).toContain("reviewing agent");
    await call("set_intent_settings", { review_requirements: null });
    expect((await call("set_intent_settings", { project, review_code: false })).data.review_code).toBe(false);
    await call("set_intent_settings", { project, review_code: null });
    expect((await call("set_intent_settings", { project, review_spec: null })).data).toMatchObject({
      review_spec: true,
      review_requirements: false,
    });
    expect((await call("set_intent_settings", { project, repo: null })).data.requirements_in).toBe("forge");
    writeSettings(home, project, { repos: [] });
  });
});

describe("reading", () => {
  test("overview and list_projects see every area, archived only when asked", async () => {
    const o = await call("overview");
    expect(o.data.machine).toBe("work laptop");
    expect(o.data.projects.some((p: { id: string }) => p.id === "finannze")).toBe(true);
    const all = await call("list_projects");
    expect(all.data.some((p: { id: string }) => p.id === "old-thing")).toBe(false);
    const archived = await call("list_projects", { status: "archived" });
    expect(archived.data.map((p: { id: string }) => p.id)).toContain("old-thing");
  });
  test("a project by name, ignoring case", async () => {
    const p = await call("get_project", { project: "FINANNZE" });
    expect(p.error).toBe(false);
    expect(p.data.id).toBe("finannze");
  });
  test("an unknown project names the known ones", async () => {
    const p = await call("get_project", { project: "nope" });
    expect(p.error).toBe(true);
    expect(p.text).toContain("not-found");
    expect(p.text).toContain("finannze");
  });
});

describe("saved files", () => {
  test("an agent saves a file with a project, organizes it and finds it with its full path", async () => {
    const source = join(home, "Vista da cidade.png");
    writeFileSync(source, "png");
    expect((await call("save_file", { project: "finannze", source: "x.png" })).text).toContain("full path");
    expect((await call("save_file", { project: "finannze", source })).data.path).toBe("Vista da cidade.png");
    await call("create_file_folder", { project: "finannze", path: "refs" });
    await call("move_saved_file", { project: "finannze", from: "Vista da cidade.png", to: "refs/vista.png" });
    const { files, folders } = (await call("list_saved_files", { project: "finannze", query: "VISTA" })).data;
    expect([files.length, files[0].path, folders]).toEqual([1, "refs/vista.png", ["refs"]]);
    await call("order_saved_files", { project: "finannze", folder: "refs", names: ["vista.png", "nope"] });
    expect((await call("list_saved_files", { project: "finannze" })).data.order).toEqual({ refs: ["vista.png"] });
    expect(readFileSync(files[0].file, "utf8")).toBe("png");
    expect(readFileSync(source, "utf8")).toBe("png");
    const away = { project: "finannze", from: "refs/vista.png", to: "vista.png", to_project: "travel-map" };
    expect((await call("move_saved_file", away)).data).toEqual({ project: "travel-map", path: "vista.png" });
    expect((await call("list_saved_files", { project: "travel-map" })).data.total).toBe(1);
    expect((await call("reveal_file", { project: "finannze", path: "refs/nope.png" })).text).toStartWith("not-found");
  });
});

describe("writing", () => {
  test("what is created here says who made it, and the lists filter by it", async () => {
    const project = "finannze";
    const made = await call("create_task", { project, title: "From the agent" });
    expect(made.data.made_by).toBeTruthy();
    const c = await call("add_comment", { project, task: made.data.id, text: "hello" });
    expect(c.data.made_by).toBe(made.data.made_by);
    await call("create_note", { project, path: "Agent note", text: "x" });
    const by = async (tool: string, made_by?: string) => {
      const r = await call(tool, { project, ...(made_by ? { made_by } : {}) });
      return (
        (Array.isArray(r.data) ? r.data : (Object.values(r.data).find(Array.isArray) as { made_by?: string }[])) ?? []
      );
    };
    for (const tool of ["list_tasks", "list_notes"]) {
      const [ai, user] = [await by(tool, "ai"), await by(tool, "user")];
      expect(ai.length).toBeGreaterThan(0);
      expect(ai.every((x: { made_by?: string }) => x.made_by)).toBe(true);
      expect(user.some((x: { made_by?: string }) => x.made_by)).toBe(false);
    }
    expect((await call("list_tasks", { project, made_by: "robot" })).error).toBe(true);
    const log = await call("get_activity", { project });
    expect(log.text).toContain(`"by":`);
  });
  test("create a task, comment, update it, and the activity logs it", async () => {
    const c = await call("create_task", {
      project: "finannze",
      title: "Check the MCP",
      description: "- [ ] one\n- [x] two",
      priority: "high",
      labels: ["mcp"],
    });
    expect(c.error).toBe(false);
    expect(c.data.category).toBe("todo");
    expect(c.data.checklist).toEqual({ done: 1, total: 2 });
    const id = c.data.id;
    expect((await call("add_comment", { project: "finannze", task: id, text: "from an agent" })).error).toBe(false);
    const u = await call("update_task", { project: "finannze", task: id, status: "doing", priority: "" });
    expect(u.data.category).toBe("doing");
    expect(u.data.priority).toBeNull();
    const t = await call("get_task", { project: "finannze", task: id });
    expect(t.data.comments[0].text).toBe("from an agent");
    const inProgress = await call("list_tasks", { category: "doing" });
    expect(inProgress.data.tasks.some((x: { id: string }) => x.id === id)).toBe(true);
    const kinds = (await call("get_activity", { project: "finannze", limit: 10 })).data.map(
      (e: { kind: string }) => e.kind,
    );
    expect(kinds).toContain("task.created");
    expect(kinds).toContain("comment.added");
  });
  test("a task without a project goes to the loose scope", async () => {
    const c = await call("create_task", { project: "_general", title: "Loose one", status: "" });
    expect(c.error).toBe(false);
    expect(c.data.category).toBeNull();
    expect(readdirSync(join(home, "tasks")).includes("loose-one.md")).toBe(true);
  });
  test("an unknown status lists the board's statuses", async () => {
    const untitled = await call("create_task", {
      project: "finannze",
      description: "- [ ] **Call** the bank. Then pay",
    });
    expect(untitled.data.title).toBe("");
    const { tasks } = (await call("list_tasks", { project: "finannze" })).data;
    const row = tasks.find((x: { id: string }) => x.id === untitled.data.id);
    expect([row.title, row.excerpt]).toEqual(["", "Call the bank. Then pay"]);
    const emptied = await call("update_task", { project: "finannze", task: untitled.data.id, description: "" });
    expect(emptied.text).toContain("a title or a description");
    expect((await call("create_task", { project: "finannze" })).text).toContain("a title or a description");
    const c = await call("create_task", { project: "finannze", title: "x", status: "someday" });
    expect(c.error).toBe(true);
    expect(c.text).toContain("todo");
  });
  test("notes: create, read, save, search", async () => {
    const c = await call("create_note", {
      project: "finannze",
      path: "ideas/mcp",
      text: "# Hello\nagents can read this",
    });
    expect(c.data.path).toBe("ideas/mcp.md");
    expect((await call("create_note", { project: "finannze", path: "ideas/mcp.md" })).error).toBe(true);
    const named = (await call("create_note", { project: "finannze", path: "ideas/Olá, mundo" })).data;
    expect(named).toMatchObject({ path: "ideas/ola-mundo.md", title: "Olá, mundo" });
    expect((await call("read_note", { project: "finannze", path: named.path })).data.title).toBe("Olá, mundo");
    const note = { project: "finannze", path: "ideas/mcp.md" };
    const first = (await call("read_note", note)).data;
    expect((await call("save_note", { ...note, text: "no version" })).error).toBe(true);
    await call("save_note", { ...note, text: "changed by an agent", version: first.version });
    expect((await call("read_note", note)).data.text).toBe("changed by an agent");
    /* the user types in the page meanwhile: a save with an old version is refused and nothing is lost */
    const before = (await call("read_note", note)).data;
    await Bun.sleep(20);
    writeFileSync(join(home, "projects", "finannze", "notes", "ideas", "mcp.md"), "typed by the user");
    const stale = await call("save_note", { ...note, text: "agent again", version: before.version });
    expect(stale.error).toBe(true);
    expect(stale.text).toContain("stale");
    expect((await call("read_note", note)).data.text).toBe("typed by the user");
    const fresh = (await call("read_note", note)).data.version;
    expect((await call("save_note", { ...note, text: "merged by an agent", version: fresh })).error).toBe(false);
    expect((await call("save_note", { project: "finannze", path: "missing.md", text: "x", version: 1 })).error).toBe(
      true,
    );
    const hits = (await call("search_notes", { query: "AGENT" })).data;
    expect(hits.some((h: { path: string }) => h.path === "ideas/mcp.md")).toBe(true);
  });
  test("projects: create, wait needs whom, summary", async () => {
    const c = await call("create_project", {
      name: "MCP Lab",
      description: "Trying the MCP server.",
      status: "planned",
    });
    expect(c.data.id).toBe("mcp-lab");
    expect((await call("update_project", { project: "mcp-lab", status: "waiting" })).error).toBe(true);
    const w = await call("update_project", { project: "mcp-lab", status: "waiting", waiting_on: "the client" });
    expect(w.data.waiting_on).toBe("the client");
    await call("set_project_summary", { project: "mcp-lab", headline: "Just started", summary: "Set up.\n\n- one" });
    expect((await call("set_summary_validity", { minutes: 240 })).data).toEqual({ ttl_minutes: 240 });
    expect((await call("get_project", { project: "mcp-lab" })).data).toMatchObject({
      summary_expired: false,
      summary_ttl_minutes: 240,
      summary_ttl_of_its_own: false,
    });
    const own = await call("set_summary_validity", { project: "mcp-lab", minutes: 0 });
    expect(own.data).toEqual({ id: "mcp-lab", ttl_minutes: 0, of_its_own: true });
    expect((await call("set_summary_validity", { minutes: 1 })).error).toBe(true);
    expect((await call("refresh_project_summary", { project: "mcp-lab" })).text).toContain("no model is set");
    expect((await call("set_ai_model", { provider: "agent", agent: "nope" })).error).toBe(true);
    await call("set_ai_model", { provider: "local", model: "m" });
    expect((await call("get_ai_model")).data.model).toMatchObject({ provider: "local", model: "m" });
    const p = await call("get_project", { project: "mcp-lab" });
    expect(p.data.headline).toBe("Just started");
    expect(readFileSync(join(home, "projects", "mcp-lab", "pulse.md"), "utf8")).toContain("## Summary");
  });
});

test("stdout carried only protocol messages", () => {
  expect(buffer).toBe("");
});

describe("intents", () => {
  test("an agent creates one from a task, signed with its own name", async () => {
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "some-agent" } });
    const refused = await call("create_intent", { project: "finannze", title: "x" });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain("folder");
    writeSettings(home, "finannze", { folder: home });
    const task = (await call("create_task", { project: "finannze", title: "Export to CSV" })).data;
    const made = (await call("create_intent", { project: "finannze", task: task.id })).data;
    expect(made).toMatchObject({
      existing: false,
      intent: { id: "0001", stage: "triage", state: "pending", last_activity: { via: "some-agent" } },
    });
    expect((await call("create_intent", { project: "finannze", task: task.id })).data.existing).toBe(true);
    expect((await call("get_task", { project: "finannze", task: task.id })).data.intent.id).toBe("0001");
    expect((await call("list_intents")).data.map((i: { id: string }) => i.id)).toEqual(["0001"]);
    expect((await call("cancel_intent", { intent: "1" })).data.status).toBe("canceled");
    expect((await call("list_intents", { project: "finannze" })).data).toEqual([]);
    expect((await call("reopen_intent", { intent: "0001", project: "Finannze" })).data.status).toBe("active");
    const full = (await call("get_intent", { intent: "0001-export-to-csv" })).data;
    expect(full.stages).toHaveLength(7);
    expect(full.history.map((e: { kind: string }) => e.kind)).toEqual([
      "intent.reopened",
      "intent.canceled",
      "intent.created",
    ]);
    expect((await call("get_intent", { intent: "9" })).text).toStartWith("not-found");
  });

  test("the triage through an agent, start to finish", async () => {
    const idea = (await call("create_intent", { project: "finannze", idea: "See the month. Today it is by hand." }))
      .data;
    const at = { intent: idea.intent.name, project: "finannze" };
    const step = (await call("next_step", at)).data;
    expect(step).toMatchObject({ action: "work", deliver: { tool: "propose_profile" }, intent: { state: "running" } });
    const refused = await call("propose_profile", { ...at, profile: "epic", type: "feat", title: "t", reason: "r" });
    expect(refused.text).toContain("bugfix, express");
    const proposal = { profile: "feature", type: "feat", title: "See the month", reason: "New behavior." };
    expect((await call("propose_profile", { ...at, ...proposal })).data).toMatchObject({
      waiting_for: "profile",
      needs_the_user: true,
      proposal,
    });
    expect((await call("next_step", at)).data.action).toBe("ask_the_user");
    const { profile, type, title } = proposal;
    expect((await call("record_decision", { ...at, what: "triage", profile, type, title })).data).toMatchObject({
      profile: "feature",
      title: "See the month",
      stage: "interview",
      last_activity: { via: "some-agent" },
    });
    expect((await call("next_step", at)).data).toMatchObject({
      action: "work",
      deliver: { tool: "ask_questions" },
      or: { tool: "close_interview" },
      also: { tool: "record_fact" },
    });
    /* and the interview, on the same intent */
    expect(
      (await call("record_fact", { ...at, facts: [{ text: "By hand today", source: "origin" }] })).data,
    ).toMatchObject({ state: "running", facts: [{ id: "F1", source: "origin", via: "some-agent" }] });
    const guess = await call("record_fact", { ...at, facts: [{ text: "x", source: "probably" }] });
    expect(guess.text).toContain("is not a file of the project");
    await call("ask_questions", {
      ...at,
      questions: [
        { text: "Who?", recommended: "Me" },
        { text: "Print?", recommended: "No" },
      ],
    });
    expect((await call("close_interview", at)).text).toContain("open questions (Q1, Q2)");
    const answers = [
      { id: "Q1", recommended: true },
      { id: "Q2", unspecified: true },
    ];
    const extra = "Keep it on one page";
    expect((await call("answer_questions", { ...at, answers, comment: extra })).data.state).toBe("running");
    expect((await call("next_step", at)).data.read).toMatchObject({ user_comments: [extra] });
    expect((await call("close_interview", at)).data).toMatchObject({ stage: "prd", stage_available: true });
    /* and the requirements: refused with what to fix, changes asked for, approved */
    expect((await call("next_step", at)).data).toMatchObject({
      action: "work",
      deliver: { tool: "submit_prd", fields: { base: "0" } },
      or: { tool: "ask_questions" },
      read: { answers: [{ answer: "Me" }, { answer: "not decided yet" }], facts: [{ text: "By hand today" }] },
    });
    const bad = await call("submit_prd", { ...at, text: "# x\n\n## 1. Why\n\nBecause.", base: 0 });
    expect(bad.text).toContain("section 4 is missing");
    const doc = (c: string) =>
      `# Month\n\n## 1. Why\n\nA.\n\n## 2. Who\n\nMe.\n\n## 3. Goals\n\nOne.\n\n## 4. Requirements\n\n- **R1 · See it.** The month.\n  - **C1** · ${c}\n\n## 5. Out\n\nPrint.\n\n## 6. Limits\n\nNone.\n\n## 7. Assumptions\n\n- **A1** · In euros.\n`;
    expect((await call("submit_prd", { ...at, text: doc("It shows."), base: 0 })).data).toMatchObject({
      waiting_for: "prd",
      needs_the_user: true,
      requirements: { version: 1, approved: false },
    });
    const prd = { ...at, what: "prd" };
    expect((await call("record_decision", { ...prd, verdict: "changes", version: 1 })).text).toContain("comment");
    const comment = "Show the total";
    await call("record_decision", { ...prd, verdict: "changes", version: 1, comment });
    expect((await call("next_step", at)).data).toMatchObject({
      read: { asked_for: { comment }, current: { version: 1 } },
      deliver: { fields: { base: "1" } },
    });
    await call("submit_prd", { ...at, text: doc("It shows the total."), base: 1, note: "The total" });
    expect((await call("read_prd", { ...at, compare: 1 })).data).toMatchObject({
      version: 2,
      versions: [{ version: 1, via: "some-agent" }, { note: "The total" }],
      changes: ["-   - **C1** · It shows.", "+   - **C1** · It shows the total."],
    });
    expect((await call("record_decision", { ...prd, version: 1 })).text).toContain("version 2");
    expect((await call("record_decision", { ...prd, version: 2 })).data).toMatchObject({
      stage: "spec",
      waiting_for: "level",
      requirements: { version: 2, approved: true },
    });
    /* the Spec and the work plan */
    expect((await call("next_step", at)).data).toMatchObject({
      action: "ask_the_user",
      deliver: { fields: { what: "level" } },
    });
    await call("record_decision", { ...at, what: "level", level: "impact" });
    const step2 = (await call("next_step", at)).data;
    expect(step2).toMatchObject({ action: "work", deliver: { tool: "submit_spec" }, or: { tool: "ask_questions" } });
    expect(step2.read.participation).toContain("only the choices with impact");
    /* these requirements have one criterion */
    const text = SPEC.replace("- **C2** · On the page, with an empty month.", "");
    const input = { ...at, base: 0, requirements: 2 };
    const refused2 = await call("submit_spec", { ...input, text: text.replace("- **C1** · ", "") });
    expect(refused2.text).toContain("C1 is not in section 6");
    expect((await call("submit_spec", { ...input, text })).data).toMatchObject({
      waiting_for: "spec",
      spec: { version: 1, approved: false, from_requirements: 2 },
    });
    expect((await call("read_spec", at)).data).toMatchObject({ version: 1, versions: [{ requirements: 2 }] });
    /* another agent would read it first; the user can decide without that */
    expect((await call("next_step", at)).data).toMatchObject({ action: "work", deliver: { tool: "review_document" } });
    expect((await call("review_document", { ...at, document: "plan" })).text).toContain("requirements or spec");
    expect((await call("answer_findings", { ...at, findings: [] })).text).toContain("no finding");
    await call("record_decision", { ...at, what: "spec", version: 1 });
    expect((await call("next_step", at)).data).toMatchObject({
      deliver: { tool: "propose_plan" },
      read: { criteria: [{ id: "C1", text: "It shows the total." }] },
    });
    const units = [UNITS[0]!, { ...UNITS[1]!, criteria: ["C1"] }];
    expect((await call("propose_plan", { ...at, units: UNITS.slice(0, 1), base: 0, spec: 1 })).text).toContain("C1");
    await call("propose_plan", { ...at, units, base: 0, spec: 1 });
    expect((await call("record_decision", { ...at, what: "plan", version: 1 })).data).toMatchObject({
      stage: "construction",
      stage_available: true,
      plan: { version: 1, approved: true, work_units: 2 },
    });
    expect((await call("next_step", at)).data.action).toBe("stop");
    expect((await call("get_intent", at)).data).toMatchObject({
      work_plan: { units: units.map((u) => ({ ...u, repos: [at.project] })) },
      facts: [{ text: "By hand today" }],
      interview: [{ questions: [{ answer: "Me" }, { state: "unspecified" }] }],
    });
  });
});
