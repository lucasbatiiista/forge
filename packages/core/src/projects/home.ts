/* Reading $FORGE_HOME (D191): each projects/<id>/pulse.md and local/machine.toml. */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { intentsSignature } from "../flow/signature.ts";
import { writeTomlSection } from "../profile/profile.ts";
import { activitySignature } from "./activity.ts";
import { looseIds, looseRoot } from "./areas.ts";
import { filesSignature } from "./files.ts";
import { notesSignature } from "./notes.ts";
import { type PulseResult, parsePulse } from "./pulse.ts";
import { tasksSignature } from "./tasks.ts";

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

/* `[machine] name` in local/machine.toml (never synced): how this machine is named in the pulses, the sidebar and
   the claim. Empty removes it, and the hostname is used again. */
export const MACHINE_NAME_MAX = 40;
export function writeMachineName(home: string, name: string): string {
  const clean = name.trim();
  if (clean.length > MACHINE_NAME_MAX || /[\n\r]/.test(clean))
    throw new Error(`the machine name takes up to ${MACHINE_NAME_MAX} characters, on one line`);
  const file = join(home, "local", "machine.toml");
  mkdirSync(join(home, "local"), { recursive: true });
  writeTomlSection(file, "machine", clean ? `name = ${JSON.stringify(clean)}` : "");
  return readMachineName(home);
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

/* A cheap signature of everything the Home reads, for live updates (the UI server polls it). */
export function homeSignature(home: string): string {
  const parts: string[] = [];
  const machine = join(home, "local", "machine.toml");
  if (existsSync(machine)) parts.push(`m:${statSync(machine).mtimeMs}`);
  const dir = join(home, "projects");
  if (existsSync(dir)) {
    for (const id of readdirSync(dir).sort()) {
      const file = join(dir, id, "pulse.md");
      if (existsSync(file)) parts.push(`${id}:${statSync(file).mtimeMs}`);
      for (const f of ["image.webp", "project.yaml", "config.yaml"]) {
        const extra = join(dir, id, f);
        if (existsSync(extra)) parts.push(`${id}/${f}:${statSync(extra).mtimeMs}`);
      }
      const tasks = tasksSignature(join(dir, id));
      if (tasks) parts.push(`${id}/tasks:${tasks}`);
      const notes = notesSignature(join(dir, id));
      if (notes) parts.push(`${id}/notes:${notes}`);
      const files = filesSignature(join(dir, id));
      if (files) parts.push(`${id}/files:${files}`);
      const intents = intentsSignature(join(dir, id));
      if (intents) parts.push(`${id}/work:${intents}`);
      const activity = activitySignature(join(dir, id));
      if (activity) parts.push(`${id}/activity:${activity}`);
    }
  }
  for (const id of looseIds(home)) {
    const root = looseRoot(home, id);
    const tasks = tasksSignature(root);
    if (tasks) parts.push(`${id}/tasks:${tasks}`);
    const notes = notesSignature(root);
    if (notes) parts.push(`${id}/notes:${notes}`);
    const files = filesSignature(root);
    if (files) parts.push(`${id}/files:${files}`);
    const activity = activitySignature(root);
    if (activity) parts.push(`${id}/activity:${activity}`);
  }
  const cfg = join(home, "config.toml"); // the areas list
  if (existsSync(cfg)) parts.push(`c:${statSync(cfg).mtimeMs}`);
  return parts.join("|");
}
