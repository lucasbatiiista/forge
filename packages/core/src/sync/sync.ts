/* Git sync of ~/.forge (D104, D106, D185, D186): everything but local/, each project by its sync level.
   Supports both manual "Sync now" and background auto-sync (~10 s after local edits + periodic remote check, default 10 min).
   Credentials are the user's own git setup (SSH keys or a credential helper); Forge never stores or asks for them,
   and git never prompts. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { avatarFile, readUserName, writeTomlSection } from "../profile/profile.ts";
import { looseIds, looseRoot } from "../projects/areas.ts";
import { tooBigToSync } from "../projects/files.ts";
import { homeSignature, readMachineName } from "../projects/home.ts";
import type { SyncLevel } from "../projects/settings.ts";
import { hasProgram } from "../system.ts";

export class SyncError extends Error {
  constructor(
    public code: "invalid-remote" | "already-on" | "not-on" | "no-git" | "git-failed" | "conflict",
    message: string,
    public files?: string[],
  ) {
    super(message);
  }
}

export const SYNC_INTERVAL_RANGE = [1, 120] as const;
export const SYNC_INTERVAL_DEFAULT = 10;

export type SyncStatus = {
  enabled: boolean;
  auto: boolean;
  intervalMinutes: number;
  intervalRange: readonly [number, number];
  running: boolean;
  remote: string | null;
  changes: number;
  ahead: number;
  last: { at: string; ok: boolean; message?: string; conflict?: string[] } | null;
};

const BRANCH = "main";
const REMOTE_RE = /^(https:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/|\/)\S+$/;
const stateFile = (home: string) => join(home, "local", "sync.json");

/* never show credentials that an https remote may carry */
export const maskRemote = (url: string) => url.replace(/^(https?:\/\/)[^@/]+@/, "$1");
const mask = (text: string) => text.replace(/(https?:\/\/)[^@\s/]+@/g, "$1");

async function git(
  home: string,
  args: string[],
  timeoutMs = 90_000,
): Promise<{ code: number; out: string; err: string }> {
  /* a function, so the type keeps the piped stdout/stderr that Bun infers from the options */
  const spawn = () =>
    Bun.spawn(["git", ...args], {
      cwd: home,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
        LC_ALL: "C",
      },
    });
  let proc: ReturnType<typeof spawn>;
  try {
    proc = spawn();
  } catch {
    throw new SyncError("no-git", "git is not installed on this machine");
  }
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { code, out: out.trim(), err: mask(err.trim()) };
}

async function must(home: string, args: string[]): Promise<string> {
  const r = await git(home, args);
  if (r.code !== 0) throw new SyncError("git-failed", lastLine(r.err || r.out) || `git ${args[0]} failed`);
  return r.out;
}

const lastLine = (s: string) =>
  s
    .split("\n")
    .map((l) => l.replace(/^(fatal|error): /, "").trim())
    .filter(Boolean)
    .pop() ?? "";

const isOn = (home: string) => existsSync(join(home, ".git"));
const inFlight = new Map<string, Promise<unknown>>();
export const isSyncRunning = (home: string) => inFlight.has(home);
/* resolves once no sync is running (its outcome does not matter here) */
export const syncIdle = async (home: string): Promise<void> => {
  await inFlight.get(home)?.catch(() => {});
};

/* [sync] auto & interval_minutes in config.toml (synced between machines; defaults to auto=true, 10 min) */
export function readSyncPrefs(home: string): { auto: boolean; intervalMinutes: number } {
  const file = join(home, "config.toml");
  if (!existsSync(file)) return { auto: true, intervalMinutes: SYNC_INTERVAL_DEFAULT };
  try {
    const parsed = Bun.TOML.parse(readFileSync(file, "utf8")) as {
      sync?: { auto?: unknown; interval_minutes?: unknown };
    };
    const auto = typeof parsed.sync?.auto === "boolean" ? parsed.sync.auto : true;
    const raw = parsed.sync?.interval_minutes;
    const n = typeof raw === "number" && Number.isFinite(raw) ? Math.round(raw) : SYNC_INTERVAL_DEFAULT;
    const intervalMinutes = Math.min(SYNC_INTERVAL_RANGE[1], Math.max(SYNC_INTERVAL_RANGE[0], n));
    return { auto, intervalMinutes };
  } catch {
    return { auto: true, intervalMinutes: SYNC_INTERVAL_DEFAULT };
  }
}

export function writeSyncPrefs(
  home: string,
  patch: { auto?: boolean; intervalMinutes?: number },
): { auto: boolean; intervalMinutes: number } {
  const cur = readSyncPrefs(home);
  const auto = patch.auto ?? cur.auto;
  let intervalMinutes = cur.intervalMinutes;
  if (patch.intervalMinutes !== undefined) {
    const n = Math.round(patch.intervalMinutes);
    if (!Number.isFinite(n) || n < SYNC_INTERVAL_RANGE[0] || n > SYNC_INTERVAL_RANGE[1]) {
      throw new SyncError(
        "invalid-remote",
        `interval must be between ${SYNC_INTERVAL_RANGE[0]} and ${SYNC_INTERVAL_RANGE[1]} minutes`,
      );
    }
    intervalMinutes = n;
  }
  writeTomlSection(
    join(home, "config.toml"),
    "sync",
    `auto = ${auto ? "true" : "false"}\ninterval_minutes = ${intervalMinutes}`,
  );
  return { auto, intervalMinutes };
}

function record(home: string, ok: boolean, message?: string, conflict?: string[]) {
  mkdirSync(join(home, "local"), { recursive: true });
  writeFileSync(
    stateFile(home),
    `${JSON.stringify({
      at: new Date().toISOString(),
      ok,
      ...(message ? { message } : {}),
      ...(conflict?.length ? { conflict } : {}),
    })}\n`,
  );
}

function readLast(home: string): SyncStatus["last"] {
  try {
    const o = JSON.parse(readFileSync(stateFile(home), "utf8"));
    return typeof o.at === "string"
      ? {
          at: o.at,
          ok: !!o.ok,
          ...(typeof o.message === "string" ? { message: o.message } : {}),
          ...(Array.isArray(o.conflict) ? { conflict: o.conflict.filter((x: unknown) => typeof x === "string") } : {}),
        }
      : null;
  } catch {
    return null;
  }
}

/* read straight from the project's config.yaml: a project that is not valid (no pulse) must still keep its level */
function syncLevel(home: string, id: string): SyncLevel {
  try {
    const m = readFileSync(join(home, "projects", id, "config.yaml"), "utf8").match(
      /^sync:\s*["']?(full|index|none)["']?\s*$/m,
    );
    return (m?.[1] as SyncLevel | undefined) ?? "full";
  } catch {
    return "full";
  }
}

/* .gitignore is Forge's: local/ never leaves the machine; `index` projects send only their pulse; `none` nothing (D185) */
export function renderIgnore(home: string): string {
  const lines = [
    "# Managed by Forge: sync levels per project (D185). Changes here are overwritten.",
    "local/",
    ".DS_Store",
    "",
  ];
  const dir = join(home, "projects");
  const ids = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
    : [];
  for (const id of ids) {
    const level = syncLevel(home, id);
    if (level === "none") lines.push(`# ${id}: nothing`, `projects/${id}/`);
    if (level === "index") lines.push(`# ${id}: only the pulse`, `projects/${id}/*`, `!projects/${id}/pulse.md`);
  }
  return `${lines.join("\n")}\n`;
}

/* a path as a .gitignore line: what it would read as a pattern, or drop, is escaped */
const literal = (path: string) => path.replace(/[[\]*?\\]/g, "\\$&").replace(/ $/, "\\ ");

/* Files too big for git, which are only on this machine: they go to git's own list for this copy (.git/info/exclude), never
   to .gitignore, which is synced, and where each machine would undo the other's. Lines that are not Forge's stay. */
const [BIG_START, BIG_END] = ["# forge: too big to sync", "# forge: end"];
function excludeBig(home: string) {
  const dir = join(home, "projects");
  const roots = [
    ...looseIds(home).map((id) => looseRoot(home, id)),
    ...(existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
      .filter((d) => d.isDirectory())
      .map((d) => join(dir, d.name)),
  ];
  const lines = roots.flatMap((root) => {
    const at = relative(home, root).split(sep).filter(Boolean);
    return tooBigToSync(root).map((path) => `/${[...at, literal(path)].join("/")}`);
  });
  const file = join(home, ".git", "info", "exclude");
  const old = existsSync(file) ? readFileSync(file, "utf8") : "";
  const start = old.indexOf(BIG_START);
  const end = old.indexOf(BIG_END, start);
  const rest = start < 0 || end < 0 ? old : old.slice(0, start) + old.slice(end + BIG_END.length).replace(/^\n/, "");
  const block = lines.length ? `${[BIG_START, ...lines, BIG_END].join("\n")}\n` : "";
  const next = `${rest}${rest && !rest.endsWith("\n") ? "\n" : ""}${block}`;
  if (next === old) return;
  mkdirSync(join(home, ".git", "info"), { recursive: true });
  writeFileSync(file, next);
}

async function stageAll(home: string, machine: string, message: string): Promise<boolean> {
  writeFileSync(join(home, ".gitignore"), renderIgnore(home));
  excludeBig(home);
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
  const { auto, intervalMinutes } = readSyncPrefs(home);
  const running = isSyncRunning(home);
  const on = isOn(home);
  /* without git it can only say that it is on: the page tells what is missing */
  if (!on || !hasProgram("git"))
    return {
      enabled: on,
      auto,
      intervalMinutes,
      intervalRange: SYNC_INTERVAL_RANGE,
      running,
      remote: null,
      changes: 0,
      ahead: 0,
      last: readLast(home),
    };
  const remote = await git(home, ["remote", "get-url", "origin"]);
  const status = await git(home, ["status", "--porcelain"]);
  const ahead = await git(home, ["rev-list", "--count", `origin/${BRANCH}..HEAD`]);
  return {
    enabled: remote.code === 0,
    auto,
    intervalMinutes,
    intervalRange: SYNC_INTERVAL_RANGE,
    running,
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
  /* single-flight per home: if a background auto-sync is already running, wait for it before starting another */
  const active = inFlight.get(home);
  if (active) await active.catch(() => {});

  const task = (async () => {
    const machine = readMachineName(home);
    try {
      const sent = await stageAll(home, machine, "forge sync");
      const before = (await git(home, ["rev-parse", "HEAD"])).out;
      /* after a conflict the dev picks a side; in a rebase "ours" is the remote and "theirs" this machine's commit */
      const side = keep === "mine" ? ["-X", "theirs"] : keep === "theirs" ? ["-X", "ours"] : [];
      /* a comment that arrives in a folder renamed here stays in the old one, which is read too (names.ts) */
      const pull = await git(home, [
        "-c",
        "merge.directoryRenames=false",
        "pull",
        "-q",
        "--rebase",
        ...side,
        "origin",
        BRANCH,
      ]);
      if (pull.code !== 0) {
        const files = (await git(home, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
        if (existsSync(join(home, ".git", "rebase-merge")) || existsSync(join(home, ".git", "rebase-apply")))
          await git(home, ["rebase", "--abort"]);
        if (files.length) throw new SyncError("conflict", "this machine and the remote changed the same files", files);
        throw new SyncError("git-failed", lastLine(pull.err || pull.out) || "git pull failed");
      }
      const after = (await git(home, ["rev-parse", "HEAD"])).out;
      const received = before !== after; // a rebase with nothing new upstream leaves HEAD as it was
      const aheadRes = await git(home, ["rev-list", "--count", `origin/${BRANCH}..HEAD`]);
      const needsPush = sent || (aheadRes.code === 0 && (Number(aheadRes.out) || 0) > 0);
      if (needsPush) await must(home, ["push", "-q", "origin", BRANCH]);
      record(home, true);
      return { ...(await syncStatus(home)), running: false, sent, received };
    } catch (e) {
      record(home, false, e instanceof Error ? e.message : String(e), e instanceof SyncError ? e.files : undefined);
      throw e;
    }
  })();

  inFlight.set(home, task);
  try {
    return await task;
  } finally {
    if (inFlight.get(home) === task) inFlight.delete(home);
  }
}

/* Background auto-sync coordinator (D106, D186): watches ~/.forge for local edits (~10 s debounce so rapid edits
   batch into one commit) and periodically checks the remote on the configured interval (default 10 minutes). Pauses
   automatically on a conflict until the dev resolves it manually. */
const AUTO_DEBOUNCE_MS = 10_000;

export function startAutoSync(home: string): () => void {
  const mtime = (f: string) => {
    try {
      return statSync(f).mtimeMs;
    } catch {
      return 0;
    }
  };
  const snap = () => `${homeSignature(home)}|${mtime(join(home, "config.toml"))}|${mtime(avatarFile(home))}`;

  let lastSnap = snap();
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let lastPeriodic = Date.now();

  const trigger = () => {
    if (!hasProgram("git")) return;
    if (!isOn(home) || !readSyncPrefs(home).auto || isSyncRunning(home)) return;
    if (readLast(home)?.conflict?.length) return; // wait for user to pick a side
    lastPeriodic = Date.now();
    runSync(home)
      .then(() => {
        lastSnap = snap();
      })
      .catch(() => {
        lastSnap = snap();
      });
  };

  const poll = setInterval(() => {
    const prefs = readSyncPrefs(home);
    if (!isOn(home) || !prefs.auto || isSyncRunning(home)) return;
    const cur = snap();
    if (cur !== lastSnap) {
      lastSnap = cur;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        trigger();
      }, AUTO_DEBOUNCE_MS);
      return;
    }
    const lastAt = readLast(home)?.at ? Date.parse(readLast(home)!.at) : 0;
    const since = Math.max(lastPeriodic, lastAt || 0);
    if (!debounce && Date.now() - since >= prefs.intervalMinutes * 60_000) trigger();
  }, 2000);

  return () => {
    clearInterval(poll);
    if (debounce) clearTimeout(debounce);
  };
}
