/* The dev's profile in ~/.forge/config.toml (D104: general preferences, synced). Exploration: only [user] name for now. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const NAME_MAX = 40;

const configFile = (home: string) => join(home, "config.toml");

export function readUserName(home: string): string | null {
  const file = configFile(home);
  if (!existsSync(file)) return null;
  try {
    const parsed = Bun.TOML.parse(readFileSync(file, "utf8")) as { user?: { name?: unknown } };
    const name = parsed.user?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

/* Writes [user] name, keeping the rest of the file as it is. */
export function writeUserName(home: string, name: string): void {
  const file = configFile(home);
  const line = `name = ${JSON.stringify(name)}`;
  if (!existsSync(file)) {
    mkdirSync(home, { recursive: true });
    writeFileSync(file, `[user]\n${line}\n`);
    return;
  }
  const text = readFileSync(file, "utf8");
  const section = /^\[user\][^\S\n]*$/m.exec(text);
  if (!section) {
    writeFileSync(file, `${text.replace(/\s*$/, "\n\n")}[user]\n${line}\n`);
    return;
  }
  const start = section.index + section[0].length;
  const next = text.slice(start).search(/^\[/m);
  const end = next === -1 ? text.length : start + next;
  const body = text.slice(start, end);
  const newBody = /^name\s*=.*$/m.test(body) ? body.replace(/^name\s*=.*$/m, line) : `\n${line}${body}`;
  writeFileSync(file, text.slice(0, start) + newBody + text.slice(end));
}

/* ---------- Home layout: [ui.home] in config.toml, synced with the rest of the preferences ----------
   One array of inline tables per breakpoint: lg = [ { i = "active", x = 0, y = 3, w = 12, h = 7 }, ... ] */

export interface LayoutCell {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export type HomeLayout = Record<string, LayoutCell[]>;

const BREAKPOINT_RE = /^[a-z]{1,8}$/;
const WIDGET_RE = /^[a-z][a-z0-9-]{0,39}$/;
const isCellNumber = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 10_000;

/* Accepts only the shape the Home writes; anything else is dropped. */
export function cleanLayout(input: unknown): HomeLayout | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const out: HomeLayout = {};
  for (const [bp, cells] of Object.entries(input as Record<string, unknown>)) {
    if (!BREAKPOINT_RE.test(bp) || !Array.isArray(cells)) continue;
    out[bp] = cells
      .filter((c): c is LayoutCell => {
        const o = c as Record<string, unknown>;
        return (
          !!o && typeof o.i === "string" && WIDGET_RE.test(o.i) && ["x", "y", "w", "h"].every((k) => isCellNumber(o[k]))
        );
      })
      .map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
  }
  return Object.keys(out).length ? out : null;
}

export function readHomeLayout(home: string): HomeLayout | null {
  const file = configFile(home);
  if (!existsSync(file)) return null;
  try {
    const parsed = Bun.TOML.parse(readFileSync(file, "utf8")) as { ui?: { home?: unknown } };
    return cleanLayout(parsed.ui?.home);
  } catch {
    return null;
  }
}

export function writeHomeLayout(home: string, layout: HomeLayout): void {
  const body = Object.entries(layout)
    .map(
      ([bp, cells]) =>
        `${bp} = [\n${cells.map((c) => `  { i = ${JSON.stringify(c.i)}, x = ${c.x}, y = ${c.y}, w = ${c.w}, h = ${c.h} },`).join("\n")}\n]`,
    )
    .join("\n");
  writeSection(home, "ui.home", body);
}

/* ---------- Projects order: [ui.projects] order in config.toml (synced), the order the dev dragged them into ----------
   One list across statuses; each status tab shows its projects in this order, unknown ones after, in the default order. */
const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const ORDER_MAX = 1000;

export function cleanProjectOrder(input: unknown): string[] | null {
  if (!Array.isArray(input) || input.length > ORDER_MAX) return null;
  if (!input.every((x) => typeof x === "string" && ORDER_ID.test(x))) return null;
  return [...new Set(input as string[])];
}

export function readProjectOrder(home: string): string[] {
  const file = configFile(home);
  if (!existsSync(file)) return [];
  try {
    const parsed = Bun.TOML.parse(readFileSync(file, "utf8")) as { ui?: { projects?: { order?: unknown } } };
    return cleanProjectOrder(parsed.ui?.projects?.order) ?? [];
  } catch {
    return [];
  }
}

export function writeProjectOrder(home: string, order: string[]): void {
  writeSection(
    home,
    "ui.projects",
    order.length ? `order = [${order.map((id) => JSON.stringify(id)).join(", ")}]` : "",
  );
}

/* Replaces a whole [section] (header to the next header), or appends it; the rest of the file stays as it is. */
function writeSection(home: string, header: string, body: string): void {
  writeTomlSection(configFile(home), header, body);
}

/* Replace one [header] table of a TOML file (or add it), keeping the rest of the file as written. An empty body
   removes the table. */
export function writeTomlSection(file: string, header: string, body: string): void {
  const block = body ? `[${header}]\n${body}\n` : "";
  if (!existsSync(file)) {
    if (!block) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, block);
    return;
  }
  const text = readFileSync(file, "utf8");
  const re = new RegExp(`^\\[${header.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&")}\\][^\\S\\n]*$`, "m");
  const found = re.exec(text);
  if (!found) {
    if (block) writeFileSync(file, `${text.replace(/\s*$/, "\n\n")}${block}`);
    return;
  }
  const after = found.index + found[0].length;
  const next = text.slice(after).search(/^\[/m);
  const end = next === -1 ? text.length : after + next;
  const rest = text.slice(end);
  writeFileSync(file, (text.slice(0, found.index) + block + (rest ? `\n${rest}` : "")).replace(/\n{3,}/g, "\n\n"));
}

/* ---------- limits: [limits] in config.toml (D184 defaults when absent) ---------- */

import { DEFAULT_LIMITS, type Limits } from "../projects/types.ts";

type NumericLimit = "wipLimit" | "coolingDays" | "deadlineHorizonDays";
export const LIMIT_RANGE: Record<NumericLimit, readonly [number, number]> = {
  wipLimit: [1, 20],
  coolingDays: [1, 90],
  deadlineHorizonDays: [1, 90],
};
const LIMIT_KEYS = {
  wipEnabled: "wip_enabled",
  wipLimit: "wip",
  coolingDays: "cooling_days",
  deadlineHorizonDays: "deadline_horizon_days",
} as const;

const valid = (k: keyof Limits, v: unknown) =>
  k === "wipEnabled"
    ? typeof v === "boolean"
    : Number.isInteger(v) && (v as number) >= LIMIT_RANGE[k][0] && (v as number) <= LIMIT_RANGE[k][1];

export function readLimits(home: string): Limits {
  const file = configFile(home);
  if (!existsSync(file)) return DEFAULT_LIMITS;
  try {
    const parsed = Bun.TOML.parse(readFileSync(file, "utf8")) as { limits?: Record<string, unknown> };
    const out: Limits = { ...DEFAULT_LIMITS };
    for (const k of Object.keys(LIMIT_KEYS) as (keyof Limits)[]) {
      const v = parsed.limits?.[LIMIT_KEYS[k]];
      if (valid(k, v)) (out as unknown as Record<string, unknown>)[k] = v;
    }
    return out;
  } catch {
    return DEFAULT_LIMITS;
  }
}

/* Returns the cleaned limits, or null when any given value is out of range. */
export function cleanLimits(input: unknown): Partial<Limits> | null {
  if (!input || typeof input !== "object") return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!(k in LIMIT_KEYS)) continue;
    if (!valid(k as keyof Limits, v)) return null;
    out[k] = v;
  }
  return out as Partial<Limits>;
}

export function writeLimits(home: string, patch: Partial<Limits>): Limits {
  const next = { ...readLimits(home), ...patch };
  writeSection(
    home,
    "limits",
    (Object.keys(LIMIT_KEYS) as (keyof Limits)[]).map((k) => `${LIMIT_KEYS[k]} = ${next[k]}`).join("\n"),
  );
  return next;
}

/* ---------- avatar: ~/.forge/avatar.webp (synced with the rest of the home). The page sends a 256 px WebP. ---------- */

export const AVATAR_MAX = 512 * 1024;
export const avatarFile = (home: string) => join(home, "avatar.webp");

export const isWebp = (b: Uint8Array) =>
  b.length > 12 &&
  String.fromCharCode(...b.slice(0, 4)) === "RIFF" &&
  String.fromCharCode(...b.slice(8, 12)) === "WEBP";
