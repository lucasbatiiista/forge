/* Reading $FORGE_HOME (D191): each projects/<id>/pulse.md and local/machine.toml. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { parsePulse, type PulseResult } from "./pulse.ts";

export function forgeHome(env: Record<string, string | undefined> = process.env): string {
  return env.FORGE_HOME && env.FORGE_HOME.trim() !== "" ? env.FORGE_HOME : join(homedir(), ".forge");
}

export class HomeError extends Error {}

export interface RawProject {
  id: string;
  path: string;
  result: PulseResult;
  mtimeMs: number;
}

export function readMachineName(home: string): string {
  const file = join(home, "local", "machine.toml");
  if (!existsSync(file)) return hostname();
  try {
    const parsed = Bun.TOML.parse(readFileSync(file, "utf8")) as { machine?: { name?: unknown } };
    const name = parsed.machine?.name;
    return typeof name === "string" && name.trim() ? name.trim() : hostname();
  } catch {
    return hostname();
  }
}

export function readProjects(home: string): RawProject[] {
  const dir = join(home, "projects");
  if (!existsSync(home) || !existsSync(dir)) return [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (e) {
    throw new HomeError(`cannot read ${dir}: ${(e as Error).message}`);
  }
  const out: RawProject[] = [];
  for (const id of entries.sort()) {
    const file = join(dir, id, "pulse.md");
    if (!existsSync(file)) continue; // not a project yet
    const st = statSync(file);
    out.push({ id, path: file, mtimeMs: st.mtimeMs, result: parsePulse(readFileSync(file, "utf8")) });
  }
  return out;
}

/* A cheap signature of everything Harbor reads, for live updates (the UI server polls it). */
export function homeSignature(home: string): string {
  const parts: string[] = [];
  const machine = join(home, "local", "machine.toml");
  if (existsSync(machine)) parts.push(`m:${statSync(machine).mtimeMs}`);
  const dir = join(home, "projects");
  if (existsSync(dir)) {
    for (const id of readdirSync(dir).sort()) {
      const file = join(dir, id, "pulse.md");
      if (existsSync(file)) parts.push(`${id}:${statSync(file).mtimeMs}`);
    }
  }
  return parts.join("|");
}
