/* Managing projects (FL-HARBOR-02, D181, D184): create a light project, edit its pulse, change its status.
   The id is the folder name and never changes; renaming changes only `name`. Nothing is deleted: archive instead. */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readMachineName } from "./home.ts";
import { parsePulse, renderPulse, type PulsePatch } from "./pulse.ts";
import { STATUSES } from "./types.ts";

export class ProjectError extends Error {
  constructor(public code: "not-found" | "invalid" | "stale" | "exists", message: string) {
    super(message);
  }
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const pulseFile = (home: string, id: string) => {
  if (!ID_RE.test(id)) throw new ProjectError("not-found", `no project "${id}"`);
  return join(home, "projects", id, "pulse.md");
};

/* ISO timestamp with the local offset, like the pulses written by hand. */
export function isoNow(d = new Date()): string {
  const off = -d.getTimezoneOffset();
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 19);
  return `${local}${off >= 0 ? "+" : "-"}${pad(off / 60)}:${pad(off % 60)}`;
}

export const slugify = (name: string) =>
  name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "project";

function cleanPatch(input: unknown): PulsePatch {
  if (!input || typeof input !== "object") throw new ProjectError("invalid", "the change must be an object");
  const o = input as Record<string, unknown>;
  const out: PulsePatch = {};
  const text = (k: string, max: number) => {
    if (!(k in o)) return undefined;
    const v = o[k];
    if (v === null) return null;
    if (typeof v !== "string") throw new ProjectError("invalid", `${k} must be text`);
    if (v.length > max) throw new ProjectError("invalid", `${k} is too long`);
    return v.trim();
  };
  const name = text("name", 80);
  if (name !== undefined) {
    if (!name) throw new ProjectError("invalid", "the project needs a name");
    out.name = name.replace(/\s+/g, " ");
  }
  if ("status" in o) {
    if (!(STATUSES as readonly unknown[]).includes(o.status)) throw new ProjectError("invalid", "unknown status");
    out.status = o.status as PulsePatch["status"];
  }
  const headline = text("headline", 160);
  if (headline !== undefined) out.headline = (headline ?? "").replace(/\s+/g, " ");
  const deadline = text("deadline", 10);
  if (deadline !== undefined) out.deadline = deadline || null;
  const waitingOn = text("waitingOn", 200);
  if (waitingOn !== undefined) out.waitingOn = waitingOn || null;
  const summary = text("summary", 20_000);
  if (summary !== undefined) out.summary = summary ?? "";
  return out;
}

/* Renders, validates with the same rules as reading (waiting needs waiting_on, ISO
   deadline), then writes. Returns the new file mtime. */
function write(home: string, file: string, previous: string | null, patch: PulsePatch): number {
  const text = renderPulse(previous, patch, { updated: isoNow(), machine: readMachineName(home) });
  const check = parsePulse(text);
  if (!check.ok) throw new ProjectError("invalid", check.reason);
  writeFileSync(file, text);
  return statSync(file).mtimeMs;
}

export function updateProject(home: string, id: string, input: unknown, expectedMtime?: number): number {
  const file = pulseFile(home, id);
  if (!existsSync(file)) throw new ProjectError("not-found", `no project "${id}"`);
  /* someone else (a hand edit, /forge:leave, the other machine's sync) changed it since the page loaded it */
  if (expectedMtime !== undefined && Math.abs(statSync(file).mtimeMs - expectedMtime) > 1) {
    throw new ProjectError("stale", "the project changed since you opened it");
  }
  return write(home, file, readFileSync(file, "utf8"), cleanPatch(input));
}

/* The project's image: projects/<id>/image.webp, a 256 px square the page sends (cropped there). It syncs with
   the project, like the pulse (D185). */
export const imageFile = (home: string, id: string) => join(home, "projects", id, "image.webp");
export function projectImagePath(home: string, id: string): string {
  const file = pulseFile(home, id); // validates the id
  if (!existsSync(file)) throw new ProjectError("not-found", `no project "${id}"`);
  return imageFile(home, id);
}

export function createProject(home: string, input: unknown): string {
  const patch = cleanPatch(input);
  if (!patch.name) throw new ProjectError("invalid", "the project needs a name");
  patch.status ??= "active";
  const base = slugify(patch.name);
  let id = base;
  for (let n = 2; existsSync(join(home, "projects", id)); n++) id = `${base}-${n}`;
  /* validate before creating the folder, so a refused project leaves nothing behind */
  const check = parsePulse(renderPulse(null, patch, { updated: isoNow(), machine: "-" }));
  if (!check.ok) throw new ProjectError("invalid", check.reason);
  const dir = join(home, "projects", id);
  mkdirSync(dir, { recursive: true });
  write(home, join(dir, "pulse.md"), null, patch);
  return id;
}
