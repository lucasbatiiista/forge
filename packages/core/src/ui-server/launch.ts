/* forge ui launch helpers (D192): open the browser, and find a Forge UI already listening on the port. */
import { existsSync, readFileSync } from "node:fs";
import { posix, win32 } from "node:path";
import { ProjectError } from "../projects/projects.ts";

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

/* ---------- the system's file manager ---------- */

/* which one shows files here, for the page to call it by its name; null: none */
export function fileManager(env: LaunchEnv = currentEnv()): "explorer" | "finder" | "files" | null {
  if (env.platform === "darwin") return "finder";
  if (env.platform === "win32" || (env.wsl && env.which("explorer.exe") && env.which("wslpath"))) return "explorer";
  return env.which("xdg-open") ? "files" : null;
}

/* The command that shows a folder, or a file selected in its folder; it never opens the file, which could run it. On WSL
   `path` is the Windows one. */
export function revealCommand(path: string, folder: boolean, env: LaunchEnv): string[] | null {
  const manager = fileManager(env);
  if (manager === "finder") return folder ? ["open", path] : ["open", "-R", path];
  if (manager === "explorer") {
    const exe = env.platform === "win32" ? "explorer" : "explorer.exe";
    if (folder) return [exe, path];
    /* a comma would end the path in Explorer's own arguments: then only the folder opens */
    return path.includes(",") ? [exe, win32.dirname(path)] : [exe, "/select,", path];
  }
  /* no common way to select a file on Linux */
  return manager && ["xdg-open", folder ? path : posix.dirname(path)];
}

export function reveal(path: string, folder: boolean, env: LaunchEnv = currentEnv()): void {
  let shown = path;
  if (env.wsl && fileManager(env) === "explorer") {
    const p = Bun.spawnSync(["wslpath", "-w", path], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    shown = p.stdout.toString().trim();
  }
  const cmd = shown && revealCommand(shown, folder, env);
  if (!cmd) throw new ProjectError("invalid", "no file manager was found on this machine");
  const cwd = env.wsl && existsSync("/mnt/c") ? "/mnt/c" : undefined;
  Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref(); // Explorer always exits with 1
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
