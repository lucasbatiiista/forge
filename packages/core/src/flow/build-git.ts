/* The construction's git (D16, D198): each work unit in a worktree of its own, under ~/.forge/local, on a branch made from
   the tip of the intent's. The user's folder, branch and index are never touched, the intent's branch is never checked out
   (its documents may be written there), nothing is fetched or pushed, and the repo's hooks do not run. Only the closing
   goes further, when the user says so: into the main branch, and to the remote, then with the repo's hooks. */
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { hasProgram, holds } from "../system.ts";
import { gitEnv } from "./repo-docs.ts";

const LOCAL = "refs/heads/";
const REMOTE = "refs/remotes/origin/";

type Ran = { ok: boolean; out: string; why: string };
/* not Bun.spawnSync: a worktree of a large repo takes a while, and the page is served by this same process */
async function git(dir: string, args: string[], input?: string, hooks = false): Promise<Ran> {
  if (!hasProgram("git")) throw new ProjectError("tool-missing", "this needs git, which is not installed here");
  const quiet = hooks ? [] : ["-c", "core.hooksPath=/dev/null"];
  const p = Bun.spawn(["git", "-C", dir, ...quiet, "-c", "commit.gpgsign=false", ...args], {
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
export const codeTip = async (dir: string) => (await codeOf(dir)).tip;
export async function codeOf(dir: string): Promise<{ name: string; tip: string }> {
  const head = (await git(dir, ["symbolic-ref", "-q", "--short", `${REMOTE}HEAD`])).out.trim().replace(/^origin\//, "");
  for (const name of new Set([head, "main", "master"].filter(Boolean))) {
    const [here, there] = await Promise.all([commitOf(dir, LOCAL + name), commitOf(dir, REMOTE + name)]);
    if (!here && !there) continue;
    const at = (tip: string) => ({ name, tip });
    if (!here || !there) return at((here ?? there)!);
    if (await isAncestor(dir, there, here)) return at(here);
    if (await isAncestor(dir, here, there)) return at(there);
    throw new ProjectError("stale", `the branch ${name} went two ways, here and on its remote; join them in git first`);
  }
  throw new ProjectError("invalid", "the repo has no main or master branch with a commit to start from");
}

export const branchTip = (dir: string, branch: string) => commitOf(dir, LOCAL + branch);

async function move(dir: string, branch: string, to: string, from: string | null) {
  /* only if nobody moved it meanwhile */
  await must(dir, ["update-ref", "-m", "forge: construction", LOCAL + branch, to, from ?? "0".repeat(to.length)]);
}

export async function needIdentity(dir: string) {
  for (const who of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"])
    if (!(await git(dir, ["var", who])).ok)
      throw new ProjectError("invalid", "git does not know who you are; set user.name and user.email in git's config");
}

/* The intent's branch, made from the default one; what that one has of new comes in. Its documents may already be there. */
export async function intentBranch(dir: string, branch: string): Promise<string> {
  await needIdentity(dir);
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
  const made = await joined(dir, branch, commit, message);
  if (made) await moveTo(dir, branch, made);
  return made;
}
/* the same without moving the branch: with several repos, each is known to fit before the first one moves */
export async function joined(dir: string, branch: string, commit: string, message: string): Promise<string | null> {
  const tip = await branchTip(dir, branch);
  if (!tip) throw new ProjectError("not-found", `the branch ${branch} is gone`);
  if (await isAncestor(dir, commit, tip)) return tip;
  return mergeOf(dir, tip, commit, message);
}
export async function moveTo(dir: string, branch: string, to: string) {
  const tip = await branchTip(dir, branch);
  if (tip !== to) await move(dir, branch, to, tip);
}
async function mergeOf(dir: string, tip: string, commit: string, message: string): Promise<string | null> {
  const tree = await git(dir, ["merge-tree", "--write-tree", "--no-messages", tip, commit]);
  if (!tree.ok) {
    if (/^[0-9a-f]{40,64}\n/.test(tree.out)) return null;
    throw new ProjectError("invalid", `git could not merge: ${tree.why.slice(0, 600)}`);
  }
  const id = tree.out.trim().split("\n")[0]!;
  return must(dir, ["commit-tree", id, "-p", tip, "-p", commit, "-F", "-"], message);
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
  /* the whole tree, and not the files as arguments: a refactor locks every test of the repo */
  const all = await must(dir, ["ls-tree", "-r", "-z", commit]);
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
  const gone = files.filter((f) => !now[f]);
  const from = ["--pathspec-from-file=-", "--pathspec-file-nul"];
  if (there.length) await must(path, ["--literal-pathspecs", "checkout", "-q", commit, ...from], there.join("\0"));
  if (gone.length) await must(path, ["--literal-pathspecs", "rm", "-qf", "--ignore-unmatch", ...from], gone.join("\0"));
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
/* `max`: in characters; what is left out is said by the caller. `under`: the repo's name, when there are several. */
export async function diffOf(dir: string, from: string, to: string, max: number, under = "") {
  const at = under ? [`--src-prefix=a/${under}/`, `--dst-prefix=b/${under}/`] : ["--src-prefix=a/", "--dst-prefix=b/"];
  const text = await must(dir, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", ...at, from, to]);
  return { text: text.slice(0, max), cut: text.length > max };
}

/* one file of an agent's folder as a commit of its own; nothing when it is not there */
export async function commitFiles(path: string, files: string[], message: string): Promise<string> {
  await must(path, ["--literal-pathspecs", "add", "--", ...files]);
  if (!(await git(path, ["diff", "--cached", "--quiet"])).ok)
    await must(path, ["commit", "-q", "--no-verify", "-F", "-"], message);
  return headOfTree(path);
}
export const trackedFiles = async (dir: string, commit: string) =>
  (await must(dir, ["ls-tree", "-r", "-z", "--name-only", commit])).split("\0").filter(Boolean);

/* a folder with a commit in it, on no branch: where the whole is checked and tried */
export async function openAt(dir: string, path: string, commit: string) {
  if (existsSync(path)) {
    if ((await git(path, ["rev-parse", "HEAD"])).out.trim() === commit) return;
    await closeWorktree(dir, path);
  }
  mkdirSync(dirname(path), { recursive: true });
  await must(dir, ["worktree", "prune"]);
  await must(dir, ["worktree", "add", "-q", "--detach", path, commit]);
}

/* ---------- a repo that does not exist yet ---------- */

/* what never goes in the first commit, whatever the folder has */
const PRIVATE = [
  "node_modules/",
  ".env",
  ".env.*",
  "!.env.example",
  "!.env.sample",
  "*.pem",
  "*.key",
  "id_rsa*",
  "credentials.json",
  "secrets.*",
];
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
const same = (a: string, b: string) => holds(a, b) && holds(b, a);
/* the nearest folder there is, from this one up */
const nearest = (p: string): string => (existsSync(p) || dirname(p) === p ? p : nearest(dirname(p)));

export type FolderState = {
  state: "repo" | "new" | "files" | "inside" | "cannot";
  files: string[];
  out: string[];
};
/* What a repo in this folder would be. `within`: the project's folder; a repo around that one is not in the way.
   Null for one that is not in it: then only one that is the user's whole home is not. */
export async function folderState(path: string, within: string | null): Promise<FolderState> {
  try {
    const from = nearest(path);
    accessSync(from, constants.R_OK | constants.W_OK);
    readdirSync(from);
    return await look(path, within);
  } catch {
    /* a file, or what this user cannot read or write */
    return { state: "cannot", files: [], out: [] };
  }
}
async function look(path: string, within: string | null): Promise<FolderState> {
  const none = { files: [], out: [] };
  const top = await topOf(nearest(path));
  if (top && same(real(top), real(path))) {
    if (await commitOf(path, "HEAD")) return { state: "repo", ...none };
  } else if (top && (within ? holds(real(within), real(top)) : !same(real(top), real(homedir()))))
    return { state: "inside", ...none };
  if (!existsSync(path)) return { state: "new", ...none };
  if (reposIn(path)) return { state: "inside", ...none };
  if (!readdirSync(path).some((f) => f !== ".git")) return { state: "new", ...none };
  /* git itself says what would go in, from a repo that is thrown away */
  const tmp = mkdtempSync(join(tmpdir(), "forge-look-"));
  try {
    await must(tmp, ["init", "-q", "--bare", tmp]);
    leaveOut(join(tmp, "info", "exclude"));
    const list = async (more: string[]) =>
      (await must(path, ["--git-dir", tmp, "--work-tree", path, "ls-files", "-o", "-z", "--directory", ...more]))
        .split("\0")
        .filter((f) => f && f !== ".git/");
    const [files, out] = await Promise.all([
      list(["--exclude-standard", "--no-empty-directory"]),
      list(["--ignored", "--exclude-standard"]),
    ]);
    return files.length
      ? { state: "files", files: files.slice(0, 200), out: out.slice(0, 200) }
      : { state: "new", files, out };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
function reposIn(path: string, depth = 0): boolean {
  return readdirSync(path, { withFileTypes: true }).some(
    (d) =>
      d.isDirectory() &&
      d.name !== ".git" &&
      d.name !== "node_modules" &&
      (existsSync(join(path, d.name, ".git")) || (depth < 2 && reposIn(join(path, d.name), depth + 1))),
  );
}
const leaveOut = (file: string) => {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${PRIVATE.join("\n")}\n`);
};

/* The folder becomes a repo with a first commit, of what it has. Cut in the middle, it goes on from there. */
export async function startRepo(path: string): Promise<void> {
  mkdirSync(path, { recursive: true });
  if (!existsSync(join(path, ".git"))) {
    await must(path, ["init", "-q", "-b", "main"]);
    leaveOut(join(path, ".git", "info", "exclude"));
  }
  if (await commitOf(path, "HEAD")) return;
  await must(path, ["add", "-A"]);
  await must(path, ["commit", "-q", "--no-verify", "--allow-empty", "-m", `chore: start ${basename(path)}`]);
}

/* ---------- into the main branch ---------- */

/* the folder of the user that has the branch checked out */
async function checkoutOf(dir: string, branch: string): Promise<string | null> {
  const all = await must(dir, ["worktree", "list", "--porcelain"]);
  for (const w of all.split("\n\n"))
    if (w.split("\n").includes(`branch ${LOCAL}${branch}`)) return /^worktree (.+)$/m.exec(w)?.[1] ?? null;
  return null;
}
/* Why the main branch cannot take a merge here now: the user has it open with changes of theirs. */
export async function busyMain(dir: string): Promise<string | null> {
  const at = await checkoutOf(dir, (await codeOf(dir)).name);
  if (!at) return null;
  const changed = await must(at, ["status", "--porcelain", "--untracked-files=no"]);
  return changed ? at : null;
}
/* The intent's branch into the main one, here. In the folder that has it open git itself brings the files up to date, and
   refuses when it would write over something that is there. Null: they conflict. */
export async function landHere(
  dir: string,
  branch: string,
  message: string,
): Promise<{ name: string; commit: string } | null> {
  const { name, tip } = await codeOf(dir);
  const commit = await branchTip(dir, branch);
  if (!commit) throw new ProjectError("not-found", `the branch ${branch} is gone`);
  const made = (await isAncestor(dir, commit, tip)) ? tip : await mergeOf(dir, tip, commit, message);
  if (!made) return null;
  const at = await checkoutOf(dir, name);
  if (at) {
    const busy = await busyMain(dir);
    if (busy)
      throw new ProjectError(
        "invalid",
        `the folder ${busy} has changes that are not committed, in the branch ${name}; commit them or put them away, and try again`,
      );
    await must(at, ["merge", "-q", "--ff-only", made]);
  } else {
    const here = await branchTip(dir, name);
    if (here !== made) await move(dir, name, made, here);
  }
  return { name, commit: made };
}
/* to the remote, with the repo's own hooks; never by force */
export async function pushTo(dir: string, branch: string): Promise<string | null> {
  const r = await git(dir, ["push", "-q", "-u", "origin", `${LOCAL}${branch}:${LOCAL}${branch}`], undefined, true);
  return r.ok ? null : r.why.slice(-600) || "git did not say why";
}
/* what the remote has of the main branch now, after a merge done there */
export const fetchMain = async (dir: string, branch: string) =>
  (await git(dir, ["fetch", "-q", "origin", `+${LOCAL}${branch}:${REMOTE}${branch}`])).ok;
