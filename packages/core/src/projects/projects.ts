/* Managing projects (FL-HOME-02, D181, D184): create a light project, edit its pulse, change its status or id.
   The id is the folder name (derived from the name initially, editable by the user; renaming moves the folder and
   updates config.toml, local/machine.toml, trash and sync .gitignore). Nothing is deleted: archive instead. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProjectOrder, writeProjectOrder, writeTomlSection } from "../profile/profile.ts";
import { renderIgnore } from "../sync/sync.ts";
import { logActivity } from "./activity.ts";
import { readMachineName } from "./home.ts";
import { type PulsePatch, parsePulse, renderPulse } from "./pulse.ts";
import { STATUSES } from "./types.ts";

export class ProjectError extends Error {
  constructor(
    public code:
      | "not-found"
      | "invalid"
      | "stale"
      | "exists"
      /* another program or service Forge needs: gh, glab, GitHub, GitLab */
      | "tool-missing"
      | "not-logged-in"
      | "no-access"
      | "unavailable"
      /* this system cannot do it, and there is another way */
      | "unsupported",
    message: string,
    public hint?: string, // what the user can run or open to solve it
  ) {
    super(message);
  }
}

/* Tasks and notes without a project: one scope per area, `_<area>` (see areas.ts); never collides with ID_RE. */

export const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const checkProjectId = (input: unknown): string => {
  if (typeof input !== "string")
    throw new ProjectError("invalid", "id must use lowercase letters, numbers and hyphens");
  const id = input.trim().toLowerCase();
  if (!ID_RE.test(id)) throw new ProjectError("invalid", "id must use lowercase letters, numbers and hyphens");
  return id;
};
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
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "project";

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
function write(home: string, file: string, previous: string | null, patch: PulsePatch, auto = false): number {
  const text = renderPulse(previous, patch, { updated: isoNow(), machine: readMachineName(home) }, auto);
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
  const previous = readFileSync(file, "utf8");
  const patch = cleanPatch(input);
  const mtime = write(home, file, previous, patch);
  logPulseChange(home, id, previous, patch);
  return mtime;
}

/* What the AI wrote. By itself (`auto`), it does not count as work on the project: neither its date nor the activity log
   change, or looking at a project would keep it from cooling. */
export function saveSummary(home: string, id: string, patch: { headline: string; summary: string }, auto: boolean) {
  if (!auto) return void updateProject(home, id, patch);
  const file = pulseFile(home, id);
  if (!existsSync(file)) throw new ProjectError("not-found", `no project "${id}"`);
  write(home, file, readFileSync(file, "utf8"), cleanPatch(patch), true);
}

/* one event per thing that changed; the summary is never typed by hand, so a new one means it was generated */
function logPulseChange(home: string, id: string, previous: string, patch: PulsePatch) {
  const old = parsePulse(previous);
  const was = old.ok ? old.pulse : null;
  const changed = <K extends keyof PulsePatch>(k: K, cur: unknown) =>
    patch[k] !== undefined && JSON.stringify(patch[k] ?? null) !== JSON.stringify(cur ?? null);
  if (changed("name", was?.name)) logActivity(home, id, { kind: "project.name", from: was?.name, to: patch.name });
  if (changed("status", was?.status))
    logActivity(home, id, { kind: "project.status", from: was?.status, to: patch.status });
  if (changed("deadline", was?.deadline))
    logActivity(home, id, { kind: "project.deadline", from: was?.deadline ?? null, to: patch.deadline ?? null });
  if (changed("waitingOn", was?.waitingOn) && patch.waitingOn)
    logActivity(home, id, { kind: "project.waiting", to: patch.waitingOn });
  if (changed("headline", was?.headline) || changed("summary", was?.summary))
    logActivity(home, id, { kind: "project.summary", to: patch.headline ?? was?.headline ?? null });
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
  const rawId = input && typeof input === "object" ? (input as Record<string, unknown>).id : undefined;
  let id: string;
  if (typeof rawId === "string" && rawId.trim()) {
    id = checkProjectId(rawId);
    if (existsSync(join(home, "projects", id)))
      throw new ProjectError("exists", `a project with id "${id}" already exists`);
  } else {
    const base = slugify(patch.name);
    id = base;
    for (let n = 2; existsSync(join(home, "projects", id)); n++) id = `${base}-${n}`;
  }
  /* validate before creating the folder, so a refused project leaves nothing behind */
  const check = parsePulse(renderPulse(null, patch, { updated: isoNow(), machine: "-" }));
  if (!check.ok) throw new ProjectError("invalid", check.reason);
  const dir = join(home, "projects", id);
  mkdirSync(dir, { recursive: true });
  write(home, join(dir, "pulse.md"), null, patch);
  logActivity(home, id, { kind: "project.created", to: patch.name });
  return id;
}

/* Rename a project's id: moves projects/<oldId> -> projects/<newId> and updates every reference in config.toml,
   local/machine.toml, local/trash/notes and sync's .gitignore. Validates everything before touching disk. */
export function renameProject(home: string, oldId: string, newIdInput: unknown): string {
  const oldPulse = pulseFile(home, oldId);
  if (!existsSync(oldPulse)) throw new ProjectError("not-found", `no project "${oldId}"`);
  const newId = checkProjectId(newIdInput);
  if (newId === oldId) return oldId;
  const oldDir = join(home, "projects", oldId);
  const newDir = join(home, "projects", newId);
  if (existsSync(newDir)) throw new ProjectError("exists", `a project with id "${newId}" already exists`);

  renameSync(oldDir, newDir);

  /* synced project order in config.toml */
  const order = readProjectOrder(home);
  if (order.includes(oldId)) {
    const next = [...new Set(order.map((x) => (x === oldId ? newId : x)))];
    writeProjectOrder(home, next);
  }

  /* per-machine folder setting in local/machine.toml */
  const mf = join(home, "local", "machine.toml");
  if (existsSync(mf)) {
    try {
      const parsed = Bun.TOML.parse(readFileSync(mf, "utf8")) as { projects?: Record<string, { folder?: unknown }> };
      const folder = parsed.projects?.[oldId]?.folder;
      if (typeof folder === "string" && folder) {
        writeTomlSection(mf, `projects.${newId}`, `folder = ${JSON.stringify(folder)}`);
        writeTomlSection(mf, `projects.${oldId}`, "");
      }
      /* the agent last opened on its intents (flow/agents.ts) */
      const agents = (parsed as { intents?: { agents?: Record<string, unknown> } }).intents?.agents;
      if (agents && oldId in agents)
        writeTomlSection(
          mf,
          "intents.agents",
          Object.entries(agents)
            .map(([k, v]) => `${JSON.stringify(k === oldId ? newId : k)} = ${JSON.stringify(v)}`)
            .join("\n"),
        );
    } catch {
      /* leave malformed machine.toml untouched */
    }
  }

  /* what was deleted on this machine and can still be restored */
  for (const kind of ["notes", "files"]) {
    const oldTrash = join(home, "local", "trash", kind, oldId);
    if (existsSync(oldTrash)) {
      const newTrash = join(home, "local", "trash", kind, newId);
      if (!existsSync(newTrash)) {
        renameSync(oldTrash, newTrash);
      } else {
        for (const entry of readdirSync(oldTrash)) {
          const src = join(oldTrash, entry);
          const dst = join(newTrash, entry);
          if (!existsSync(dst)) renameSync(src, dst);
        }
        try {
          rmSync(oldTrash, { recursive: true, force: true });
        } catch {}
      }
    }
  }

  /* keep sync .gitignore rules aligned with the new project folder */
  if (existsSync(join(home, ".git"))) {
    writeFileSync(join(home, ".gitignore"), renderIgnore(home));
  }

  logActivity(home, newId, { kind: "project.renamed", from: oldId, to: newId });
  return newId;
}
