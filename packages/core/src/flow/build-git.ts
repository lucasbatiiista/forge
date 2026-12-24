/* The construction's git (D16, D198): each work unit in a worktree of its own, under ~/.forge/local, on a branch made from
   the tip of the intent's. The user's folder, branch and index are never touched, the intent's branch is never checked out
   (its documents may be written there), nothing is fetched or pushed, and the repo's hooks do not run. */
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { gitEnv } from "./repo-docs.ts";

const LOCAL = "refs/heads/";
const REMOTE = "refs/remotes/origin/";

type Ran = { ok: boolean; out: string; why: string };
/* not Bun.spawnSync: a worktree of a large repo takes a while, and the page is served by this same process */
async function git(dir: string, args: string[], input?: string): Promise<Ran> {
  const p = Bun.spawn(["git", "-C", dir, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
    env: gitEnv(),
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, why] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { ok: (await p.exited) === 0, out, why: why.trim() };
}
async function must(dir: string, args: string[], input?: string): Promise<string> {
  const r = await git(dir, args, input);
  if (!r.ok) throw new ProjectError("invalid", `git ${args[0]} did not work: ${r.why.slice(0, 600)}`);
  return r.out.trim();
}

const commitOf = async (dir: string, ref: string): Promise<string | null> => {
  const r = await git(dir, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]);
  return r.ok ? r.out.trim() : null;
};
export const isAncestor = async (dir: string, a: string, b: string) =>
  a === b || (await git(dir, ["merge-base", "--is-ancestor", a, b])).ok;

/* the repo's own folder, from any one inside it */
export async function topOf(dir: string): Promise<string | null> {
  const r = await git(dir, ["rev-parse", "--show-toplevel"]);
  return r.ok ? r.out.trim() : null;
}
/* the repo a unit's folder belongs to */
export async function mainOf(path: string): Promise<string | null> {
  const r = await git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return r.ok ? r.out.trim() : null;
}
/* where a branch left the project's code */
export async function forkOf(dir: string, commit: string): Promise<string> {
  return must(dir, ["merge-base", await codeTip(dir), commit]);
}

/* The project's code as it is now: the default branch here, or as last fetched when that is ahead. */
export async function codeTip(dir: string): Promise<string> {
  const head = (await git(dir, ["symbolic-ref", "-q", "--short", `${REMOTE}HEAD`])).out.trim().replace(/^origin\//, "");
  for (const name of new Set([head, "main", "master"].filter(Boolean))) {
    const [here, there] = await Promise.all([commitOf(dir, LOCAL + name), commitOf(dir, REMOTE + name)]);
    if (!here && !there) continue;
    if (!here || !there) return (here ?? there)!;
    if (await isAncestor(dir, there, here)) return here;
    if (await isAncestor(dir, here, there)) return there;
    throw new ProjectError("stale", `the branch ${name} went two ways, here and on its remote; join them in git first`);
  }
  throw new ProjectError("invalid", "the repo has no main or master branch with a commit to start from");
}

export const branchTip = (dir: string, branch: string) => commitOf(dir, LOCAL + branch);

async function move(dir: string, branch: string, to: string, from: string | null) {
  /* only if nobody moved it meanwhile */
  await must(dir, ["update-ref", "-m", "forge: construction", LOCAL + branch, to, from ?? "0".repeat(to.length)]);
}

/* The intent's branch, made from the default one; what that one has of new comes in. Its documents may already be there. */
export async function intentBranch(dir: string, branch: string): Promise<string> {
  for (const who of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"])
    if (!(await git(dir, ["var", who])).ok)
      throw new ProjectError("invalid", "git does not know who you are; set user.name and user.email in git's config");
  const code = await codeTip(dir);
  const here = await branchTip(dir, branch);
  const from = here ?? (await commitOf(dir, REMOTE + branch));
  if (!here) await move(dir, branch, from ?? code, null);
  if (!from || (await isAncestor(dir, code, from))) return from ?? code;
  const joined = await joinIn(dir, branch, code, `Merge the latest code into ${branch}`);
  if (!joined)
    throw new ProjectError(
      "stale",
      `the branch ${branch} conflicts with the latest code of the repo; join them in git first`,
    );
  return joined;
}

/* `commit` into the branch, without checking it out. Null: they conflict, and nothing changed. */
export async function joinIn(dir: string, branch: string, commit: string, message: string): Promise<string | null> {
  const tip = await branchTip(dir, branch);
  if (!tip) throw new ProjectError("not-found", `the branch ${branch} is gone`);
  if (await isAncestor(dir, commit, tip)) return tip;
  const tree = await git(dir, ["merge-tree", "--write-tree", "--no-messages", tip, commit]);
  if (!tree.ok) {
    if (/^[0-9a-f]{40,64}\n/.test(tree.out)) return null;
    throw new ProjectError("invalid", `git could not merge: ${tree.why.slice(0, 600)}`);
  }
  const id = tree.out.trim().split("\n")[0]!;
  const made = await must(dir, ["commit-tree", id, "-p", tip, "-p", commit, "-F", "-"], message);
  await move(dir, branch, made, tip);
  return made;
}

/* ---------- a work unit's folder ---------- */

/* there already when the construction was cut in the middle: what was committed stays. `anew`: nothing was, yet. */
export async function openWorktree(dir: string, path: string, branch: string, from: string, anew: boolean) {
  if (existsSync(path)) {
    const on = await git(path, ["symbolic-ref", "-q", "--short", "HEAD"]);
    if (!anew && on.out.trim() === branch) return;
    await closeWorktree(dir, path);
  }
  mkdirSync(dirname(path), { recursive: true });
  await must(dir, ["worktree", "prune"]);
  const has = !anew && (await branchTip(dir, branch));
  await must(dir, ["worktree", "add", "-q", ...(has ? [path, branch] : ["-B", branch, path, from])]);
}
export async function closeWorktree(dir: string, path: string) {
  if (!existsSync(path)) return;
  if (!(await git(dir, ["worktree", "remove", "--force", path])).ok) rmSync(path, { recursive: true, force: true });
  await git(dir, ["worktree", "prune"]);
}
const headOfTree = (path: string) => must(path, ["rev-parse", "HEAD"]);

/* what is there and git neither has nor ignores; a folder with nothing of git in it is one entry */
export async function untracked(path: string): Promise<string[]> {
  const args = ["ls-files", "-o", "-z", "--exclude-standard", "--directory", "--no-empty-directory"];
  return (await must(path, args)).split("\0").filter(Boolean);
}
/* After a command of the project: what it changed or left is not the agent's work, which is always committed by then.
   `keep`: what the preparation left, which the tests may need. What git ignores stays (the dependencies). */
export async function tidy(path: string, keep: string[]) {
  await must(path, ["reset", "-q", "--hard"]);
  for (const f of await untracked(path)) if (!keep.includes(f)) rmSync(join(path, f), { recursive: true, force: true });
}

/* everything the agent left, as one commit; the same commit when it left nothing. `not`: what the preparation left. */
export async function commitAll(path: string, message: string, not: string[]): Promise<string> {
  const files = [".", ...not.map((f) => `:(exclude,literal)${f}`)].join("\0");
  await must(path, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], files);
  if (!(await git(path, ["diff", "--cached", "--quiet"])).ok)
    await must(path, ["commit", "-q", "--no-verify", "-F", "-"], message);
  return headOfTree(path);
}
export async function changedFiles(dir: string, from: string, to: string): Promise<string[]> {
  return (await must(dir, ["diff", "--name-only", "-z", "--no-renames", from, to])).split("\0").filter(Boolean);
}

/* each file with its hash: the lock of the acceptance tests. One that was taken out has none. */
export async function hashesOf(dir: string, commit: string, files: string[]): Promise<Record<string, string>> {
  if (!files.length) return {};
  const all = await must(dir, ["--literal-pathspecs", "ls-tree", "-r", "-z", commit, "--", ...files]);
  const found = new Map(
    all
      .split("\0")
      .filter(Boolean)
      .map((l) => [l.slice(l.indexOf("\t") + 1), l.split(/[ \t]/)[2]!] as const),
  );
  return Object.fromEntries(files.map((f) => [f, found.get(f) ?? ""]));
}
/* the locked files as they were in that commit */
export async function putBack(path: string, commit: string, files: string[]) {
  const now = await hashesOf(path, commit, files);
  const there = files.filter((f) => now[f]);
  if (there.length) await must(path, ["--literal-pathspecs", "checkout", "-q", commit, "--", ...there]);
  for (const f of files) if (!now[f]) await git(path, ["--literal-pathspecs", "rm", "-qf", "--", f]);
}

export type Size = { files: number; added: number; removed: number };
export async function sizeOf(dir: string, from: string, to: string): Promise<Size> {
  const lines = (await must(dir, ["diff", "--numstat", "--no-renames", from, to])).split("\n").filter(Boolean);
  const n = (v: string | undefined) => Number(v) || 0; // "-" for a binary
  return lines.reduce<Size>(
    (s, l) => {
      const [added, removed] = l.split("\t");
      return { files: s.files + 1, added: s.added + n(added), removed: s.removed + n(removed) };
    },
    { files: 0, added: 0, removed: 0 },
  );
}
/* `max`: in characters; what is left out is said by the caller */
export async function diffOf(dir: string, from: string, to: string, max: number) {
  const text = await must(dir, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", from, to]);
  return { text: text.slice(0, max), cut: text.length > max };
}
