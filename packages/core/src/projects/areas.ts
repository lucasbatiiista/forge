/* Areas: the user's own groups above projects (Personal, Work, Studies…). A filter with settings of its
   own, not a wall: project ids stay unique across areas, an area never appears in a path or URL, and moving a project
   to another area changes one field.
   - The list lives in config.toml `[areas] list = [ { id, name, color, icon, wip } ]` (synced). Without it there is
     one area, "personal", which holds everything made before areas existed.
   - A project's area is `area:` in its project.yaml; missing or unknown means the first area.
   - Tasks and notes without a project belong to an area: scope id `_<area>` (`_general` for "personal", kept from
     before areas), stored at the home's root for "personal" (`tasks/`, `notes/`) and in `areas/<id>/` for the others.
   - The area shown on this machine is `[areas] current` in local/machine.toml (never synced): an id, or "all". */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIMIT_RANGE, readLimits, writeTomlSection } from "../profile/profile.ts";
import { logActivity } from "./activity.ts";
import { ProjectError, pulseFile, slugify } from "./projects.ts";
import type { Limits } from "./types.ts";

export const DEFAULT_AREA = "personal";
export const ALL_AREAS = "all";
export const AREA_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const AREA_COLORS = ["blue", "green", "amber", "violet", "rose", "teal", "orange", "slate"] as const;
export const AREA_ICONS = [
  "user",
  "briefcase",
  "graduation-cap",
  "heart",
  "house",
  "rocket",
  "book",
  "dumbbell",
  "palette",
  "users",
] as const;
export const AREAS_MAX = 12;
export const AREA_NAME_MAX = 30;
const RESERVED = new Set([ALL_AREAS, "general"]);

/* focus: the area's own limits (focus is per area): how many active projects (and whether that limit is
   on), when an active project cools, how far ahead deadlines show. Missing keys fall back to the old global [limits]
   in config.toml, then to the D184 defaults. */
export interface Area {
  id: string;
  name: string;
  color: string;
  icon: string;
  focus: Limits;
}

/* name "" = the default name in the page's language (the first area, before the user names it) */
const defaultAreas = (base: Limits): Area[] => [
  { id: DEFAULT_AREA, name: "", color: "blue", icon: "user", focus: base },
];

const FOCUS_KEYS = {
  wipEnabled: "wip_enabled",
  wipLimit: "wip",
  coolingDays: "cooling_days",
  deadlineHorizonDays: "deadline_horizon_days",
} as const;
const focusOk = (k: keyof Limits, v: unknown) =>
  k === "wipEnabled"
    ? typeof v === "boolean"
    : Number.isInteger(v) && (v as number) >= LIMIT_RANGE[k][0] && (v as number) <= LIMIT_RANGE[k][1];
/* from the file's keys (snake_case) or the page's (camelCase); anything out of range keeps the fallback */
function cleanFocus(o: Record<string, unknown>, base: Limits): Limits {
  const out = { ...base };
  for (const k of Object.keys(FOCUS_KEYS) as (keyof Limits)[]) {
    const v = (o.focus as Record<string, unknown> | undefined)?.[k] ?? o[FOCUS_KEYS[k]];
    if (focusOk(k, v)) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

const configFile = (home: string) => join(home, "config.toml");
const machineFile = (home: string) => join(home, "local", "machine.toml");
const parse = (file: string): Record<string, unknown> => {
  if (!existsSync(file)) return {};
  try {
    return Bun.TOML.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
};

function cleanArea(input: unknown, base: Limits): Area | null {
  const o = (input ?? {}) as Record<string, unknown>;
  if (typeof o.id !== "string" || !AREA_RE.test(o.id) || RESERVED.has(o.id)) return null;
  const name = typeof o.name === "string" ? o.name.trim().replace(/\s+/g, " ").slice(0, AREA_NAME_MAX) : "";
  const color = (AREA_COLORS as readonly string[]).includes(o.color as string) ? (o.color as string) : "blue";
  const icon = (AREA_ICONS as readonly string[]).includes(o.icon as string) ? (o.icon as string) : "user";
  return { id: o.id, name, color, icon, focus: cleanFocus(o, base) };
}

export function readAreas(home: string): Area[] {
  const base = readLimits(home);
  const list = (parse(configFile(home)).areas as { list?: unknown } | undefined)?.list;
  if (!Array.isArray(list)) return defaultAreas(base);
  const seen = new Set<string>();
  const out = list.map((x) => cleanArea(x, base)).filter((a): a is Area => !!a && !seen.has(a.id) && !!seen.add(a.id));
  return out.length ? out : defaultAreas(base);
}

function writeAreaList(home: string, areas: Area[]) {
  const f = (a: Area) =>
    (Object.keys(FOCUS_KEYS) as (keyof Limits)[]).map((k) => `${FOCUS_KEYS[k]} = ${a.focus[k]}`).join(", ");
  const row = (a: Area) =>
    `  { id = ${JSON.stringify(a.id)}, name = ${JSON.stringify(a.name)}, color = ${JSON.stringify(a.color)}, icon = ${JSON.stringify(a.icon)}, ${f(a)} },`;
  writeTomlSection(configFile(home), "areas", `list = [\n${areas.map(row).join("\n")}\n]`);
}

/* ---------- tasks and notes without a project ---------- */

export const looseId = (area: string) => (area === DEFAULT_AREA ? "_general" : `_${area}`);
export const isLoose = (id: string) => id.startsWith("_");
export function looseArea(id: string): string {
  const area = id === "_general" ? DEFAULT_AREA : id.slice(1);
  if (!AREA_RE.test(area)) throw new ProjectError("not-found", `no area "${area}"`);
  return area;
}
/* the folder that holds an area's loose tasks/ and notes/ */
export const looseRoot = (home: string, id: string) => {
  const area = looseArea(id);
  return area === DEFAULT_AREA ? home : join(home, "areas", area);
};
/* every loose scope that has an area */
export const looseIds = (home: string) => readAreas(home).map((a) => looseId(a.id));

/* ---------- a project's area ---------- */

const projectYaml = (home: string, id: string) => join(home, "projects", id, "project.yaml");
const readYaml = (file: string): Record<string, unknown> => {
  if (!existsSync(file)) return {};
  try {
    const d = Bun.YAML.parse(readFileSync(file, "utf8"));
    return d && typeof d === "object" ? (d as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export function projectArea(home: string, id: string, areas = readAreas(home)): string {
  const a = readYaml(projectYaml(home, id)).area;
  return typeof a === "string" && areas.some((x) => x.id === a) ? a : areas[0]!.id;
}

export function setProjectArea(home: string, id: string, area: unknown): { area: string } {
  if (!existsSync(pulseFile(home, id))) throw new ProjectError("not-found", `no project "${id}"`);
  const areas = readAreas(home);
  if (typeof area !== "string" || !areas.some((a) => a.id === area)) throw new ProjectError("invalid", "no such area");
  const file = projectYaml(home, id);
  const data = readYaml(file);
  const from = projectArea(home, id, areas);
  data.area = area;
  writeFileSync(file, `${Bun.YAML.stringify(data, null, 2)}\n`);
  if (from !== area) logActivity(home, id, { kind: "project.area", from, to: area });
  return { area };
}

/* ---------- this machine's choice ---------- */

export function readCurrentArea(home: string, areas = readAreas(home)): string {
  const c = (parse(machineFile(home)).areas as { current?: unknown } | undefined)?.current;
  if (c === ALL_AREAS) return ALL_AREAS;
  return typeof c === "string" && areas.some((a) => a.id === c) ? c : areas.length > 1 ? ALL_AREAS : areas[0]!.id;
}

export function writeCurrentArea(home: string, area: unknown): { current: string } {
  const areas = readAreas(home);
  if (area !== ALL_AREAS && !(typeof area === "string" && areas.some((a) => a.id === area)))
    throw new ProjectError("invalid", "no such area");
  mkdirSync(join(home, "local"), { recursive: true });
  writeTomlSection(machineFile(home), "areas", `current = ${JSON.stringify(area)}`);
  return { current: area as string };
}

/* ---------- what an area holds ---------- */

const countFiles = (dir: string, ext: string): number => {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || (ext === ".md" && e.name === "comments")) continue;
    if (e.isDirectory()) n += countFiles(join(dir, e.name), ext);
    else if (e.name.endsWith(ext)) n++;
  }
  return n;
};

export function areaCounts(
  home: string,
  projectIds: string[],
): Record<string, { projects: number; tasks: number; notes: number; files: number }> {
  const areas = readAreas(home);
  const out = Object.fromEntries(
    areas.map((a) => {
      const root = looseRoot(home, looseId(a.id));
      return [
        a.id,
        {
          projects: 0,
          tasks: countFiles(join(root, "tasks"), ".md"),
          notes: countFiles(join(root, "notes"), ".md"),
          files: countFiles(join(root, "files"), ""),
        },
      ];
    }),
  );
  for (const id of projectIds) out[projectArea(home, id, areas)]!.projects++;
  return out;
}

/* ---------- editing the list ----------
   The page sends the whole list: new areas come without an id (one is made from the name). An area can be removed
   only when it holds nothing (no project, no loose task, note or file); at least one stays. Ids never change. */
export function saveAreas(home: string, input: unknown, projectIds: string[]): Area[] {
  if (!Array.isArray(input) || !input.length) throw new ProjectError("invalid", "keep at least one area");
  if (input.length > AREAS_MAX) throw new ProjectError("invalid", `up to ${AREAS_MAX} areas`);
  const before = readAreas(home);
  const base = readLimits(home);
  const taken = new Set(
    input.map((x) => (x as Record<string, unknown>)?.id).filter((x): x is string => typeof x === "string"),
  );
  const next: Area[] = input.map((raw) => {
    const o = { ...((raw ?? {}) as Record<string, unknown>) };
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!o.id) {
      if (!name) throw new ProjectError("invalid", "a new area needs a name");
      const base = slugify(name)
        .slice(0, 28)
        .replace(/^project$/, "area");
      let id = RESERVED.has(base) ? `${base}-2` : base;
      for (let n = 2; taken.has(id) || RESERVED.has(id); n++) id = `${base}-${n}`;
      taken.add(id);
      o.id = id;
    } else if (!before.some((b) => b.id === o.id)) throw new ProjectError("invalid", `no area "${String(o.id)}"`);
    if (typeof o.name === "string" && o.name.trim().length > AREA_NAME_MAX)
      throw new ProjectError("invalid", `an area's name takes up to ${AREA_NAME_MAX} characters`);
    if (!name && o.id !== DEFAULT_AREA) throw new ProjectError("invalid", "every area needs a name");
    const prev = before.find((b) => b.id === o.id)?.focus ?? base; // a new area starts from the defaults
    const f = (o.focus ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(FOCUS_KEYS) as (keyof Limits)[])
      if (k in f && !focusOk(k, f[k])) throw new ProjectError("invalid", `${FOCUS_KEYS[k]} is out of range`);
    const a = cleanArea(o, prev);
    if (!a) throw new ProjectError("invalid", "an area is not valid");
    return a;
  });
  if (new Set(next.map((a) => a.id)).size !== next.length) throw new ProjectError("invalid", "an area is listed twice");
  const counts = areaCounts(home, projectIds);
  for (const gone of before.filter((b) => !next.some((a) => a.id === b.id))) {
    const c = counts[gone.id]!;
    if (c.projects || c.tasks || c.notes || c.files)
      throw new ProjectError(
        "invalid",
        "move this area's projects, tasks, notes and files to another area before removing it",
      );
  }
  writeAreaList(home, next);
  /* projects of the old first area that never wrote `area:` must stay where they were */
  if (before[0]!.id !== next[0]!.id) {
    for (const id of projectIds) {
      const a = readYaml(projectYaml(home, id)).area;
      if (typeof a !== "string" || !before.some((b) => b.id === a)) setProjectArea(home, id, before[0]!.id);
    }
  }
  if (readCurrentArea(home, next) !== ALL_AREAS && !next.some((a) => a.id === readCurrentArea(home, next)))
    writeCurrentArea(home, next[0]!.id);
  return next;
}
