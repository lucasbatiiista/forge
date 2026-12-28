/* Where systems differ: ending a process with what it started, and paths as Forge writes them. */
import { isAbsolute, relative, sep } from "node:path";

const WINDOWS = process.platform === "win32";

/* Windows has no signal that a process passes on: an agent installed from npm is a script, and ending it alone would leave
   the program running. */
export function endTree(proc: Bun.Subprocess): void {
  if (!WINDOWS) {
    proc.kill();
    return;
  }
  if (proc.exitCode !== null) return;
  Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(proc.pid)], {
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
    timeout: 5_000,
  });
}

export const hasProgram = (bin: string) => !!Bun.which(bin, { PATH: process.env.PATH ?? "" });

/* a short program run to its end; one that is not installed fails like any other, instead of throwing */
export function runSync(
  cmd: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; input?: string; timeout?: number } = {},
) {
  const { input, ...rest } = options;
  try {
    const p = Bun.spawnSync(cmd, {
      ...rest,
      stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    return { ok: p.exitCode === 0, out: p.stdout.toString(), why: p.stderr.toString().trim() };
  } catch (e) {
    return { ok: false, out: "", why: (e as Error).message };
  }
}

/* whether a path is this folder or something in it; on Windows whatever the case and the slashes */
export function holds(folder: string, path: string): boolean {
  const r = relative(folder, path);
  return !r || (!isAbsolute(r) && r.split(sep)[0] !== "..");
}

/* a path inside a folder, always with "/": it is shown, compared and kept in files that go to other systems */
export const within = (folder: string, path: string) => relative(folder, path).split(sep).join("/");
