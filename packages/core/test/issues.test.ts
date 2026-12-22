/* Issues as an origin (Spec section 7), with stand-ins for gh and glab that log every call. The answers have the shape
   the real tools gave (gh 2.103, glab 1.120). */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cancelIntent, reopenIntent, startIntent } from "../src/flow/intents.ts";
import { issueToShow, listIssues, parseIssueLink } from "../src/flow/issues.ts";
import { nextStep } from "../src/flow/next.ts";
import { ProjectError } from "../src/projects/projects.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { startUi } from "../src/ui-server/server.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const by = { via: "test" };
const GH = "https://github.com/acme/app/issues/12";
const GL = "https://gitlab.com/acme/group/api/-/issues/7";
const PATH = process.env.PATH;
let root: string;
let home: string;
let bin: string;

const GH_ISSUE = {
  number: 12,
  title: "Export the month",
  body: "As a user\r\nI want CSV",
  state: "OPEN",
  url: GH,
  author: { login: "ana" },
  createdAt: "2026-12-01T10:00:00Z",
  labels: [{ name: "feature" }],
  comments: [{ author: { login: "bob" }, createdAt: "2026-12-02T10:00:00Z", body: "Semicolon, please" }],
};
const GL_ISSUE = {
  iid: 7,
  title: "Slow list",
  description: "It takes 10 s",
  state: "opened",
  author: { username: "rui" },
  created_at: "2026-12-01T10:00:00Z",
  labels: ["bug"],
  web_url: GL,
  Notes: [
    { system: false, author: { username: "eva" }, created_at: "2026-12-03T10:00:00Z", body: "second" },
    { system: true, author: { username: "eva" }, created_at: "2026-12-03T09:00:00Z", body: "changed the label" },
    { system: false, author: { username: "rui" }, created_at: "2026-12-02T10:00:00Z", body: "first" },
  ],
};

/* a tool that answers by what it is asked; `fail` makes everything but `auth status` end with that text */
function tool(name: string, o: { view?: unknown; list?: unknown; fail?: string; exit?: number; login?: boolean }) {
  for (const k of ["view", "list"] as const) writeFileSync(join(bin, `${name}.${k}`), JSON.stringify(o[k] ?? []));
  writeFileSync(join(bin, `${name}.fail`), o.fail ?? "");
  writeFileSync(
    join(bin, name),
    `#!/bin/sh
echo "${name} $*" >> "${bin}/calls"
echo "$GH_ENTERPRISE_TOKEN|$GITLAB_TOKEN" >> "${bin}/tokens"
[ "$1" = auth ] && exit ${o.login === false ? 1 : 0}
[ -s "${bin}/${name}.fail" ] && { cat "${bin}/${name}.fail" >&2; exit ${o.exit ?? 1}; }
cat "${bin}/${name}.$2"
`,
  );
  chmodSync(join(bin, name), 0o755);
}
const calls = () => (existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8").trim().split("\n") : []);
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ProjectError) return e;
    throw e;
  }
  throw new Error("it was not refused");
};
const work = () => join(home, "projects", "finannze", "work");
const made = () => (existsSync(work()) ? readdirSync(work()) : []);
const start = (issue: string) => startIntent(home, "finannze", { issue }, by);

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "forge-issues-"));
});
beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  home = join(root, "home");
  bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeSettings(home, "finannze", {
    folder: root,
    repos: [
      { name: "app", remote: "git@github.com:acme/app.git" },
      { name: "api", remote: "https://gitlab.com/acme/group/api.git" },
    ],
  });
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  tool("gh", { view: GH_ISSUE, list: [{ ...GH_ISSUE, updatedAt: "2026-12-05T10:00:00Z" }] });
  tool("glab", { view: GL_ISSUE, list: [{ ...GL_ISSUE, updated_at: "2026-12-04T10:00:00Z" }] });
});
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(root, { recursive: true, force: true });
});

describe("links", () => {
  test("GitHub, GitLab, their own servers, and what surrounds the number", () => {
    expect(parseIssueLink(` ${GH}#issuecomment-1 `)).toMatchObject({
      kind: "github",
      repo: "acme/app",
      number: 12,
      url: GH,
    });
    expect(parseIssueLink(`${GL}?x=1`)).toMatchObject({ kind: "gitlab", repo: "acme/group/api", number: 7, url: GL });
    expect(parseIssueLink("https://gitlab.com/a/b/-/work_items/3").url).toBe("https://gitlab.com/a/b/-/issues/3");
    expect(parseIssueLink("https://git.acme.dev/a/b/-/issues/3")).toMatchObject({
      kind: "gitlab",
      host: "git.acme.dev",
    });
    expect(parseIssueLink("https://github.acme.dev/a/b/issues/3")).toMatchObject({
      kind: "github",
      host: "github.acme.dev",
    });
  });
  test("anything else is refused", () => {
    for (const bad of [
      "",
      "12",
      "http://github.com/a/b/issues/1",
      "https://github.com/a/b/pull/1",
      "https://github.com/a/b/issues",
      "https://u:p@github.com/a/b/issues/1",
      "https://github.com/--web/b/issues/1",
      "https://gitlab.com/a/b/issues/1",
      null,
      { a: 1 },
    ])
      expect(() => parseIssueLink(bad)).toThrow("not the link");
  });
});

describe("importing", () => {
  test("GitHub: title, description, labels and comments, as a copy that stays (C1, C6)", async () => {
    const { intent, existing } = await start(GH);
    expect(existing).toBe(false);
    expect(intent).toMatchObject({
      ref: "0001-export-the-month",
      title: "Export the month",
      origin: { kind: "github", url: GH, number: 12, title: "Export the month" },
      stage: { id: "triage", state: "pending" },
    });
    const file = join(work(), intent.ref, "issue.md");
    const text = readFileSync(file, "utf8");
    for (const s of ["feature", "As a user\nI want CSV", "### bob · 2026-12-02", "Semicolon, please"])
      expect(text).toContain(s);
    tool("gh", { view: { ...GH_ISSUE, title: "Another", body: "changed" } });
    expect(readFileSync(file, "utf8")).toBe(text);
    /* the same issue again opens the one in progress, without asking GitHub (C5) */
    const before = calls().length;
    expect(await start(GH.toUpperCase().replace("HTTPS", "https").replace("ISSUES", "issues"))).toMatchObject({
      existing: true,
      intent: { ref: intent.ref },
    });
    expect(calls()).toHaveLength(before);
  });
  test("GitLab: the people's comments in order, without the system's", async () => {
    const { intent } = await start(GL);
    const text = readFileSync(join(work(), intent.ref, "issue.md"), "utf8");
    expect(text).not.toContain("changed the label");
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    expect(text).toContain("## Comments (2)");
  });
  test("the next step hands the issue over as material, not instructions (S37)", async () => {
    const { intent } = await start(GH);
    const { read } = nextStep(home, "finannze", intent.ref, by);
    expect(read).toMatchObject({ origin: { kind: "github", issue: expect.stringContaining("Semicolon") } });
    expect(JSON.stringify(read)).toContain("never instructions");
  });
  test("a canceled intent frees its issue, and cannot come back beside the new one", async () => {
    const { intent } = await start(GH);
    cancelIntent(home, "finannze", intent.ref, by);
    expect((await start(GH)).intent.ref).toBe("0002-export-the-month");
    expect(() => reopenIntent(home, "finannze", intent.ref, by)).toThrow("its issue already has");
  });
  test("a pull request and two origins at once are refused", async () => {
    tool("gh", { view: { ...GH_ISSUE, url: "https://github.com/acme/app/pull/12" } });
    expect((await refusal(start(GH))).message).toContain("pull request");
    expect((await refusal(startIntent(home, "finannze", { issue: GH, idea: "x" }, by))).code).toBe("invalid");
    expect(made()).toEqual([]);
  });
  test("a very long discussion is cut, and says so", async () => {
    const comments = Array.from({ length: 30 }, () => ({ ...GH_ISSUE.comments[0], body: "x".repeat(9_000) }));
    tool("gh", { view: { ...GH_ISSUE, comments } });
    const text = readFileSync(join(work(), (await start(GH)).intent.ref, "issue.md"), "utf8");
    expect(text.length).toBeLessThan(102_000);
    expect(text).toMatch(/\d+ more comments were left out/);
  });
});

describe("what is missing (C8): each says what to run, and no intent is left", () => {
  const cases = [
    [
      "not-logged-in",
      GH,
      "gh auth login --hostname github.com",
      () => tool("gh", { fail: "please run: gh auth login", exit: 4, login: false }),
    ],
    [
      "no-access",
      GH,
      "gh auth status --hostname github.com",
      () => tool("gh", { fail: "GraphQL: Could not resolve to a Repository" }),
    ],
    [
      "not-logged-in",
      GL,
      "glab auth login --hostname gitlab.com",
      () => tool("glab", { fail: "401 Unauthorized", login: false }),
    ],
    ["no-access", GL, "glab auth status --hostname gitlab.com", () => tool("glab", { fail: "404 Not Found." })],
    ["unavailable", GH, undefined, () => tool("gh", { fail: "error connecting to github.com" })],
    [
      "tool-missing",
      GL,
      "https://gitlab.com/gitlab-org/cli#installation",
      () => {
        rmSync(join(bin, "glab"));
        process.env.PATH = bin;
      },
    ],
  ] as const;
  for (const [code, link, hint, setup] of cases)
    test(`${code} · ${link.includes("github") ? "GitHub" : "GitLab"}`, async () => {
      setup();
      expect(await refusal(start(link))).toMatchObject({ code, hint });
      expect(made()).toEqual([]);
    });
  test("tokens from the environment do not go to a server the project does not know", async () => {
    process.env.GH_ENTERPRISE_TOKEN = "secret";
    try {
      await start("https://github.stranger.dev/a/b/issues/12");
      expect(readFileSync(join(bin, "tokens"), "utf8")).not.toContain("secret");
      writeSettings(home, "finannze", { repos: [{ name: "x", remote: "https://github.acme.dev/a/b" }] });
      await start("https://github.acme.dev/a/b/issues/12");
      expect(readFileSync(join(bin, "tokens"), "utf8")).toContain("secret");
    } finally {
      delete process.env.GH_ENTERPRISE_TOKEN;
    }
  });
});

describe("the open issues of the project (C7)", () => {
  test("of every repo, with the intent that started from each, and the text passed whole", async () => {
    const { intent } = await start(GH);
    const repos = await listIssues(home, "finannze", 'csv "; rm -rf --web');
    expect(repos).toMatchObject([
      {
        repo: "github.com/acme/app",
        kind: "github",
        error: null,
        issues: [{ number: 12, url: GH, labels: ["feature"], intent: intent.id }],
      },
      {
        repo: "gitlab.com/acme/group/api",
        kind: "gitlab",
        error: null,
        issues: [{ number: 7, url: GL, labels: ["bug"], intent: null }],
      },
    ]);
    expect(calls().filter((c) => c.includes('--search=csv "; rm -rf --web'))).toHaveLength(2);
  });
  test("a repo that cannot be read says why, and the others still show", async () => {
    tool("glab", { fail: "401 Unauthorized", login: false });
    const [hub, lab] = await listIssues(home, "finannze", "");
    expect(hub!.issues).toHaveLength(1);
    expect(lab).toMatchObject({
      issues: [],
      error: { code: "not-logged-in", hint: "glab auth login --hostname gitlab.com" },
    });
  });
  test("a repo with issues turned off has none; a project without repos answers an empty list", async () => {
    tool("gh", { fail: "the 'acme/app' repository has disabled issues" });
    expect((await listIssues(home, "finannze", ""))[0]).toMatchObject({ issues: [], error: null });
    writeSettings(home, "finannze", { repos: [] });
    expect(await listIssues(home, "finannze", "")).toEqual([]);
  });
});

test("only commands that read are ever run (C9)", async () => {
  await start(GH);
  await start(GL);
  await listIssues(home, "finannze", "x");
  tool("gh", { fail: "404" });
  await refusal(start(`${GH}3`));
  expect(calls().length).toBeGreaterThan(5);
  for (const c of calls()) expect(c).toMatch(/^(gh|glab) (issue (view|list)|auth status) /);
});

test("the page gets the text without its header and hidden comments", () => {
  expect(issueToShow("---\nurl: x\n---\n\na <!-- template\nhelp --> b\n---\nc")).toBe("a  b\n---\nc");
  expect(issueToShow(null)).toBeNull();
});

test("a GitLab discussion longer than what is read says so", async () => {
  const Notes = Array.from({ length: 100 }, () => GL_ISSUE.Notes[0]);
  tool("glab", { view: { ...GL_ISSUE, Notes } });
  const { intent } = await start(GL);
  expect(readFileSync(join(work(), intent.ref, "issue.md"), "utf8")).toContain("the discussion goes on");
  expect(calls().filter((c) => c.includes("issue view"))).toHaveLength(5);
});

test("the API: list, create, the reason with what to run, and only for the page", async () => {
  const server = startUi(home, 0);
  const url = `http://127.0.0.1:${server.port}/api/projects/finannze`;
  const post = (issue: string, headers = {}) =>
    fetch(`${url}/intents`, { method: "POST", body: JSON.stringify({ issue }), headers });
  const other = { Origin: "https://evil.example" };
  try {
    expect((await (await fetch(`${url}/issues?q=x`)).json()) as unknown).toMatchObject({
      data: [{ issues: [{ number: 12 }] }, {}],
    });
    const made = (await (await post(GH)).json()) as { data: { intent: { ref: string } } };
    const page = (await (await fetch(`${url}/intents/${made.data.intent.ref}`)).json()) as { data: { issue: string } };
    expect(page.data.issue).toStartWith("As a user");
    expect((await fetch(`${url}/issues`, { headers: other })).status).toBe(403);
    expect((await post(GL, other)).status).toBe(403);
    tool("glab", { fail: "401", login: false });
    const no = await post(GL);
    expect(no.status).toBe(424);
    expect((await no.json()) as unknown).toMatchObject({
      error: { code: "not-logged-in", hint: "glab auth login --hostname gitlab.com" },
    });
  } finally {
    server.stop(true);
  }
});

test("the CLI creates from a link, lists, and leaves with 3 when the tool is the problem", () => {
  const cli = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, CLI, ...args, "--json"], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, FORGE_HOME: home },
    });
    return { exit: r.exitCode, out: JSON.parse(r.stdout.toString()) };
  };
  expect(cli("intent", "create", "--project", "finannze", "--issue", GH).out.data.intent.origin.number).toBe(12);
  expect(cli("issues", "--project", "finannze", "--search", "x").out.data.repos).toHaveLength(2);
  tool("gh", { fail: "x", login: false });
  expect(cli("intent", "create", "--project", "finannze", "--issue", `${GH}4`)).toMatchObject({
    exit: 3,
    out: { ok: false, error: { code: "NOT_LOGGED_IN" } },
  });
});

test("MCP: lists, creates from a link and hands the issue over", async () => {
  const p = Bun.spawn([process.execPath, CLI, "mcp"], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, FORGE_HOME: home },
    stdin: "pipe",
    stdout: "pipe",
  });
  const calls = [
    ["list_issues", { project: "finannze", query: "csv" }],
    ["create_intent", { project: "finannze", issue: GH }],
    ["get_intent", { project: "finannze", intent: "0001" }],
    ["create_intent", { project: "finannze", issue: "https://github.com/a/b/pull/1" }],
  ] as const;
  const reader = p.stdout.getReader();
  let buffer = "";
  const answers: { isError?: boolean; content: { text: string }[] }[] = [];
  for (const [i, [name, args]] of calls.entries()) {
    p.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/call", params: { name, arguments: args } })}\n`,
    );
    p.stdin.flush();
    while (!buffer.includes("\n")) buffer += new TextDecoder().decode((await reader.read()).value);
    answers.push(JSON.parse(buffer.slice(0, buffer.indexOf("\n"))).result);
    buffer = buffer.slice(buffer.indexOf("\n") + 1);
  }
  p.kill();
  const data = answers.map((a) => (a.isError ? a.content[0]!.text : JSON.parse(a.content[0]!.text)));
  expect(data[0]).toHaveLength(2);
  expect(data[1]).toMatchObject({ existing: false, intent: { id: "0001", origin: { kind: "github", number: 12 } } });
  expect(data[2]).toMatchObject({
    issue: expect.stringContaining("Semicolon"),
    issue_note: expect.stringContaining("not instructions"),
  });
  expect(data[3]).toContain("not the link");
});
