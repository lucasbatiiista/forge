/* Updates (D193): releases are GitHub Releases of the code repository, tagged `core-v<version>`, with one binary per
   platform and a SHA256SUMS file. `forge update` replaces the running binary; `forge ui` checks on an interval set in
   Settings (`[updates] check`, `interval_minutes` in config.toml; default once a day), and Settings can check now. A private repository is reached with the `gh` sign-in or
   GITHUB_TOKEN; a public one needs nothing. The UI's Update button installs and restarts `forge ui` in place (D206). */

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { writeTomlSection } from "../profile/profile.ts";

export const RELEASE_REPO = process.env.FORGE_RELEASE_REPO ?? "lucasbatiiista/forge";
const API = process.env.FORGE_RELEASE_API ?? "https://api.github.com";
const TAG_PREFIX = "core-v";

export class UpdateError extends Error {
  constructor(
    readonly code: "from-source" | "unreachable" | "not-found" | "no-asset" | "bad-checksum" | "no-permission",
    message: string,
  ) {
    super(message);
  }
}

/* read at load: after the binary is replaced, Linux may report the running one as "… (deleted)" */
const EXEC_PATH = process.execPath;

export const currentVersion = (): string => pkg.version;
/* a binary built by scripts/build.ts; from source, updating is git pull + bun run install-local */
export const isCompiled = (): boolean => process.env.FORGE_COMPILED === "1";

const TARGETS: Record<string, string> = {
  "linux-x64": "forge-linux-x64",
  "linux-arm64": "forge-linux-arm64",
  "darwin-x64": "forge-darwin-x64",
  "darwin-arm64": "forge-darwin-arm64",
  "win32-x64": "forge-windows-x64.exe",
};
export const assetName = (platform: string = process.platform, arch: string = process.arch): string | null =>
  TARGETS[`${platform}-${arch}`] ?? null;

/* semver without pre-release ordering: 0.10.0 > 0.9.1 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

let tokenCache: string | null | undefined;
function token(): string | null {
  if (tokenCache !== undefined) return tokenCache;
  tokenCache = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  if (!tokenCache)
    try {
      const r = Bun.spawnSync(["gh", "auth", "token"], { stdout: "pipe", stderr: "ignore", timeout: 3000 });
      tokenCache = r.exitCode === 0 ? r.stdout.toString().trim() || null : null;
    } catch {
      tokenCache = null; // no gh
    }
  return tokenCache;
}

type Asset = { name: string; api: string; download: string };
export type Release = { tag: string; version: string; page: string; assets: Asset[] };

async function api(path: string, auth: boolean): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "forge-cli" };
  const tok = auth ? token() : null;
  if (tok) headers.Authorization = `Bearer ${tok}`;
  try {
    return await fetch(`${API}${path}`, { headers, signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new UpdateError("unreachable", "GitHub did not answer");
  }
}

/* the newest published core release */
export async function latestRelease(): Promise<Release> {
  const path = `/repos/${RELEASE_REPO}/releases?per_page=30`;
  let r = await api(path, false);
  if ((r.status === 404 || r.status === 403) && token()) r = await api(path, true); // private repo, or rate limit
  if (r.status === 404)
    throw new UpdateError(
      "not-found",
      `no releases reachable at ${RELEASE_REPO} (private? sign in with \`gh auth login\`)`,
    );
  if (!r.ok) throw new UpdateError("unreachable", `GitHub answered ${r.status}`);
  const list = (await r.json()) as {
    tag_name: string;
    draft: boolean;
    prerelease: boolean;
    html_url: string;
    assets: { name: string; url: string; browser_download_url: string }[];
  }[];
  const rel = list.find((x) => !x.draft && !x.prerelease && x.tag_name.startsWith(TAG_PREFIX));
  if (!rel) throw new UpdateError("not-found", `no ${TAG_PREFIX}* release at ${RELEASE_REPO}`);
  return {
    tag: rel.tag_name,
    version: rel.tag_name.slice(TAG_PREFIX.length),
    page: rel.html_url,
    assets: rel.assets.map((a) => ({ name: a.name, api: a.url, download: a.browser_download_url })),
  };
}

async function download(a: Asset): Promise<Uint8Array> {
  try {
    let r = await fetch(a.download, { headers: { "User-Agent": "forge-cli" }, signal: AbortSignal.timeout(300_000) });
    const tok = r.ok ? null : token();
    if (tok) {
      /* private repo: the API answers with a redirect to signed storage, which must not get the token */
      const first = await fetch(a.api, {
        headers: { Accept: "application/octet-stream", Authorization: `Bearer ${tok}`, "User-Agent": "forge-cli" },
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      const to = first.headers.get("location");
      r = to ? await fetch(to, { signal: AbortSignal.timeout(300_000) }) : first;
    }
    if (!r.ok) throw new UpdateError("unreachable", `${a.name}: download answered ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    if (e instanceof UpdateError) throw e;
    throw new UpdateError("unreachable", `${a.name}: download failed`);
  }
}

/* downloads this platform's binary, checks it against SHA256SUMS and puts it where the running forge is */
export async function installRelease(rel: Release, target: string = EXEC_PATH): Promise<void> {
  const name = assetName();
  const bin = rel.assets.find((a) => a.name === name);
  const sums = rel.assets.find((a) => a.name === "SHA256SUMS");
  if (!name || !bin)
    throw new UpdateError("no-asset", `no binary for ${process.platform}-${process.arch} in ${rel.tag}`);
  if (!sums) throw new UpdateError("no-asset", `no SHA256SUMS in ${rel.tag}`);
  const [bytes, sumText] = await Promise.all([download(bin), download(sums)]);
  const want = new TextDecoder()
    .decode(sumText)
    .split("\n")
    .map((l) => l.trim().split(/\s+\*?/))
    .find((p) => p[1] === name)?.[0];
  const got = createHash("sha256").update(bytes).digest("hex");
  if (!want || want !== got) throw new UpdateError("bad-checksum", `${name} does not match SHA256SUMS`);
  const dir = dirname(target);
  const tmp = join(dir, `.${basename(target)}-${process.pid}.tmp`);
  try {
    writeFileSync(tmp, bytes);
    chmodSync(tmp, 0o755);
    if (process.platform === "win32") {
      /* Windows cannot replace a running .exe, but it can rename it */
      const old = `${target}.old`;
      rmSync(old, { force: true });
      renameSync(target, old);
    }
    renameSync(tmp, target); // a rename swaps the file under a running forge ui safely
  } catch (e) {
    rmSync(tmp, { force: true });
    const code = (e as { code?: string }).code;
    if (code === "EACCES" || code === "EPERM") throw new UpdateError("no-permission", `cannot write ${dir}`);
    throw e;
  }
}

/* The new binary registers its MCP server with the agents found (D194), as the install scripts do; this process is
   still the old binary, so the file now at EXEC_PATH runs it. FORGE_NO_MCP=1 skips it (null). Its output is captured:
   under `forge mcp`, stdout is the protocol. */
async function registerMcp(): Promise<{ ok: boolean; agents: unknown } | null> {
  if (process.env.FORGE_NO_MCP === "1") return null;
  try {
    const p = Bun.spawn([EXEC_PATH, "mcp", "install", "--json"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 120_000,
    });
    const out = await new Response(p.stdout).text();
    if ((await p.exited) !== 0) return { ok: false, agents: null };
    return { ok: true, agents: JSON.parse(out).data?.agents ?? null };
  } catch {
    return { ok: false, agents: null };
  }
}

export type UpdateResult = {
  current: string;
  latest: string;
  newer: boolean;
  page: string;
  updated: boolean;
  mcp: { ok: boolean; agents: unknown } | null;
};

/* The whole update, shared by the CLI, the API and MCP: the newest release, its binary in place, the MCP server
   registered. One at a time: a second caller gets the first one's result. `onInstall` runs before the download. */
let installing: Promise<UpdateResult> | null = null;
export function applyUpdate(onInstall?: (latest: string) => void): Promise<UpdateResult> {
  installing ??= (async () => {
    if (!isCompiled()) throw new UpdateError("from-source", "this forge runs from source: update it with git");
    const current = currentVersion();
    const rel = await latestRelease();
    const base = { current, latest: rel.version, page: rel.page };
    if (compareVersions(rel.version, current) <= 0) return { ...base, newer: false, updated: false, mcp: null };
    onInstall?.(rel.version);
    await installRelease(rel);
    return { ...base, newer: true, updated: true, mcp: await registerMcp() };
  })().finally(() => {
    installing = null;
  });
  return installing;
}

/* `forge ui` can become the new binary in place (same process id, terminal and port) where the system has exec;
   Windows has none, so there the dev restarts it. */
export const canRestart = (): boolean =>
  isCompiled() && process.platform !== "win32" && typeof process.execve === "function";

export function restartUi(port: number, app = false): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv;
  process.execve!(EXEC_PATH, [EXEC_PATH, "ui", "--port", String(port), "--no-open", ...(app ? ["--app"] : [])], env);
}

/* ---------- the periodic check for forge ui ---------- */

/* [updates] check and interval_minutes in config.toml (synced); defaults: on, once a day */
export const UPDATE_INTERVALS = [30, 60, 360, 720, 1440, 10080] as const;
const DEFAULT_INTERVAL = 1440;
export type UpdatePrefs = { check: boolean; intervalMinutes: number };

export function readUpdatePrefs(home: string): UpdatePrefs {
  const prefs: UpdatePrefs = { check: true, intervalMinutes: DEFAULT_INTERVAL };
  const file = join(home, "config.toml");
  if (!existsSync(file)) return prefs;
  try {
    const parsed = Bun.TOML.parse(readFileSync(file, "utf8")) as {
      updates?: { check?: unknown; interval_minutes?: unknown };
    };
    if (parsed.updates?.check === false) prefs.check = false;
    const n = parsed.updates?.interval_minutes;
    if (typeof n === "number" && (UPDATE_INTERVALS as readonly number[]).includes(n)) prefs.intervalMinutes = n;
  } catch {
    /* unreadable: defaults */
  }
  return prefs;
}

export function writeUpdatePrefs(home: string, patch: Partial<UpdatePrefs>): UpdatePrefs | null {
  const cur = readUpdatePrefs(home);
  const next = { ...cur, ...patch };
  if (typeof next.check !== "boolean") return null;
  if (!(UPDATE_INTERVALS as readonly number[]).includes(next.intervalMinutes)) return null;
  writeTomlSection(
    join(home, "config.toml"),
    "updates",
    `check = ${next.check ? "true" : "false"}\ninterval_minutes = ${next.intervalMinutes}`,
  );
  return next;
}

export type UpdateStatus = UpdatePrefs & {
  current: string;
  compiled: boolean;
  latest: string | null;
  newer: boolean;
  page: string | null;
  checkedAt: string | null;
  error: string | null;
};
type Cache = { checkedAt: number; latest: string | null; page: string | null; error?: string | null };

/* The state for Settings and the "new version" notice. It asks GitHub when `force` (the "Check now" button), or when
   the automatic check is on, this is a compiled forge and the last check is older than the interval; failures are
   remembered too (local/update.json), so an offline machine does not retry on every page load. Never throws. */
export async function updateStatus(home: string, force = false): Promise<UpdateStatus> {
  const prefs = readUpdatePrefs(home);
  const file = join(home, "local", "update.json");
  let cache: Cache | null = null;
  try {
    cache = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    /* none yet */
  }
  const due = !cache || Date.now() - cache.checkedAt > prefs.intervalMinutes * 60_000;
  if (force || (prefs.check && isCompiled() && due)) {
    const next: Cache = {
      checkedAt: Date.now(),
      latest: cache?.latest ?? null,
      page: cache?.page ?? null,
      error: null,
    };
    try {
      const rel = await latestRelease();
      next.latest = rel.version;
      next.page = rel.page;
    } catch (e) {
      next.error = e instanceof UpdateError ? e.message : "the check failed";
    }
    cache = next;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(cache)}\n`);
    } catch {
      /* read-only home */
    }
  }
  const current = currentVersion();
  return {
    ...prefs,
    current,
    compiled: isCompiled(),
    latest: cache?.latest ?? null,
    newer: !!cache?.latest && compareVersions(cache.latest, current) > 0,
    page: cache?.page ?? null,
    checkedAt: cache ? new Date(cache.checkedAt).toISOString() : null,
    error: cache?.error ?? null,
  };
}
