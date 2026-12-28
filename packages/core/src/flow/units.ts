/* The construction of an intent, as it stands (build.ts runs it):
     projects/<id>/work/<intent>/units/<key>.yaml   one file for each work unit (synced)
     local/build/<project>/<intent>.json            the one going on here: which Forge runs it
     projects/<id>/work/<intent>/closing.yaml       the closing (synced)
     local/build/<project>/<intent>.jsonl           the log: what each agent did and said, each step and what came of it.
                                                    The page draws the construction from it, now and in a replay
     local/build/<project>/commands.json            the commands of each repo, on this machine only: they run as they are,
                                                    so nothing that is synced or that an agent writes can set them */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { steady } from "./flow-state.ts";
import { isAlive } from "./lock.ts";
import {
  type ClosingRecord,
  type Commands,
  type FlowEvent,
  type IntentView,
  type UnitRecord,
  unitsOf,
} from "./types.ts";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

function put(file: string, text: string, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, file);
}

/* ---------- the work units ---------- */

const unitFile = (home: string, project: string, ref: string, key: string) =>
  join(home, "projects", project, "work", ref, "units", `${key}.yaml`);

/* one that cannot be read must not take the intent down with it: it only looks as if it had not started */
export function readUnit(home: string, project: string, ref: string, key: string): UnitRecord | null {
  if (!KEY_RE.test(key)) return null;
  try {
    const u: unknown = Bun.YAML.parse(readFileSync(unitFile(home, project, ref, key), "utf8"));
    const good =
      isObject(u) &&
      typeof u.state === "string" &&
      typeof u.branch === "string" &&
      ["checks", "findings", "runs"].every((k) => Array.isArray(u[k]));
    if (!good) return null;
    /* written when a plan had one repo only: its key is the one the construction names */
    if (!Array.isArray(u.parts)) {
      const { base, tests, left, locked, head, merged } = u as Record<string, any>;
      u.parts = [{ repo: "", name: "", base, tests, ...(left ? { left } : {}), locked: locked ?? {}, head, merged }];
    }
    return u as unknown as UnitRecord;
  } catch {
    return null;
  }
}
export function writeUnit(home: string, project: string, ref: string, u: UnitRecord) {
  put(unitFile(home, project, ref, u.key), `${Bun.YAML.stringify(u, null, 2)}\n`, 0o644);
}

const closingFile = (home: string, project: string, ref: string) =>
  join(home, "projects", project, "work", ref, "closing.yaml");
export function readClosing(home: string, project: string, ref: string): ClosingRecord | null {
  try {
    const c: unknown = Bun.YAML.parse(readFileSync(closingFile(home, project, ref), "utf8"));
    const good =
      isObject(c) &&
      typeof c.step === "string" &&
      isObject(c.heads) &&
      ["checks", "findings", "seen", "merges", "runs"].every((k) => Array.isArray(c[k]));
    return good ? (c as unknown as ClosingRecord) : null;
  } catch {
    return null;
  }
}
export const writeClosing = (home: string, project: string, ref: string, c: ClosingRecord) =>
  put(closingFile(home, project, ref), `${Bun.YAML.stringify(c, null, 2)}\n`, 0o644);

/* ---------- the one going on ---------- */

type Mark = { pid: number; at: string; child?: number };
const base = (home: string, project: string, ref: string) => join(home, "local", "build", project, ref);
const mine = new Set<string>(); // going on in this process
const keyOf = (home: string, project: string, ref: string) => `${home}\n${project}/${ref}`;

let version = 0;
/* goes up with every change here, for the page's live updates */
export const buildVersion = () => version;

/* the ones this process runs */
export const runningBuilds = () => mine.size;

export function setBuildMark(home: string, project: string, ref: string, mark: Mark) {
  mine.add(keyOf(home, project, ref));
  put(`${base(home, project, ref)}.json`, `${JSON.stringify(mark)}\n`);
  version++;
}
export function clearBuildMark(home: string, project: string, ref: string) {
  mine.delete(keyOf(home, project, ref));
  for (const end of [".json", ".stop"]) rmSync(`${base(home, project, ref)}${end}`, { force: true });
  version++;
}
/* a Forge that ended in the middle left its mark: a construction of nobody */
export function isBuilding(home: string, project: string, ref: string): boolean {
  try {
    const { pid } = JSON.parse(readFileSync(`${base(home, project, ref)}.json`, "utf8")) as Mark;
    return pid === process.pid ? mine.has(keyOf(home, project, ref)) : isAlive(pid);
  } catch {
    return false;
  }
}
/* the one that runs it can be another process, like a terminal's */
export const askToStop = (home: string, project: string, ref: string) => {
  if (isBuilding(home, project, ref)) put(`${base(home, project, ref)}.stop`, "");
};
export const askedToStop = (home: string, project: string, ref: string) =>
  existsSync(`${base(home, project, ref)}.stop`);

/* ---------- the log ---------- */

const logFile = (home: string, project: string, ref: string) => `${base(home, project, ref)}.jsonl`;
/* the clock can jump ahead and come back (a virtual machine's does). What it says is taken only when it holds: a computer
   that slept does not come back. */
const JUMP_MS = 2_000;
const HOLDS_MS = 60_000;
let kept: { wall: number; up: number; off: number | null } | null = null;
/* the user came back: however long it was, the clock is right again */
export const clockAgain = () => {
  kept = null;
};
export function stampNow(wall = Date.now(), up = performance.now()): string {
  const due = kept ? kept.wall + (up - kept.up) : wall;
  const jumped = Math.abs(wall - due) > JUMP_MS;
  if (!kept || !jumped || (kept.off !== null && up - kept.off > HOLDS_MS)) kept = { wall, up, off: null };
  else kept = { wall: due, up, off: kept.off ?? up };
  return new Date(kept.wall).toISOString();
}
export function addFlow(home: string, project: string, ref: string, e: Omit<FlowEvent, "n" | "at">) {
  const file = logFile(home, project, ref);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: stampNow(), ...e })}\n`, { mode: 0o600 });
}
/* `after`: only the lines from there on, for who already has the others; `unit`: only of that one */
export function flowEvents(home: string, project: string, ref: string, after = 0, unit?: string): FlowEvent[] {
  const file = logFile(home, project, ref);
  if (!existsSync(file)) return [];
  const all = readFileSync(file, "utf8")
    .split("\n")
    .slice(0, -1)
    .flatMap((line, n) => {
      try {
        return [{ ...(JSON.parse(line) as FlowEvent), n }];
      } catch {
        return []; // cut by a crash
      }
    });
  return steady(all).filter((x) => x.n >= after && (unit === undefined || x.unit === unit));
}

/* ---------- the commands of a repo ---------- */

const commandsFile = (home: string, project: string) => join(home, "local", "build", project, "commands.json");
const allCommands = (home: string, project: string): Record<string, Commands> => {
  try {
    const all: unknown = JSON.parse(readFileSync(commandsFile(home, project), "utf8"));
    return isObject(all) ? (all as Record<string, Commands>) : {};
  } catch {
    return {};
  }
};
export const savedCommands = (home: string, project: string, repo: string): Commands | null =>
  allCommands(home, project)[repo] ?? null;
export const saveCommands = (home: string, project: string, repo: string, c: Commands) =>
  put(commandsFile(home, project), `${JSON.stringify({ ...allCommands(home, project), [repo]: c }, null, 2)}\n`);

/* ---------- where the construction stands ---------- */

/* the states kept in the files, with what only this machine knows: whether it is running now */
export function withBuild(home: string, i: IntentView): IntentView {
  if (!i.plan || !i.construction) return i;
  const running = isBuilding(home, i.project, i.ref);
  const units = unitsOf(i);
  const done = units.filter((u) => readUnit(home, i.project, i.ref, u.key)?.state === "done").length;
  const construction = { ...i.construction, running, done, total: units.length };
  /* cut in the middle, it waits for the user to go on */
  if (running) return { ...i, construction };
  const still = <T extends IntentView["stage"]>(s: T): T =>
    (s.id === "construction" || s.id === "closing") && s.state === "running" ? { ...s, state: "pending" } : s;
  return { ...i, construction, stages: i.stages.map(still), stage: still(i.stage) };
}
