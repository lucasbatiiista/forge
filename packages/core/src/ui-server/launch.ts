/* forge ui launch helpers (D192): open the browser, and find a Forge UI already listening on the port. */
import { existsSync, readFileSync } from "node:fs";

export interface LaunchEnv {
  platform: NodeJS.Platform;
  wsl: boolean;
  which: (cmd: string) => string | null;
}

export function isWsl(): boolean {
  if (process.platform !== "linux") return false;
  if (process.env.WSL_DISTRO_NAME) return true;
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

export function currentEnv(): LaunchEnv {
  return { platform: process.platform, wsl: isWsl(), which: (c) => Bun.which(c) };
}

/* The command that opens `url` in the dev's browser; null when none is available (the URL is printed anyway). */
export function openCommand(url: string, env: LaunchEnv): string[] | null {
  if (env.platform === "darwin") return ["open", url];
  if (env.platform === "win32") return ["cmd", "/c", "start", "", url];
  if (env.wsl) {
    /* explorer.exe hands an http URL to the default Windows browser, with no quoting through the interop */
    if (env.which("wslview")) return ["wslview", url];
    if (env.which("explorer.exe")) return ["explorer.exe", url];
    if (env.which("cmd.exe")) return ["cmd.exe", "/c", "start", url];
  }
  if (env.which("xdg-open")) return ["xdg-open", url];
  return null;
}

/* Fire and forget: a browser that fails to open never stops the UI. */
export function openBrowser(url: string, env: LaunchEnv = currentEnv()): boolean {
  const cmd = openCommand(url, env);
  if (!cmd) return false;
  try {
    /* cmd.exe complains about a WSL (UNC) working directory: start it from a Windows folder */
    const cwd = env.wsl && existsSync("/mnt/c") ? "/mnt/c" : undefined;
    Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    return true;
  } catch {
    return false;
  }
}

export interface RunningUi {
  home: string;
  version: string;
}

/* Asks whoever holds the port whether it is a Forge UI (GET /api/forge); anything else answers null. */
export async function probeUi(port: number, timeoutMs = 1000): Promise<RunningUi | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/forge`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const body = (await res.json()) as { ok?: boolean; data?: { app?: unknown; home?: unknown; version?: unknown } };
    const d = body?.data;
    if (!body?.ok || d?.app !== "forge-ui" || typeof d.home !== "string") return null;
    return { home: d.home, version: typeof d.version === "string" ? d.version : "?" };
  } catch {
    return null;
  }
}

/* `bun launch.ts <url>` opens a URL the same way (used by scripts/forge-dev) */
if (import.meta.main && process.argv[2]) openBrowser(process.argv[2]);
