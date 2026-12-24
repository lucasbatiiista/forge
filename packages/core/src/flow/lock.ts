/* Locks between processes (Spec S8): `forge ui` and each agent's MCP server write the same files. A lock is a file in
   local/locks/ created exclusively, holding the owner's pid; one left by a dead process is taken over. */
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ProjectError } from "../projects/projects.ts";

const WAIT_MS = 5_000;
const STALE_MS = 60_000; // no write takes this long, whatever the pid says (a reused pid)

export const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
};

function abandoned(file: string): boolean {
  try {
    const pid = Number(readFileSync(file, "utf8"));
    const age = Date.now() - statSync(file).mtimeMs;
    if (age > STALE_MS) return true;
    /* an empty file is a lock being taken right now */
    return pid > 0 ? !isAlive(pid) : age > 1_000;
  } catch {
    return false; // released meanwhile
  }
}

/* One process at a time removes an abandoned lock, and looks again before doing it: otherwise the second to notice
   could remove the new lock of the first. */
function takeAway(file: string) {
  const guard = `${file}.takeover`;
  try {
    closeSync(openSync(guard, "wx"));
  } catch {
    /* another process is on it; a guard left by a crash goes after a while */
    const st = statSync(guard, { throwIfNoEntry: false });
    if (st && Date.now() - st.mtimeMs > STALE_MS) rmSync(guard, { force: true });
    else Bun.sleepSync(10);
    return;
  }
  try {
    if (abandoned(file)) rmSync(file, { force: true });
  } finally {
    rmSync(guard, { force: true });
  }
}

const mine = (file: string) => {
  try {
    return readFileSync(file, "utf8") === String(process.pid);
  } catch {
    return false;
  }
};

export function withLock<T>(home: string, name: string, fn: () => T): T {
  const dir = join(home, "local", "locks");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.lock`);
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
      if (Date.now() <= deadline && abandoned(file)) {
        takeAway(file);
        continue;
      }
      if (Date.now() > deadline) throw new ProjectError("stale", "Forge is busy writing this; try again");
      Bun.sleepSync(10);
    }
  }
  try {
    return fn();
  } finally {
    if (mine(file)) rmSync(file, { force: true });
  }
}
