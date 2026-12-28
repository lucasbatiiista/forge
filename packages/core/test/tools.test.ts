/* A machine without git, agents, gh or glab: Forge says what is missing, and the rest goes on. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { topOf } from "../src/flow/build-git.ts";
import { runCommand } from "../src/flow/checks.ts";
import { writeLlm } from "../src/llm/llm.ts";
import { readFile } from "../src/mcp/files.ts";
import { detectRepos, tilde, writeSettings } from "../src/projects/settings.ts";
import { summaryState } from "../src/projects/summary-run.ts";
import { syncStatus } from "../src/sync/sync.ts";
import { holds, runSync } from "../src/system.ts";
import { readTools } from "../src/tools.ts";
import { startUi } from "../src/ui-server/server.ts";

const root = mkdtempSync(join(tmpdir(), "forge-tools-"));
const home = join(root, "home");
const work = join(root, "work");
const P = "finannze";
const PATH = process.env.PATH;
beforeAll(() => {
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  mkdirSync(join(work, "sub"), { recursive: true });
  writeFileSync(join(work, "sub", "a.md"), "hello");
  writeSettings(home, P, { folder: work });
});
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(root, { recursive: true, force: true });
});
const without = async (fn: () => unknown) => {
  process.env.PATH = join(root, "nothing");
  try {
    await fn();
  } finally {
    process.env.PATH = PATH;
  }
};

test("every program is told, installed or not, with where to get it", async () => {
  expect(readTools().find((x) => x.id === "git")?.installed).toBe(true);
  await without(() => {
    const tools = readTools();
    expect(tools.map((x) => x.id).sort()).toEqual(
      ["antigravity", "claude-code", "codex", "gemini", "gh", "git", "glab", "opencode"], // sorted
    );
    expect(tools.some((x) => x.installed)).toBe(false);
    for (const x of tools) expect(x.install).toStartWith("https://");
  });
});

test("without git nothing breaks: files are read, sync says it is on, the construction says why not", async () => {
  mkdirSync(join(home, ".git"), { recursive: true });
  await without(async () => {
    expect(runSync(["not-a-program", "--version"]).ok).toBe(false);
    expect(readFile(home, P, join(work, "sub", "a.md"))).toMatchObject({ file: "sub/a.md", text: "hello" });
    expect(detectRepos(work, P)).toEqual([]);
    expect(await syncStatus(home)).toMatchObject({ enabled: true, remote: null });
    await expect(topOf(work)).rejects.toMatchObject({ code: "tool-missing" });
  });
  rmSync(join(home, ".git"), { recursive: true });
});

test("a summary is not asked of an agent that is no longer here", async () => {
  await writeLlm(home, { provider: "agent", agent: "claude-code" }, ["claude-code"]);
  await without(() => {
    const old = { status: "active", headline: "x", summary: null, summaryAt: "2020-01-01T00:00:00Z" } as never;
    expect(summaryState(home, P, old)).toMatchObject({ due: false, agentMissing: true });
  });
});

test("the API: the list, and looking again only from the page", async () => {
  const server = startUi(home, 0);
  try {
    const url = `http://127.0.0.1:${server.port}/api/tools`;
    expect((await (await fetch(url)).json()).data.tools).toHaveLength(8);
    expect((await (await fetch(url, { method: "POST" })).json()).data.tools).toHaveLength(8);
    const other = await fetch(url, { method: "POST", headers: { Origin: "https://example.com" } });
    expect(other.ok).toBe(false);
  } finally {
    server.stop(true);
  }
});

test("what a command says as an error is kept, and does not hold it", async () => {
  const command = process.platform === "win32" ? "echo no 1>&2 & exit 3" : "echo no >&2; exit 3";
  const r = await runCommand(command, work).end;
  /* a script in a folder with a space, as in the user's commands */
  mkdirSync(join(work, "a b"));
  writeFileSync(join(work, "a b", "x.js"), "console.log(process.argv[2])");
  const quoted = await runCommand(`"${process.execPath}" "a b/x.js" "one two"`, work).end;
  expect(quoted).toMatchObject({ ok: true });
  expect(quoted.output.trim()).toBe("one two");
  expect(r.ok).toBe(false);
  expect(r.output.trim()).toBe("no");
});

test("a folder holds itself and what is in it, not one that only starts with its name", () => {
  expect(holds(work, work)).toBe(true);
  expect(holds(work, join(work, "sub", "a.md"))).toBe(true);
  expect(holds(work, join(work, "..a"))).toBe(true);
  expect(holds(work, `${work}2`)).toBe(false);
  expect(holds(join(work, "sub"), work)).toBe(false);
  expect(tilde(join(homedir(), "a", "b"))).toBe("~/a/b");
});
