/* Basic git sync of ~/.forge (D104, D185, D186): everything but local/, each project by its sync level.
   Manual for now: "Sync now" commits this machine's changes, pulls with rebase and pushes. Credentials are the user's
   own git setup (SSH keys or a credential helper); Forge never stores or asks for them, and git never prompts. */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readMachineName } from "../harbor/home.ts";
import type { SyncLevel } from "../harbor/settings.ts";
import { readUserName } from "../profile/profile.ts";

export class SyncError extends Error {
  constructor(public code: "invalid-remote" | "already-on" | "not-on" | "no-git" | "git-failed" | "conflict", message: string, public files?: string[]) {
    super(message);
  }
}

export type SyncStatus = {
  enabled: boolean;
  remote: string | null;
  changes: number;
  ahead: number;
  last: { at: string; ok: boolean; message?: string } | null;
};

const BRANCH = "main";
const REMOTE_RE = /^(https:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/|\/)\S+$/;
const stateFile = (home: string) => join(home, "local", "sync.json");

/* never show credentials that an https remote may carry */
export const maskRemote = (url: string) => url.replace(/^(https?:\/\/)[^@/]+@/, "$1");
const mask = (text: string) => text.replace(/(https?:\/\/)[^@\s/]+@/g, "$1");

async function git(home: string, args: string[], timeoutMs = 90_000): Promise<{ code: number; out: string; err: string }> {
  let proc;
  try {
    proc = Bun.spawn(["git", ...args], {
      cwd: home,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes", LC_ALL: "C" },
    });
  } catch {
    throw new SyncError("no-git", "git is not installed on this machine");
  }
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out: out.trim(), err: mask(err.trim()) };
}

async function must(home: string, args: string[]): Promise<string> {
  const r = await git(home, args);
  if (r.code !== 0) throw new SyncError("git-failed", lastLine(r.err || r.out) || `git ${args[0]} failed`);
  return r.out;
}

const lastLine = (s: string) => s.split("\n").map((l) => l.replace(/^(fatal|error): /, "").trim()).filter(Boolean).pop() ?? "";

const isOn = (home: string) => existsSync(join(home, ".git"));

function record(home: string, ok: boolean, message?: string) {
  mkdirSync(join(home, "local"), { recursive: true });
  writeFileSync(stateFile(home), JSON.stringify({ at: new Date().toISOString(), ok, ...(message ? { message } : {}) }) + "\n");
}

function readLast(home: string): SyncStatus["last"] {
  try {
    const o = JSON.parse(readFileSync(stateFile(home), "utf8"));
    return typeof o.at === "string" ? { at: o.at, ok: !!o.ok, ...(typeof o.message === "string" ? { message: o.message } : {}) } : null;
  } catch {
    return null;
  }
}

/* read straight from the project's config.yaml: a project that is not valid (no pulse) must still keep its level */
function syncLevel(home: string, id: string): SyncLevel {
  try {
    const m = readFileSync(join(home, "projects", id, "config.yaml"), "utf8").match(/^sync:\s*["']?(full|index|none)["']?\s*$/m);
    return (m?.[1] as SyncLevel | undefined) ?? "full";
  } catch {
    return "full";
  }
}

/* .gitignore is Forge's: local/ never leaves the machine; `index` projects send only their pulse; `none` nothing (D185) */
export function renderIgnore(home: string): string {
  const lines = ["# Managed by Forge: sync levels per project (D185). Changes here are overwritten.", "local/", ".DS_Store", ""];
  const dir = join(home, "projects");
  const ids = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : [];
  for (const id of ids) {
    const level = syncLevel(home, id);
    if (level === "none") lines.push(`# ${id}: nothing`, `projects/${id}/`);
    if (level === "index") lines.push(`# ${id}: only the pulse`, `projects/${id}/*`, `!projects/${id}/pulse.md`);
  }
  return lines.join("\n") + "\n";
}

async function stageAll(home: string, machine: string, message: string): Promise<boolean> {
  writeFileSync(join(home, ".gitignore"), renderIgnore(home));
  /* rebuild the index so a project whose level went down stops being tracked */
  await git(home, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "."]);
  await must(home, ["add", "-A"]);
  const dirty = (await must(home, ["status", "--porcelain"])) !== "";
  if (dirty) await must(home, ["commit", "-q", "-m", `${message} (${machine})`]);
  return dirty;
}

async function ensureIdentity(home: string) {
  const email = await git(home, ["config", "user.email"]);
  if (email.code !== 0 || !email.out) {
    await must(home, ["config", "user.email", "forge@localhost"]);
    await must(home, ["config", "user.name", readUserName(home) ?? "Forge"]);
  }
}

export async function syncStatus(home: string): Promise<SyncStatus> {
  if (!isOn(home)) return { enabled: false, remote: null, changes: 0, ahead: 0, last: readLast(home) };
  const remote = await git(home, ["remote", "get-url", "origin"]);
  const status = await git(home, ["status", "--porcelain"]);
  const ahead = await git(home, ["rev-list", "--count", `origin/${BRANCH}..HEAD`]);
  return {
    enabled: remote.code === 0,
    remote: remote.code === 0 ? maskRemote(remote.out) : null,
    changes: status.code === 0 && status.out ? status.out.split("\n").length : 0,
    ahead: ahead.code === 0 ? Number(ahead.out) || 0 : 0,
    last: readLast(home),
  };
}

/* Turn sync on: a git repository in ~/.forge pointing at the dev's own (private) remote. If the remote already has
   Forge data (the other machine), both are merged; on a conflict nothing is left behind. */
export async function enableSync(home: string, remoteInput: unknown): Promise<SyncStatus> {
  const remote = typeof remoteInput === "string" ? remoteInput.trim() : "";
  if (!REMOTE_RE.test(remote)) throw new SyncError("invalid-remote", "use the repository's SSH or HTTPS address");
  if (isOn(home)) throw new SyncError("already-on", "sync is already on");
  const machine = readMachineName(home);
  try {
    await must(home, ["init", "-q", "-b", BRANCH]);
    await ensureIdentity(home);
    await stageAll(home, machine, "forge: start sync");
    await must(home, ["remote", "add", "origin", remote]);
    await must(home, ["fetch", "-q", "origin"]);
    const theirs = await git(home, ["rev-parse", "--verify", "-q", `origin/${BRANCH}`]);
    if (theirs.code === 0) {
      const merge = await git(home, ["merge", "-q", "--no-edit", "--allow-unrelated-histories", `origin/${BRANCH}`]);
      if (merge.code !== 0) {
        const files = (await git(home, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
        await git(home, ["merge", "--abort"]);
        throw new SyncError("conflict", "this machine and the remote changed the same files", files);
      }
    }
    await must(home, ["push", "-q", "-u", "origin", BRANCH]);
    record(home, true);
    return syncStatus(home);
  } catch (e) {
    rmSync(join(home, ".git"), { recursive: true, force: true });
    rmSync(join(home, ".gitignore"), { force: true });
    throw e;
  }
}

/* Sync now: commit this machine's changes, pull with rebase, push. A conflict stops before anything is lost: the
   local commit stays, the rebase is aborted and the files are named. */
export type Keep = "mine" | "theirs";

export async function runSync(home: string, keep?: Keep): Promise<SyncStatus & { sent: boolean; received: boolean }> {
  if (!isOn(home)) throw new SyncError("not-on", "sync is not on");
  const machine = readMachineName(home);
  try {
    const sent = await stageAll(home, machine, "forge sync");
    const before = (await git(home, ["rev-parse", "HEAD"])).out;
    /* after a conflict the dev picks a side; in a rebase "ours" is the remote and "theirs" this machine's commit */
    const side = keep === "mine" ? ["-X", "theirs"] : keep === "theirs" ? ["-X", "ours"] : [];
    const pull = await git(home, ["pull", "-q", "--rebase", ...side, "origin", BRANCH]);
    if (pull.code !== 0) {
      const files = (await git(home, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
      if (existsSync(join(home, ".git", "rebase-merge")) || existsSync(join(home, ".git", "rebase-apply"))) await git(home, ["rebase", "--abort"]);
      if (files.length) throw new SyncError("conflict", "this machine and the remote changed the same files", files);
      throw new SyncError("git-failed", lastLine(pull.err || pull.out) || "git pull failed");
    }
    const after = (await git(home, ["rev-parse", "HEAD"])).out;
    const received = before !== after; // a rebase with nothing new upstream leaves HEAD as it was
    await must(home, ["push", "-q", "origin", BRANCH]);
    record(home, true);
    return { ...(await syncStatus(home)), sent, received };
  } catch (e) {
    record(home, false, e instanceof Error ? e.message : String(e));
    throw e;
  }
}
