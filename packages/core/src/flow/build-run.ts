/* One construction at work in this process: its agents and commands, what each does, and how they stop. The steps are in
   build-unit.ts and closing.ts. */
import { type ActivityKind, logActivity } from "../projects/activity.ts";
import { isoNow } from "../projects/projects.ts";
import { fill } from "../prompts/prompts.ts";
import { tidy, untracked } from "./build-git.ts";
import type { Place } from "./build-repos.ts";
import { runCommand } from "./checks.ts";
import { type Actor, change, getIntent } from "./intents.ts";
import type { Driver } from "./turn.ts";
import type {
  BlockWhy,
  BuildNow,
  BuildRole,
  Commands,
  FlowEvent,
  UnitCheck,
  UnitFinding,
  UnitRun,
  WaitingFor,
} from "./types.ts";
import { addFlow, savedCommands, setBuildMark } from "./units.ts";

/* the only one that builds for now: the others were not tried with files to write */
export const BUILDER = "claude-code";
export const TEXT_MAX = 1_500;

export class Stopped extends Error {}
export class Blocked extends Error {
  constructor(
    public why: BlockWhy,
    public detail: string,
  ) {
    super(detail);
  }
}

export type Run = {
  home: string;
  project: string;
  ref: string;
  by: Actor;
  places: Place[];
  branch: string;
  stopping: boolean;
  at: Set<{ stop: () => void; kill: () => void }>; // what is running now
  now: Map<string, BuildNow>;
  sessions: Map<string, string>; // of the agent that builds each unit, to go back to
  passed: Set<string>; // commits whose checks passed
};
/* what the work is on: a unit's record, or the closing's */
export type Job = { key: string; attempt: number; runs: UnitRun[]; save: () => void };

export const go = (r: Run) => {
  if (r.stopping) throw new Stopped();
};
export const commandsOf = (r: Run, repo: string): Commands =>
  savedCommands(r.home, r.project, repo) ?? { prepare: "", test: "", checks: [] };

export const log = (r: Run, unit: string, e: Partial<FlowEvent> & Pick<FlowEvent, "kind">) =>
  addFlow(r.home, r.project, r.ref, {
    unit,
    role: "forge",
    text: "",
    ...e,
    ...(e.text ? { text: e.text.slice(0, 4_000) } : {}),
  });

/* someone at work, shown while it lasts and kept in the record when it ends */
export async function working<T>(
  r: Run,
  job: Job,
  role: BuildRole,
  agent: string,
  doing: string,
  fn: (tokens: (n: number) => void) => Promise<T>,
  about: { repo?: string } = {},
) {
  go(r);
  const at = isoNow();
  const from = performance.now();
  const id = `${job.key} ${role}`;
  r.now.set(id, { unit: job.key, role, agent, since: at, doing, tool: "" });
  log(r, job.key, { kind: "begin", role, text: doing, attempt: job.attempt, ...about });
  let ok = false;
  let tokens = 0;
  try {
    const out = await fn((n) => {
      tokens += n;
    });
    ok = true;
    return out;
  } finally {
    r.now.delete(id);
    const seconds = Math.round((performance.now() - from) / 1000);
    const used = tokens ? { tokens } : {};
    log(r, job.key, { kind: "end", role, ok, seconds, ...used });
    if (role !== "forge") job.runs.push({ role, agent, attempt: job.attempt, at, seconds, ok, ...used });
    job.save();
  }
}
export function act(r: Run, job: Job, role: BuildRole, tool: string, text: string) {
  const now = r.now.get(`${job.key} ${role}`);
  if (now) Object.assign(now, { tool, doing: text });
  log(r, job.key, { kind: "tool", role, tool, text });
}

export async function follow(r: Run, driver: Driver, limitMs: number) {
  r.at.add(driver);
  setBuildMark(r.home, r.project, r.ref, { pid: process.pid, at: isoNow(), child: driver.pid });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    driver.kill();
  }, limitMs);
  try {
    const end = await driver.end;
    return late ? { failure: "the agent took too long", lost: false } : end;
  } finally {
    clearTimeout(timer);
    r.at.delete(driver);
  }
}

/* A folder where work is checked: a repo of a unit, or of the whole. `left`: what its preparation left there. */
export type Bench = { repo: string; name: string; cwd: string; left?: string[] };
export async function command(r: Run, job: Job, at: Bench, name: string, line: string, several: boolean) {
  const about = several ? { repo: at.name } : {};
  return working(
    r,
    job,
    "forge",
    "",
    line,
    async (): Promise<UnitCheck> => {
      act(r, job, "forge", "run", line);
      const c = runCommand(line, at.cwd);
      const running = { stop: c.kill, kill: c.kill };
      r.at.add(running);
      const ran = await c.end.finally(() => r.at.delete(running));
      if (name === "prepare") at.left = await untracked(at.cwd);
      await tidy(at.cwd, at.left ?? []);
      go(r);
      const output = ran.late ? `${ran.output}\n(it took too long and was ended)` : ran.output;
      return { name, ok: ran.ok, seconds: ran.seconds, ...about, ...(ran.ok ? {} : { output: output.trim() }) };
    },
    about,
  );
}
export const linesOf = (c: Commands): [string, string][] => [
  ...(c.test ? [["test", c.test] as [string, string]] : []),
  ...c.checks.map((x): [string, string] => [x, x]),
];
export const failuresOf = (r: Run, checks: UnitCheck[]) =>
  checks
    .filter((c) => !c.ok && c.name !== "locked")
    .map((c) => {
      const repo = r.places.find((p) => p.name === c.repo) ?? r.places[0]!;
      return `$ ${c.name === "test" ? commandsOf(r, repo.key).test : c.name}${c.repo ? `   (in ${c.repo})` : ""}\n${c.output}`;
    })
    .join("\n\n");
export const findingsText = (all: UnitFinding[]) =>
  all
    .map((f) => `- ${f.problem}\n  Shown by: ${f.evidence}${f.suggestion ? `\n  Suggestion: ${f.suggestion}` : ""}`)
    .join("\n");
export const tell = (text: string, what: string) => fill(text, { what });

/* the stage as the intent shows it */
export function stage(
  r: Run,
  id: "construction" | "closing",
  state: "running" | "waiting" | "blocked" | "pending" | "done",
  more: { waiting_for?: WaitingFor; reason?: string } = {},
) {
  change(
    r.home,
    r.project,
    r.ref,
    r.by,
    (it) => {
      it.stages[id] = { state, at: isoNow(), ...more };
      return undefined;
    },
    true,
  );
}
export function record(r: Run, kind: ActivityKind, unit?: string, to?: string) {
  const { title } = getIntent(r.home, r.project, r.ref);
  /* the agents did it, whoever started them */
  const ref = { intent: r.ref, title, via: BUILDER, ...(unit ? { unit } : {}) };
  logActivity(r.home, r.project, { kind, ref, ...(to ? { to } : {}) });
}
