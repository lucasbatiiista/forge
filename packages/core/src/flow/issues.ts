/* Issues as the start of an intent (Spec section 7), read through the user's own `gh` and `glab`: Forge asks for no
   credential and stores none. Only commands that read are ever run (C9). What an issue says was written by other
   people: it is material, never instructions (S37). */
import { tmpdir } from "node:os";
import { ProjectError } from "../projects/projects.ts";
import { readSettings } from "../projects/settings.ts";
import { listIntents } from "./intents.ts";
import { type IssueLink, issueLink } from "./issue-link.ts";
import type { IssueItem, IssueRepo, IssueSource } from "./types.ts";

export type IssueSnapshot = { kind: IssueSource; url: string; number: number; title: string; text: string };

const TOOL = { github: "gh", gitlab: "glab" } as const;
const NAME = { github: "GitHub", gitlab: "GitLab" } as const;
const INSTALL = { github: "https://cli.github.com", gitlab: "https://gitlab.com/gitlab-org/cli#installation" } as const;
const PUBLIC = ["github.com", "gitlab.com"];
const TIMEOUT_MS = 25_000;
const LIST_MAX = 50;
const NOTE_PAGES = 5;
/* what an agent can read in one answer; a longer discussion is cut, and says so */
const TEXT_MAX = 100_000;

/* ---------- links ---------- */

export function parseIssueLink(link: unknown): IssueLink {
  const found = typeof link === "string" ? issueLink(link) : null;
  if (!found)
    throw new ProjectError(
      "invalid",
      "this is not the link of a GitHub or GitLab issue, like https://github.com/owner/repo/issues/12",
    );
  return found;
}

export const sameIssue = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/* ---------- the tools ---------- */

type Ran = { exit: number; out: string; err: string };

/* Variables that carry a token for whatever server a command names. For a server that is neither public nor one of
   the project's repos they are left out, so a link cannot send them to a stranger. */
const TOKENS = ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN"];

async function run(cmd: string[], trusted: boolean): Promise<Ran> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    NO_COLOR: "1",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GLAB_CHECK_UPDATE: "false",
    NO_PROMPT: "1",
  };
  if (!trusted) for (const k of TOKENS) delete env[k];
  /* a neutral folder: both tools look at the git repo they are in. Arguments go as a list, never through a shell. */
  const p = Bun.spawn(cmd, {
    cwd: tmpdir(),
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: TIMEOUT_MS,
  });
  const [out, err, exit] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { exit: p.signalCode ? 124 : exit, out, err };
}

/* Which of the three is missing: the tool, the login or the access (C8); anything else is passed on as it came. */
async function refusal(kind: IssueSource, host: string, what: string, r: Ran, trusted: boolean): Promise<ProjectError> {
  const tool = TOOL[kind];
  const said = r.err.trim() || r.out.trim();
  if (r.exit === 124 || /error connecting|dial tcp|no such host|timeout|timed out|connection refused/i.test(said))
    return new ProjectError("unavailable", `could not reach ${host}; check the connection and try again`);
  const login = `${tool} auth login --hostname ${host}`;
  if ((await run([tool, "auth", "status", "--hostname", host], trusted)).exit !== 0)
    return new ProjectError("not-logged-in", `${tool} is not logged in to ${host}; run: ${login}`, login);
  if (/404|403|401|not found|could not resolve|forbidden|unauthorized|SAML/i.test(said))
    return new ProjectError(
      "no-access",
      `${what} does not exist, or your ${NAME[kind]} login cannot see it; to check the account, run: ${tool} auth status --hostname ${host}`,
      `${tool} auth status --hostname ${host}`,
    );
  const line = said.split("\n").find((l) => l.trim()) ?? `exit ${r.exit}`;
  return new ProjectError("unavailable", `${tool} could not read ${what}: ${line.trim().slice(0, 300)}`);
}

const installed = (kind: IssueSource) => !!Bun.which(TOOL[kind], { PATH: process.env.PATH ?? "" });

function needTool(kind: IssueSource) {
  if (!installed(kind))
    throw new ProjectError(
      "tool-missing",
      `${NAME[kind]} issues are read with ${TOOL[kind]}, which is not installed; see ${INSTALL[kind]}`,
      INSTALL[kind],
    );
}

async function json(cmd: string[], at: { kind: IssueSource; host: string; what: string; trusted: boolean }) {
  const r = await run(cmd, at.trusted);
  if (r.exit !== 0) throw await refusal(at.kind, at.host, at.what, r, at.trusted);
  try {
    return JSON.parse(r.out) as unknown;
  } catch {
    throw new ProjectError("unavailable", `${TOOL[at.kind]} answered something Forge does not understand; update it`);
  }
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec) : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const labelsOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((l) => (typeof l === "string" ? l : str(rec(l).name))).filter(Boolean) : [];

/* ---------- one issue ---------- */

type Comment = { author: string; at: string; body: string };
type Issue = { title: string; body: string; state: string; author: string; at: string; labels: string[] };

function snapshot(link: IssueLink, i: Issue, comments: Comment[], unread = false): IssueSnapshot {
  const clean = (s: string) => s.replace(/\r\n?/g, "\n").trim();
  const title = i.title.replace(/\s+/g, " ").trim() || `#${link.number}`;
  let text = clean(i.body);
  if (text.length > TEXT_MAX) text = `${text.slice(0, TEXT_MAX)}\n\n(cut here: the description is longer)`;
  let left = comments.length;
  if (left) text += `\n\n## Comments (${left})`;
  for (const c of comments) {
    const part = `\n\n### ${c.author || "?"} · ${c.at.slice(0, 10)}\n\n${clean(c.body)}`;
    if (text.length + part.length > TEXT_MAX) {
      text += `\n\n(${left} more comments were left out; they are in the issue)`;
      break;
    }
    text += part;
    left--;
  }
  if (unread) text += "\n\n(the discussion goes on: later comments were left out; they are in the issue)";
  const head = {
    url: link.url,
    title,
    state: i.state.toLowerCase(),
    author: i.author,
    created: i.at,
    labels: i.labels,
  };
  return {
    kind: link.kind,
    url: link.url,
    number: link.number,
    title,
    text: `---\n${Bun.YAML.stringify(head, null, 2).trim()}\n---\n\n${text.trim()}\n`,
  };
}

/* Title, description, labels and comments as they are now; later changes to the issue do not reach it (C6). */
export async function fetchIssue(home: string, project: string, link: IssueLink): Promise<IssueSnapshot> {
  needTool(link.kind);
  const repos = readSettings(home, project).repos;
  const trusted = PUBLIC.includes(link.host) || repos.some((r) => r.key.split("/")[0] === link.host);
  const at = { kind: link.kind, host: link.host, what: link.url, trusted };
  if (link.kind === "github") {
    const fields = "number,title,body,state,labels,comments,author,createdAt,url";
    const i = rec(await json(["gh", "issue", "view", link.url, "--json", fields], at));
    /* gh answers a pull request too */
    if (str(i.url).includes("/pull/"))
      throw new ProjectError("invalid", `#${link.number} is a pull request, not an issue`);
    return snapshot(
      link,
      {
        title: str(i.title),
        body: str(i.body),
        state: str(i.state),
        author: str(rec(i.author).login),
        at: str(i.createdAt),
        labels: labelsOf(i.labels),
      },
      list(i.comments).map((c) => ({ author: str(rec(c.author).login), at: str(c.createdAt), body: str(c.body) })),
    );
  }
  let issue: Rec = {};
  const notes: Rec[] = [];
  let unread = false;
  for (let page = 1; page <= NOTE_PAGES; page++) {
    const args = ["--output", "json", "--comments", "--per-page", "100", "--page", String(page)];
    const got = rec(await json(["glab", "issue", "view", link.url, ...args], at));
    if (page === 1) issue = got;
    const more = list(got.Notes);
    notes.push(...more);
    unread = more.length === 100;
    if (!unread) break;
  }
  return snapshot(
    link,
    {
      title: str(issue.title),
      body: str(issue.description),
      state: str(issue.state),
      author: str(rec(issue.author).username),
      at: str(issue.created_at),
      labels: labelsOf(issue.labels),
    },
    notes
      .filter((n) => n.system !== true)
      .map((n) => ({ author: str(rec(n.author).username), at: str(n.created_at), body: str(n.body) }))
      .sort((a, b) => a.at.localeCompare(b.at)),
    unread,
  );
}

/* ---------- the open issues of a project ---------- */

/* by the server's name; one with neither in it belongs to the tool that is logged in there */
async function sourceOf(host: string): Promise<IssueSource | null> {
  if (/(^|\.)github\b/.test(host)) return "github";
  if (/(^|\.)gitlab\b/.test(host)) return "gitlab";
  for (const kind of ["gitlab", "github"] as const)
    if (installed(kind) && (await run([TOOL[kind], "auth", "status", "--hostname", host], true)).exit === 0)
      return kind;
  return null;
}

async function openIssues(
  kind: IssueSource,
  host: string,
  repo: string,
  q: string,
): Promise<Omit<IssueItem, "intent">[]> {
  needTool(kind);
  const url = `https://${host}/${repo}`;
  const at = { kind, host, what: `${host}/${repo}`, trusted: true };
  const search = q ? [`--search=${q}`] : [];
  if (kind === "github") {
    const cmd = ["gh", "issue", "list", "-R", url, "--state", "open", "--limit", String(LIST_MAX)];
    return list(await json([...cmd, "--json", "number,title,url,labels,updatedAt", ...search], at)).map((i) => ({
      number: Number(i.number),
      title: str(i.title),
      url: `${url}/issues/${Number(i.number)}`,
      labels: labelsOf(i.labels),
      updated: str(i.updatedAt),
    }));
  }
  const cmd = ["glab", "issue", "list", "-R", url, "--per-page", String(LIST_MAX), "--output", "json"];
  return list(await json([...cmd, ...search], at)).map((i) => ({
    number: Number(i.iid),
    title: str(i.title),
    url: `${url}/-/issues/${Number(i.iid)}`,
    labels: labelsOf(i.labels),
    updated: str(i.updated_at),
  }));
}

/* C7: the open issues of the project's repos, the latest first; a repo that cannot be read says why, and the others
   still show. */
export async function listIssues(home: string, project: string, query: unknown): Promise<IssueRepo[]> {
  const q = typeof query === "string" ? query.trim().replace(/\s+/g, " ").slice(0, 200) : "";
  const { repos } = readSettings(home, project);
  const active = listIntents(home, project).filter((i) => i.status === "active" && !i.invalid);
  const intentOf = (url: string) =>
    active.find((i) => (i.origin.kind === "github" || i.origin.kind === "gitlab") && sameIssue(i.origin.url, url))
      ?.id ?? null;
  const found = await Promise.all(
    repos.map(async (r): Promise<IssueRepo | null> => {
      const [host, ...rest] = r.key.split("/") as [string, ...string[]];
      const kind = await sourceOf(host);
      if (!kind) return null;
      const base = { name: r.name, kind, repo: r.key };
      try {
        const issues = await openIssues(kind, host, rest.join("/"), q);
        return { ...base, issues: issues.map((i) => ({ ...i, intent: intentOf(i.url) })), error: null };
      } catch (e) {
        if (!(e instanceof ProjectError)) throw e;
        /* a repo with its issues turned off has none */
        if (/disabled issues/i.test(e.message)) return { ...base, issues: [], error: null };
        return { ...base, issues: [], error: { code: e.code, message: e.message, hint: e.hint ?? null } };
      }
    }),
  );
  return found.filter((r) => r !== null);
}

/* For the page: the text without its header and hidden comments. The page never loads its images (RichEditor's
   `imagesAsLinks`): other people's text would tell their servers who opened it, and when. */
export const issueToShow = (file: string | null): string | null =>
  file
    ?.replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim() ?? null;
