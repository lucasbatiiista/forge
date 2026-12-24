/* The construction of an intent, as it stands (build.ts runs it):
     projects/<id>/work/<intent>/units/<key>.yaml   one file for each work unit (synced)
     local/build/<project>/<intent>.json            the one going on here: which Forge runs it
     local/build/<project>/<intent>.jsonl           what each agent did and said, for the page
     local/build/<project>/commands.json            the commands of each repo, on this machine only: they run as they are,
                                                    so nothing that is synced or that an agent writes can set them */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isAlive } from "./lock.ts";
import type { BuildItem, Commands, IntentView, UnitRecord } from "./types.ts";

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
    return good ? (u as unknown as UnitRecord) : null;
  } catch {
    return null;
  }
}
export function writeUnit(home: string, project: string, ref: string, u: UnitRecord) {
  put(unitFile(home, project, ref, u.key), `${Bun.YAML.stringify(u, null, 2)}\n`, 0o644);
}

/* ---------- the one going on ---------- */

type Mark = { pid: number; at: string; child?: number };
const base = (home: string, project: string, ref: string) => join(home, "local", "build", project, ref);
const mine = new Set<string>(); // going on in this process
const keyOf = (home: string, project: string, ref: string) => `${home}\n${project}/${ref}`;

let version = 0;
/* goes up with every change here, for the page's live updates */
export const buildVersion = () => version;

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

/* ---------- what the agents did ---------- */

const ITEMS = 400;
export function addBuildItem(home: string, project: string, ref: string, item: BuildItem) {
  const file = `${base(home, project, ref)}.jsonl`;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(item)}\n`, { mode: 0o600 });
}
export function buildItems(home: string, project: string, ref: string, unit?: string): BuildItem[] {
  const file = `${base(home, project, ref)}.jsonl`;
  if (!existsSync(file)) return [];
  const all = readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line ? [JSON.parse(line) as BuildItem] : [];
      } catch {
        return []; // cut by a crash
      }
    });
  return all.filter((x) => !unit || x.unit === unit).slice(-ITEMS);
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
  const kept = i.stages.find((s) => s.id === "construction");
  if (!i.plan || !kept || !i.construction) return i;
  const running = isBuilding(home, i.project, i.ref);
  const done = i.plan.units.filter((u) => readUnit(home, i.project, i.ref, u.key)?.state === "done").length;
  const construction = { ...i.construction, running, done, total: i.plan.units.length };
  /* cut in the middle, it waits for the user to go on */
  if (kept.state !== "running" || running) return { ...i, construction };
  const stage = { ...kept, state: "pending" as const };
  return {
    ...i,
    construction,
    stages: i.stages.map((s) => (s.id === "construction" ? stage : s)),
    stage: i.stage.id === "construction" ? stage : i.stage,
  };
}
