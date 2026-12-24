/* The documents (requirements and Spec) in one of the project's repos (S22-S27, C39): each version is a commit on the intent's own branch,
   written straight into git's database. The user's branch, files and index are never touched, nothing is fetched or
   pushed, and the repo's hooks do not run. Which version is which stays in intent.yaml, with its commit. */
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { expand, readSettings, tilde } from "../projects/settings.ts";
import type { DocKind, DocLocation, Missing } from "./types.ts";

export const DOC_FILE: Record<DocKind, string> = { prd: "prd.md", spec: "spec.md" };
export const DOC_NAME: Record<DocKind, string> = { prd: "the requirements", spec: "the Spec" };
const BRANCH_RE = /^[a-z]+\/\d{4,6}-[a-z0-9-]+\/intent$/;
const COMMIT_RE = /^[0-9a-f]{40,64}$/;

export const isBranch = (v: unknown): v is string => typeof v === "string" && BRANCH_RE.test(v);
export const isCommit = (v: unknown): v is string => typeof v === "string" && COMMIT_RE.test(v);
/* what a synced file says is checked before it gets to git */
export const isLocation = (v: unknown): v is DocLocation => {
  const l = v as DocLocation | null;
  return (
    !!l &&
    typeof l === "object" &&
    typeof l.repo === "string" &&
    typeof l.branch === "string" &&
    BRANCH_RE.test(l.branch) &&
    typeof l.path === "string" &&
    !l.path.split("/").some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git")
  );
};

/* ---------- git ---------- */

/* Forge may itself run inside a git hook, whose GIT_DIR would send these commands to another repo */
export const gitEnv = (extra: Record<string, string> = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_LAZY_FETCH: "1", // a partial clone would reach the network to read a file
  LC_ALL: "C",
  ...extra,
});

function git(dir: string, args: string[], more: { input?: string; env?: Record<string, string> } = {}) {
  const r = Bun.spawnSync(["git", "-C", dir, "-c", "core.hooksPath=/dev/null", ...args], {
    env: gitEnv(more.env),
    stdin: more.input === undefined ? "ignore" : new TextEncoder().encode(more.input),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  return { ok: r.exitCode === 0, out: r.stdout.toString(), why: r.stderr.toString().trim() };
}

function must(dir: string, args: string[], more?: Parameters<typeof git>[2]): string {
  const r = git(dir, args, more);
  if (!r.ok) throw new ProjectError("invalid", `git could not record the document: ${r.why || args[0]}`);
  return r.out.trim();
}

/* ---------- the project's repos, read once for each time the intents are read ---------- */

export type Repo = { key: string; name: string; dir: string; refs: Map<string, string> };
export type Repos = { get: (key: string) => Repo | null; name: (key: string) => string };

const LOCAL = "refs/heads/";
const REMOTE = "refs/remotes/origin/";

export function reposOf(home: string, project: string): Repos {
  let known: ReturnType<typeof readSettings>["repos"] | null = null;
  const seen = new Map<string, Repo | null>();
  const find = (key: string) => {
    known ??= readSettings(home, project).repos;
    return known.find((r) => r.key === key);
  };
  return {
    name: (key) => find(key)?.name ?? key.split("/").pop()!,
    get(key) {
      if (!seen.has(key)) {
        const r = find(key);
        const dir = r?.found && r.path ? expand(r.path) : null;
        const refs = dir
          ? git(dir, ["for-each-ref", "--format=%(refname) %(objectname)", `${LOCAL}*/*/intent`, `${REMOTE}*/*/intent`])
          : null;
        seen.set(
          key,
          r && dir && refs?.ok
            ? {
                key,
                name: r.name,
                dir,
                refs: new Map(
                  refs.out
                    .split("\n")
                    .filter(Boolean)
                    .map((l) => l.split(" ") as [string, string]),
                ),
              }
            : null,
        );
      }
      return seen.get(key)!;
    },
  };
}

/* the repo to write in, or why it cannot be */
export function needRepo(repos: Repos, key: string): Repo {
  const repo = repos.get(key);
  if (!repo)
    throw new ProjectError(
      "invalid",
      `the requirements of this project go to the repo ${repos.name(key)}, which is not on this machine; set its folder in the project's settings`,
    );
  return repo;
}

/* a commit never changes, so what was read from it stays read */
const texts = new Map<string, string | null>();
export function textAt(repo: Repo, commit: string, path: string, kind: DocKind): string | null {
  const file = `${path}/${DOC_FILE[kind]}`;
  const key = `${repo.dir}\0${commit}\0${file}`;
  const had = texts.get(key);
  if (had !== undefined) return had;
  const r = git(repo.dir, ["show", `${commit}:${file}`]);
  /* not here today can be here after a fetch */
  if (!r.ok) return null;
  if (texts.size > 300) texts.clear();
  const text = r.out.replaceAll("\r\n", "\n");
  texts.set(key, text);
  return text;
}

/* the one that has the others behind it: the two documents of an intent are commits of the same branch */
export const newestOf = (repo: Repo, commits: string[]): string | null =>
  commits.reduce<string | null>(
    (a, b) => (!a || (has(repo, a) && has(repo, b) && isAncestor(repo, a, b)) ? b : a),
    null,
  );

const has = (repo: Repo, commit: string) =>
  [...repo.refs.values()].includes(commit) || git(repo.dir, ["cat-file", "-e", `${commit}^{commit}`]).ok;
const isAncestor = (repo: Repo, a: string, b: string) =>
  a === b || git(repo.dir, ["merge-base", "--is-ancestor", a, b]).ok;

/* Where the intent's branch is: this machine's, or what was last fetched when that is all there is or is ahead. */
export type Head = { tip: string | null; local: string | null; diverged: boolean };
export function headOf(repo: Repo, branch: string): Head {
  const local = repo.refs.get(LOCAL + branch) ?? null;
  const remote = repo.refs.get(REMOTE + branch) ?? null;
  if (!local || !remote || local === remote) return { tip: local ?? remote, local, diverged: false };
  if (isAncestor(repo, remote, local)) return { tip: local, local, diverged: false };
  if (isAncestor(repo, local, remote)) return { tip: remote, local, diverged: false };
  return { tip: local, local, diverged: true };
}

/* What the branch says of the latest recorded version. `intent.yaml` can arrive (through the sync) before the commit
   does: a text that is only old or not here yet is never taken for a change, which would drop an approval. */
export type RepoDoc = { repo: Repo | null; head: Head | null; missing: Missing["why"] | null; outside: string | null };
export function docInRepo(
  repos: Repos,
  at: DocLocation,
  kind: DocKind,
  last: { commit?: string; hash: string },
  hashOf: (text: string) => string,
): RepoDoc {
  const repo = repos.get(at.repo);
  if (!repo) return { repo, head: null, missing: "repo", outside: null };
  const head = headOf(repo, at.branch);
  const clean = { repo, head, missing: null, outside: null };
  if (head.tip && head.tip === last.commit) return clean;
  const text = head.tip ? textAt(repo, head.tip, at.path, kind) : null;
  if (text !== null && hashOf(text) === last.hash) return clean;
  if (!last.commit || !has(repo, last.commit)) return { ...clean, missing: "commit" };
  if (text === null || isAncestor(repo, head.tip!, last.commit)) return clean;
  return { ...clean, outside: text };
}

export const missingText = (kind: DocKind, at: DocLocation, name: string, m: Missing): string =>
  m.why === "repo"
    ? `the text of ${DOC_NAME[kind]} is in the repo ${name}, branch ${at.branch}, and that repo has no folder on this machine; set it in the project's settings`
    : `the text of ${DOC_NAME[kind]} is not on this machine: it is in the repo ${name}, branch ${at.branch}, last written on ${m.machine}. Push that branch there and fetch it here`;

/* ---------- writing ---------- */

/* The default branch, as last fetched. Never the one the user happens to be on. */
function baseOf(repo: Repo): string | null {
  const head = git(repo.dir, ["symbolic-ref", "-q", `${REMOTE}HEAD`]).out.trim();
  for (const ref of [head, `${REMOTE}main`, `${REMOTE}master`, `${LOCAL}main`, `${LOCAL}master`]) {
    if (!ref) continue;
    const r = git(repo.dir, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]);
    if (r.ok) return r.out.trim();
  }
  return null;
}

function checkedOutAt(repo: Repo, branch: string): string | null {
  let dir = "";
  for (const l of must(repo.dir, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (l.startsWith("worktree ")) dir = l.slice(9);
    if (l === `branch ${LOCAL}${branch}`) return dir;
  }
  return null;
}

/* One version as a commit on the intent's branch, created from the default branch the first time. `before`: the last
   commit Forge made on it, for a branch that was deleted. `first`: this document has no version yet. The branch moves only if nobody moved it meanwhile. */
export function commitText(
  repo: Repo,
  at: DocLocation,
  kind: DocKind,
  text: string,
  message: string,
  from: { head: Head; before: string | null; first: boolean },
): string {
  const { dir } = repo;
  const { head, before, first } = from;
  if (head.diverged)
    throw new ProjectError(
      "stale",
      `the branch ${at.branch} of ${repo.name} went two ways, here and on its remote; join them in git first`,
    );
  const busy = checkedOutAt(repo, at.branch);
  if (busy)
    throw new ProjectError(
      "invalid",
      `the branch ${at.branch} is checked out in ${tilde(busy)}; switch that folder to another branch, so that Forge can write ${DOC_NAME[kind]} without changing its files`,
    );
  /* a branch left behind the last version goes on from it, so that no version is lost */
  const behind = !!before && (!head.tip || (has(repo, before) && isAncestor(repo, head.tip, before)));
  const main = first || !(before || head.tip) ? baseOf(repo) : null;
  const parent = (behind ? before : head.tip) ?? main;
  if (!parent)
    throw new ProjectError(
      "invalid",
      `${repo.name} has no main or master branch with a commit to start from; make its first commit, or fetch it`,
    );
  const file = `${at.path}/${DOC_FILE[kind]}`;
  if (first && main && git(dir, ["cat-file", "-e", `${main}:${file}`]).ok)
    throw new ProjectError("exists", `${repo.name} already has ${file}, from something else`);
  if (!git(dir, ["var", "GIT_AUTHOR_IDENT"]).ok || !git(dir, ["var", "GIT_COMMITTER_IDENT"]).ok)
    throw new ProjectError("invalid", "git does not know who you are; set user.name and user.email in git's config");

  const index = join(tmpdir(), `forge-index-${process.pid}-${randomUUID()}`);
  try {
    const own = { env: { GIT_INDEX_FILE: index } };
    const blob = must(dir, ["hash-object", "-w", "--stdin"], { input: text });
    must(dir, ["read-tree", parent], own);
    must(dir, ["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], own);
    const tree = must(dir, ["write-tree"], own);
    const commit = must(dir, ["commit-tree", tree, "-p", parent, "-F", "-"], { input: message });
    const moved = git(dir, [
      "update-ref",
      "-m",
      `forge: ${kind === "prd" ? "requirements" : "spec"}`,
      LOCAL + at.branch,
      commit,
      head.local ?? "",
    ]);
    if (!moved.ok)
      throw new ProjectError(
        "stale",
        `the branch ${at.branch} of ${repo.name} could not move: ${moved.why}; try again`,
      );
    repo.refs.set(LOCAL + at.branch, commit);
    return commit;
  } finally {
    for (const f of [index, `${index}.lock`]) if (existsSync(f)) rmSync(f, { force: true });
  }
}

/* ---------- where new ones go ---------- */

/* the numbers a repo already uses: its folders in the default branch, and the intents' branches (S6) */
export function numbersIn(repos: Repos, where: { repo: string; path: string }): number[] {
  const repo = repos.get(where.repo);
  if (!repo) return [];
  const branches = [...repo.refs.keys()].map((r) => /\/(\d{4,6})-[^/]+\/intent$/.exec(r)?.[1]);
  const parts = where.path.split("/");
  const n = parts.findIndex((p) => p.includes("{id}"));
  const base = baseOf(repo);
  const names = base
    ? git(repo.dir, ["ls-tree", "--name-only", `${base}:${parts.slice(0, n).join("/")}`]).out.split("\n")
    : [];
  const [before, after] = parts[n]!.split("{id}") as [string, string];
  const start = before.split("{slug}")[0]!;
  const folders = names.map((f) =>
    f.startsWith(start) ? new RegExp(`(?:^|\\D)(\\d{4,6})${after ? "(?:\\D|$)" : "$"}`).exec(f)?.[1] : undefined,
  );
  return [...branches, ...folders].flatMap((x) => (x ? [Number(x)] : []));
}
