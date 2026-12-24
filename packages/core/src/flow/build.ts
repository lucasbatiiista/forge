/* The construction (D16, D24, D34, D35, D47, D198-D200): Forge itself takes each work unit of the approved plan through
   the same steps, one at a time, and the agents only do their part of each:
     prepare  a folder of its own for the unit, the repo's dependencies, and its checks passing before any change
     tests    an agent writes the acceptance tests; they must fail, and from there on nobody changes them
     code     another one builds
     checks   Forge runs the repo's commands, with no AI
     review   others look at the change, each from its point of view, without knowing how it was made
     merge    into the intent's branch, never the user's nor the default one
   What fails goes back to who builds, up to ATTEMPTS; after that, and whenever something was agreed that does not hold,
   the unit stops and the user decides. It starts only by an act of the user and goes on until it needs them. Where it is
   stays in the unit's file and in git, so what a stop or a crash cut goes on from its last step. */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { agentAnswer } from "../llm/agent.ts";
import { parseObject } from "../llm/llm.ts";
import { readUserName } from "../profile/profile.ts";
import { type ActivityKind, logActivity } from "../projects/activity.ts";
import { isoNow, ProjectError } from "../projects/projects.ts";
import { expand, readSettings } from "../projects/settings.ts";
import { BUILD, fill } from "../prompts/prompts.ts";
import { installedAgents, openable } from "./agents.ts";
import {
  branchTip,
  changedFiles,
  closeWorktree,
  codeTip,
  commitAll,
  diffOf,
  forkOf,
  hashesOf,
  intentBranch,
  joinIn,
  mainOf,
  openWorktree,
  putBack,
  sizeOf,
  tidy,
  topOf,
  untracked,
} from "./build-git.ts";
import { readCommands, runCommand, suggestCommands, testFiles } from "./checks.ts";
import { type Actor, change, getIntent, type IntentView, pick, stamp } from "./intents.ts";
import { endWithForge, holdTurn, stopLive } from "./live.ts";
import { readCriteria, readDoc } from "./prd.ts";
import { reviewPrefsOf } from "./review-settings.ts";
import type { Driver } from "./turn.ts";
import { claudeTurn } from "./turn-claude.ts";
import {
  ATTEMPTS,
  type BlockWhy,
  BUILD_MODES,
  type BuildMode,
  type BuildNow,
  type BuildRole,
  type BuildView,
  type Commands,
  LENSES,
  type Lens,
  type PlanUnit,
  type UnitCheck,
  type UnitFinding,
  type UnitRecord,
} from "./types.ts";
import {
  addBuildItem,
  askedToStop,
  askToStop,
  clearBuildMark,
  isBuilding,
  readUnit,
  saveCommands,
  savedCommands,
  setBuildMark,
  writeUnit,
} from "./units.ts";

/* the only one that builds for now: the others were not tried with files to write */
export const BUILDER = "claude-code";
const TURN_MS = 45 * 60_000;
const REVIEW_MS = 15 * 60_000;
const DIFF_MAX = 150_000;
const PAGE_DIFF_MAX = 400_000;
const TEXT_MAX = 1_500;
const ASK_MAX = 4_000;
const FINDINGS_MAX = 6;
const NOTES = ["list_notes", "read_note", "search_notes"];
const BLOCKED_RE = /^\W*BLOCKED:\s*(.+)$/ms;

class Stopped extends Error {}
class Blocked extends Error {
  constructor(
    public why: BlockWhy,
    public detail: string,
  ) {
    super(detail);
  }
}

/* ---------- where it is built ---------- */

class PlaceError extends ProjectError {
  constructor(
    public problem: string,
    message: string,
  ) {
    super("invalid", message);
  }
}
type Place = { key: string; name: string; dir: string };

/* One repo for the whole plan, for now: its units name it, or the project has only that one, or its folder is a repo. */
async function placeOf(home: string, i: IntentView): Promise<Place> {
  const { repos, folder } = readSettings(home, i.project);
  const named = [...new Set(i.plan!.units.flatMap((u) => u.repos))];
  if (named.length > 1 || (!named.length && repos.length > 1))
    throw new PlaceError(
      "many-repos",
      `Forge builds in one repo for now, and this plan ${named.length ? `touches ${named.join(", ")}` : "does not say in which one; name it in its work units"}`,
    );
  const repo = named.length ? repos.find((r) => r.name === named[0]) : repos[0];
  if (repo && !(repo.found && repo.path))
    throw new PlaceError("repo-folder", `the repo ${repo.name} has no folder on this machine; set it in the settings`);
  const path = repo?.path ?? (folder?.exists ? folder.path : null);
  const dir = path && (await topOf(expand(path)));
  if (!dir)
    throw new PlaceError("no-repo", "the construction needs a git repo; add one to the project, in its settings");
  return { key: repo?.key ?? "folder", name: repo?.name ?? dir.split(/[\\/]/).pop()!, dir };
}
const branchOf = (i: IntentView) => i.spec?.location?.branch ?? `${i.type ?? "feat"}/${i.ref}/intent`;
const treeOf = (home: string, i: IntentView, key: string) =>
  join(home, "local", "worktrees", i.project, i.ref, key === "intent" ? "intent-unit" : key);

/* ---------- running ---------- */

type Run = {
  home: string;
  project: string;
  ref: string;
  by: Actor;
  place: Place;
  branch: string;
  commands: Commands;
  stopping: boolean;
  at: Set<{ stop: () => void; kill: () => void }>; // what is running now
  now: Map<string, BuildNow>;
  sessions: Map<string, string>; // of the agent that builds each unit, to go back to
  passed: Set<string>; // commits whose checks passed
};
const runs = new Map<string, Run>();
const keyOf = (home: string, project: string, ref: string) => `${home}\n${project}/${ref}`;

const go = (r: Run) => {
  if (r.stopping) throw new Stopped();
};
const say = (r: Run, u: UnitRecord, role: BuildRole, kind: "text" | "tool" | "note", text: string, tool?: string) =>
  addBuildItem(r.home, r.project, r.ref, {
    at: isoNow(),
    unit: u.key,
    role,
    kind,
    text: text.slice(0, 4_000),
    ...(tool ? { tool } : {}),
  });
const save = (r: Run, u: UnitRecord) => writeUnit(r.home, r.project, r.ref, u);

/* someone at work, shown while it lasts and kept in the unit when it ends */
async function working<T>(r: Run, u: UnitRecord, role: BuildRole, agent: string, doing: string, fn: () => Promise<T>) {
  go(r);
  const at = isoNow();
  const from = performance.now();
  const id = `${u.key} ${role}`;
  r.now.set(id, { unit: u.key, role, agent, since: at, doing, tool: "" });
  let ok = false;
  try {
    const out = await fn();
    ok = true;
    return out;
  } finally {
    r.now.delete(id);
    const seconds = Math.round((performance.now() - from) / 1000);
    if (role !== "forge") u.runs.push({ role, agent, attempt: u.attempt, at, seconds, ok });
    save(r, u);
  }
}
const act = (r: Run, u: UnitRecord, role: BuildRole, tool: string, text: string) => {
  const now = r.now.get(`${u.key} ${role}`);
  if (now) Object.assign(now, { tool, doing: text });
  say(r, u, role, "tool", text, tool);
};

async function command(r: Run, u: UnitRecord, name: string, line: string, cwd: string): Promise<UnitCheck> {
  return working(r, u, "forge", "", line, async () => {
    act(r, u, "forge", "run", line);
    const c = runCommand(line, cwd);
    const job = { stop: c.kill, kill: c.kill };
    r.at.add(job);
    const ran = await c.end.finally(() => r.at.delete(job));
    if (name === "prepare") await tidyPrepared(u, cwd);
    else await tidy(cwd, u.left ?? []);
    go(r);
    const output = ran.late ? `${ran.output}\n(it took too long and was ended)` : ran.output;
    return { name, ok: ran.ok, seconds: ran.seconds, ...(ran.ok ? {} : { output: output.trim() }) };
  });
}
async function tidyPrepared(u: UnitRecord, cwd: string) {
  u.left = await untracked(cwd);
  await tidy(cwd, u.left);
}
const allChecks = (c: Commands): [string, string][] => [
  ...(c.test ? [["test", c.test] as [string, string]] : []),
  ...c.checks.map((x): [string, string] => [x, x]),
];

/* One turn of the agent that writes. In a retry it goes back to its conversation; without one (Forge restarted), it is
   told everything again. */
async function writes(r: Run, u: UnitRecord, unit: PlanUnit, role: "tests" | "code", task: string): Promise<string> {
  const cwd = treeOf(r.home, getIntent(r.home, r.project, r.ref), u.key);
  const id = `${u.key} ${role}`;
  const turn = async (session: string | null): Promise<string> => {
    const back = u.back ? `${u.back}\n\n${BUILD.back.end}` : "";
    const message = session && back ? back : [material(r, u, unit, task), back].filter(Boolean).join("\n\n");
    let said = "";
    const driver = claudeTurn(
      {
        home: r.home,
        project: r.project,
        cwd,
        folders: [],
        session,
        message,
        tools: [],
        build: { system: BUILD.system },
      },
      [],
      {
        session: (s) => void r.sessions.set(id, s),
        apiKey: () => {},
        usage: () => {},
        partial: () => {},
        item: (x) => {
          if (x.kind === "text") {
            said = x.text;
            say(r, u, role, "text", x.text);
          } else if (x.kind === "tool") act(r, u, role, x.tool ?? "", x.text);
        },
      },
    );
    const { failure, lost } = await follow(r, driver, TURN_MS);
    go(r);
    if (lost) return turn(null);
    if (failure !== null) throw new Blocked("agent", failure.slice(0, 600) || "the agent stopped without saying why");
    return said;
  };
  const said = await working(r, u, role, BUILDER, "", () => turn(r.sessions.get(id) ?? null));
  const wrong = BLOCKED_RE.exec(said)?.[1];
  if (wrong) throw new Blocked("spec", wrong.trim().slice(0, TEXT_MAX));
  return said;
}
async function follow(r: Run, driver: Driver, limitMs: number) {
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

/* what the unit has to make true, for every agent on it */
function about(r: Run, u: UnitRecord, unit: PlanUnit): string {
  const i = getIntent(r.home, r.project, r.ref);
  const mine = readCriteria(r.home, r.project, r.ref).filter((c) => unit.criteria.includes(c.id));
  const others = i.plan!.units.filter((x) => x.key !== unit.key);
  const isDone = (key: string) => readUnit(r.home, r.project, r.ref, key)?.state === "done";
  const list = (title: string, lines: string[]) => (lines.length ? `## ${title}\n\n${lines.join("\n")}` : "");
  return [
    list(
      "Its criteria",
      mine.map((c) => `- **${c.id}** · ${c.text}`),
    ),
    list(
      "The locked acceptance tests",
      Object.keys(u.locked).map((f) => `- ${f}`),
    ),
    list(
      "The other work units, which are not part of this one",
      others.map((x) => `- ${x.title}: ${isDone(x.key) ? "already here" : "not built yet"}`),
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}
const material = (r: Run, u: UnitRecord, unit: PlanUnit, task: string) =>
  fill(BUILD.material, {
    task,
    title: unit.title,
    description: unit.description,
    more: about(r, u, unit),
    spec: readDoc(r.home, r.project, r.ref, "spec").text.trim(),
  });

/* ---------- the steps of a work unit ---------- */

const subject = (type: string, title: string) => `${type}: ${title}`.slice(0, 72).trim();

/* what failed goes back to who builds, while there are attempts */
function goBack(r: Run, u: UnitRecord, back: string, detail: string) {
  u.step = "code";
  u.back = back;
  if (u.attempt >= ATTEMPTS) throw new Blocked("attempts", detail);
  u.attempt++;
  save(r, u);
}

async function prepare(r: Run, u: UnitRecord, cwd: string) {
  if (r.commands.prepare) {
    const done = await command(r, u, "prepare", r.commands.prepare, cwd);
    if (!done.ok) throw new Blocked("prepare", done.output ?? "");
  }
  /* a check that fails already would say nothing of the work */
  if (u.step === "prepare" && !r.passed.has(u.base!)) {
    u.checks = [];
    for (const [name, line] of allChecks(r.commands)) {
      const c = await command(r, u, name, line, cwd);
      if (!c.ok) throw new Blocked("baseline", `${line}\n\n${c.output}`);
    }
    r.passed.add(u.base!);
  }
}

async function writeTests(r: Run, u: UnitRecord, unit: PlanUnit, cwd: string) {
  for (let left = 1; ; left--) {
    await writes(r, u, unit, "tests", BUILD.tests);
    const head = await commitAll(cwd, subject("test", unit.title), u.left ?? []);
    const files = await changedFiles(cwd, u.base!, head);
    const red = files.length ? await command(r, u, "test", r.commands.test, cwd) : null;
    if (red && !red.ok) {
      u.tests = u.head = head;
      u.locked = await hashesOf(cwd, head, testFiles(files));
      say(r, u, "forge", "note", "locked");
      delete u.back;
      return;
    }
    if (!left)
      throw red ? new Blocked("green", files.join("\n")) : new Blocked("no-tests", "the agent left no acceptance test");
    u.back = red ? BUILD.back.green! : BUILD.back["no-tests"]!;
    save(r, u);
  }
}

async function check(r: Run, u: UnitRecord, cwd: string): Promise<boolean> {
  const files = Object.keys(u.locked);
  const now = await hashesOf(cwd, u.head!, files);
  const touched = files.filter((f) => now[f] !== u.locked[f]);
  u.checks = [];
  if (touched.length) {
    await putBack(cwd, u.tests!, touched);
    u.head = await commitAll(cwd, "test: put the acceptance tests back", u.left ?? []);
    u.checks.push({ name: "locked", ok: false, seconds: 0, output: touched.join("\n") });
  } else if (files.length) u.checks.push({ name: "locked", ok: true, seconds: 0 });
  for (const [name, line] of allChecks(r.commands)) {
    u.checks.push(await command(r, u, name, line, cwd));
    save(r, u);
  }
  u.size = await sizeOf(cwd, u.base!, u.head!);
  const failed = u.checks.filter((c) => !c.ok);
  if (!failed.length) return true;
  const said = [
    ...(touched.length ? [fill(BUILD.back.locked, { what: touched.join(", ") })] : []),
    ...failed
      .filter((c) => c.name !== "locked")
      .map((c) => `$ ${c.name === "test" ? r.commands.test : c.name}\n${c.output}`),
  ];
  goBack(r, u, fill(BUILD.back.failed, { what: said.join("\n\n") }), failed.map((c) => c.name).join(", "));
  return false;
}

const short = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, TEXT_MAX) : "");
/* one point of view on the change; a finding that shows nothing is thrown away (D120) */
async function look(r: Run, u: UnitRecord, unit: PlanUnit, lens: Lens, cwd: string) {
  const role = `review-${lens}` as const;
  const diff = await diffOf(cwd, u.base!, u.head!, DIFF_MAX);
  const ask = {
    system: BUILD.review[lens],
    user: fill(BUILD.reviewMaterial, {
      title: unit.title,
      description: unit.description,
      more: about(r, u, unit),
      cut: diff.cut ? " (only its beginning: read the rest in the files of this folder)" : "",
      diff: diff.text,
      spec: readDoc(r.home, r.project, r.ref, "spec").text.trim(),
    }),
    server: { args: ["--page", NOTES.join(",")], tools: NOTES },
  };
  return working(r, u, role, BUILDER, "", async () => {
    let mine: Driver | null = null;
    try {
      const answer = await agentAnswer(r.home, BUILDER, ask, REVIEW_MS, {
        project: r.project,
        cwd,
        folders: [],
        started: (d) => {
          mine = d;
          r.at.add(d);
        },
        act: (x) => act(r, u, role, x.tool ?? "", x.text),
      });
      go(r);
      const o = parseObject(answer.text);
      if (!Array.isArray(o.findings)) throw new Error("the review came without its list of findings");
      const findings = o.findings.flatMap((f): UnitFinding[] => {
        const v = (f ?? {}) as Record<string, unknown>;
        const [problem, evidence] = [short(v.problem), short(v.evidence)];
        return problem && evidence
          ? [{ lens, serious: v.serious === true, problem, evidence, suggestion: short(v.suggestion) }]
          : [];
      });
      return { lens, findings: findings.slice(0, FINDINGS_MAX), risk: lens === "spec" ? short(o.risk) : "" };
    } catch (e) {
      go(r);
      throw new Blocked("agent", (e as Error).message.slice(0, 600));
    } finally {
      if (mine) r.at.delete(mine);
    }
  });
}

async function review(r: Run, u: UnitRecord, unit: PlanUnit, cwd: string): Promise<boolean> {
  if (!reviewPrefsOf(r.home, r.project).code) return true;
  /* after a correction, only who had found something serious looks again */
  const again = LENSES.filter((l) => u.findings.some((f) => f.lens === l && f.serious));
  const lenses = again.length ? again : LENSES;
  const settled = await Promise.allSettled(lenses.map((l) => look(r, u, unit, l, cwd)));
  go(r);
  const failed = settled.find((s) => s.status === "rejected");
  if (failed) throw failed.reason;
  const all = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  u.findings = [...u.findings.filter((f) => !lenses.includes(f.lens)), ...all.flatMap((a) => a.findings)];
  const risk = all.find((a) => a.risk)?.risk;
  if (risk) u.risk = risk;
  save(r, u);
  const serious = u.findings.filter((f) => f.serious);
  if (!serious.length) return true;
  const what = serious
    .map((f) => `- ${f.problem}\n  Shown by: ${f.evidence}\n  Suggestion: ${f.suggestion}`)
    .join("\n");
  goBack(r, u, fill(BUILD.back.findings, { what }), serious.map((f) => f.problem).join("\n"));
  return false;
}

/* from wherever it is to the intent's branch. False: it waits for the user. */
async function build(r: Run, unit: PlanUnit, u: UnitRecord): Promise<boolean> {
  const i = getIntent(r.home, r.project, r.ref);
  const { dir } = r.place;
  const cwd = treeOf(r.home, i, u.key);
  u.state = "running";
  u.started ??= isoNow();
  delete u.block;
  /* nothing done yet: from the intent's branch as it is now, which may have what was missing */
  const anew = u.step === "prepare";
  if (anew) {
    u.base = await branchTip(dir, r.branch);
    delete u.left;
  }
  save(r, u);
  await openWorktree(dir, cwd, u.branch, u.base!, anew);
  /* what a stopped agent left half done stays, for the next one to go on from */
  if (u.step === "tests" || u.step === "code") await commitAll(cwd, subject("wip", unit.title), u.left ?? []);
  else await tidy(cwd, u.left ?? []);
  if (u.step !== "merge") await prepare(r, u, cwd);
  if (u.step === "prepare") {
    u.untested = !r.commands.test;
    u.step = unit.criteria.length && r.commands.test ? "tests" : "code";
  }
  for (;;) {
    go(r);
    save(r, u);
    if (u.step === "tests") {
      await writeTests(r, u, unit, cwd);
      u.step = "code";
    } else if (u.step === "code") {
      await writes(r, u, unit, "code", BUILD.code);
      const before = u.head ?? u.base;
      u.head = await commitAll(
        cwd,
        subject(u.attempt > 1 || u.asked ? "fix" : (i.type ?? "feat"), unit.title),
        u.left ?? [],
      );
      /* the same work again would only fail the same way */
      if (u.head === before && !u.back)
        goBack(r, u, fill(BUILD.back.failed, { what: "You changed nothing." }), "the agent changed nothing");
      else {
        delete u.back;
        u.step = "checks";
      }
    } else if (u.step === "checks") {
      if (await check(r, u, cwd)) u.step = "review";
    } else if (u.step === "review") {
      if (await review(r, u, unit, cwd)) u.step = "merge";
    } else {
      const mode = getIntent(r.home, r.project, r.ref).construction!.mode;
      if ((mode === "review" || u.risk || u.untested) && u.approved !== u.head) return false;
      const merged = await joinIn(dir, r.branch, u.head!, `Merge ${u.branch}\n\n${unit.title}`);
      if (!merged) throw new Blocked("conflict", u.branch);
      if (merged === u.head || (await sizeOf(dir, u.head!, merged)).files === 0) r.passed.add(merged);
      Object.assign(u, { merged, state: "done", ended: isoNow() });
      save(r, u);
      await closeWorktree(dir, cwd);
      return true;
    }
  }
}

/* ---------- the whole plan ---------- */

const fresh = (key: string, plan: number, branch: string): UnitRecord => ({
  key,
  plan,
  state: "pending",
  step: "prepare",
  attempt: 1,
  branch,
  base: null,
  tests: null,
  locked: {},
  head: null,
  merged: null,
  size: null,
  checks: [],
  findings: [],
  runs: [],
  started: null,
  ended: null,
});

/* A unit that changed with the plan starts again, on another branch: what was done stays in the old one. One already in
   the intent's branch stays done. */
async function recordOf(r: Run, i: IntentView, unit: PlanUnit): Promise<UnitRecord> {
  const had = readUnit(r.home, r.project, r.ref, unit.key);
  if (had && (had.state === "done" || had.plan === i.plan!.version)) return had;
  const root = `${r.branch.slice(0, -"/intent".length)}/${unit.key === "intent" ? "intent-unit" : unit.key}`;
  let branch = root;
  for (let n = 2; await branchTip(r.place.dir, branch); n++) branch = `${root}-${n}`;
  if (had) await closeWorktree(r.place.dir, treeOf(r.home, i, unit.key));
  return fresh(unit.key, i.plan!.version, branch);
}
/* the next one whose dependencies are in the intent's branch, in the order of the plan */
function nextUnit(home: string, i: IntentView): PlanUnit | null {
  const done = (key: string) => readUnit(home, i.project, i.ref, key)?.state === "done";
  return i.plan!.units.find((u) => !done(u.key) && u.depends_on.every(done)) ?? null;
}

function stage(r: Run, state: "running" | "waiting" | "blocked" | "pending" | "done", reason?: string) {
  change(
    r.home,
    r.project,
    r.ref,
    r.by,
    (it) => {
      it.stages.construction = {
        state,
        at: isoNow(),
        ...(state === "waiting" ? { waiting_for: "unit" as const } : {}),
        ...(reason ? { reason } : {}),
      };
      return undefined;
    },
    true,
  );
}
function log(r: Run, kind: ActivityKind, unit?: PlanUnit, to?: string) {
  const { title } = getIntent(r.home, r.project, r.ref);
  /* the agents did it, whoever started them */
  const ref = { intent: r.ref, title, via: BUILDER, ...(unit ? { unit: unit.title } : {}) };
  logActivity(r.home, r.project, { kind, ref, ...(to ? { to } : {}) });
}

async function work(r: Run) {
  for (;;) {
    go(r);
    const i = getIntent(r.home, r.project, r.ref);
    const unit = nextUnit(r.home, i);
    if (!unit) {
      stage(r, "done");
      return log(r, "intent.built", undefined, r.branch);
    }
    const u = await recordOf(r, i, unit);
    try {
      if (await build(r, unit, u)) {
        log(r, "unit.done", unit);
        continue;
      }
      u.state = "waiting";
      save(r, u);
      stage(r, "waiting");
      return log(r, "unit.waiting", unit);
    } catch (e) {
      if (e instanceof Stopped || r.stopping) {
        u.state = "pending";
        save(r, u);
        return stage(r, "pending");
      }
      const known = e instanceof Blocked;
      u.state = "blocked";
      u.block = { why: known ? e.why : "agent", detail: known ? e.detail : String((e as Error).message) };
      save(r, u);
      stage(r, "blocked", unit.title);
      return log(r, "unit.blocked", unit);
    }
  }
}

/* ---------- what the user does ---------- */

function ready(home: string, project: string, wanted: unknown): IntentView {
  const i = getIntent(home, project, wanted);
  openable(i);
  if (i.stage.id !== "construction")
    throw new ProjectError(
      "invalid",
      i.stages.some((s) => s.id === "construction" && s.state === "done")
        ? "every work unit is already built"
        : "this intent is not at its construction; its work plan has to be approved first",
    );
  if (isBuilding(home, project, i.ref)) throw new ProjectError("exists", "agents are already building this intent");
  if (!installedAgents().some((a) => a.id === BUILDER))
    throw new ProjectError("invalid", "only Claude Code builds for now, and it is not installed on this machine");
  return i;
}

/* Starts the work and answers at once; `end` is for who waits (the terminal). */
function launch(home: string, i: IntentView, place: Place, commands: Commands, by: Actor): Promise<void> {
  const { project, ref } = i;
  const r: Run = {
    home,
    project,
    ref,
    by,
    place,
    branch: i.construction!.branch,
    commands,
    stopping: false,
    at: new Set(),
    now: new Map(),
    sessions: new Map(),
    passed: new Set(),
  };
  for (const u of i.plan!.units) {
    const merged = readUnit(home, project, ref, u.key)?.merged;
    if (merged) r.passed.add(merged);
  }
  const each = (what: "stop" | "kill") => {
    r.stopping = true;
    for (const x of r.at) x[what]();
  };
  let over = () => {};
  const end = new Promise<{ failure: null }>((done) => {
    over = () => done({ failure: null });
  });
  const release = holdTurn(home, project, ref, {
    pid: process.pid,
    end,
    stop: () => each("stop"),
    kill: () => each("kill"),
  });
  endWithForge();
  setBuildMark(home, project, ref, { pid: process.pid, at: isoNow() });
  runs.set(keyOf(home, project, ref), r);
  const watch = setInterval(() => {
    if (!r.stopping && askedToStop(home, project, ref)) stopLive(home, project, ref);
  }, 500);
  return (async () => {
    try {
      stage(r, "running");
      await intentBranch(place.dir, r.branch);
      await work(r);
    } catch (e) {
      if (e instanceof Stopped) stage(r, "pending");
      else stage(r, "blocked", (e as Error).message.slice(0, 600));
    } finally {
      clearInterval(watch);
      runs.delete(keyOf(home, project, ref));
      clearBuildMark(home, project, ref);
      over();
      release();
    }
  })();
}

export type BuildInput = { mode?: unknown; commands?: unknown; text?: unknown };
export type Started = { intent: IntentView; end: Promise<void> };

/* Starts the construction, or goes on with it after a stop. The commands are the ones the user read: without them, those
   already confirmed on this machine. On a unit that is stopped, `text` is what the user says to who builds. */
export async function startBuild(home: string, project: string, wanted: unknown, input: BuildInput, by: Actor) {
  const i = ready(home, project, wanted);
  if (i.stage.state === "waiting")
    throw new ProjectError("invalid", "a work unit waits for the user: approve it, or ask for changes");
  const mode =
    input.mode === undefined
      ? (i.construction?.mode ?? "auto")
      : pick(input.mode, BUILD_MODES, "the construction mode");
  const text = asked(input.text);
  const place = await placeOf(home, i);
  if (input.commands !== undefined) saveCommands(home, project, place.key, readCommands(input.commands));
  const commands = savedCommands(home, project, place.key);
  if (!commands)
    throw new ProjectError(
      "invalid",
      "the user has to confirm the commands that check the work first: on the page of the intent, or with `forge build`",
    );
  const unit = nextUnit(home, i);
  const u = unit && readUnit(home, project, i.ref, unit.key);
  if (u && u.state !== "done") {
    /* the user decided to go on: the count starts again (D155) */
    if (u.state === "blocked") u.attempt = 1;
    if (text) {
      u.asked = { text, at: isoNow() };
      u.back = fill(BUILD.back.asked, { what: text });
      if (u.step === "checks" || u.step === "review" || u.step === "merge") u.step = "code";
    }
    writeUnit(home, project, i.ref, u);
  }
  const first = !i.construction;
  const { view } = change(home, project, i.ref, by, (it) => {
    it.construction = {
      ...(it.construction ?? {
        repo: place.key,
        branch: branchOf(i),
        who: readUserName(home) ?? "",
        ...stamp(home, by),
      }),
      mode,
    };
    return undefined;
  });
  if (first)
    logActivity(home, project, {
      kind: "intent.building",
      ref: { intent: i.ref, title: i.title, via: by.via },
      to: mode,
    });
  const end = launch(home, view, place, commands, by);
  return { intent: getIntent(home, project, i.ref), end } satisfies Started;
}
function asked(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" || v.length > ASK_MAX)
    throw new ProjectError("invalid", `the text takes up to ${ASK_MAX} characters`);
  return v.trim();
}

export type UnitDecision = { unit?: unknown; verdict?: unknown; head?: unknown; comment?: unknown };
/* The user read the change of a unit: it goes in, or back to who builds with what they ask for. `head`: the commit they
   read, so that another one is never approved by accident. */
export async function decideUnit(home: string, project: string, wanted: unknown, input: UnitDecision, by: Actor) {
  const i = ready(home, project, wanted);
  const verdict = pick(input.verdict ?? "approved", ["approved", "changes"] as const, "the verdict on the work unit");
  const comment = asked(input.comment);
  if (verdict === "changes" && !comment)
    throw new ProjectError("invalid", "say what to change: the comment is required");
  const waiting = i.plan!.units.map((x) => readUnit(home, project, i.ref, x.key)).find((x) => x?.state === "waiting");
  if (!waiting || (input.unit !== undefined && input.unit !== waiting.key))
    throw new ProjectError("invalid", "that work unit is not waiting for a decision");
  if (input.head !== waiting.head)
    throw new ProjectError("stale", `the work unit is at the commit ${waiting.head}; read its change again`);
  const place = await placeOf(home, i);
  const commands = savedCommands(home, project, place.key);
  if (!commands) throw new ProjectError("invalid", "the commands that check the work are not set on this machine");
  if (verdict === "approved") waiting.approved = waiting.head!;
  else
    Object.assign(waiting, {
      step: "code",
      attempt: 1,
      state: "changes",
      asked: { text: comment, at: isoNow() },
      back: fill(BUILD.back.asked, { what: comment }),
    });
  writeUnit(home, project, i.ref, waiting);
  const title = i.plan!.units.find((x) => x.key === waiting.key)!.title;
  const { view } = change(home, project, i.ref, by, (it) => {
    it.decisions.push({
      what: "unit",
      unit: waiting.key,
      verdict,
      ...(comment ? { comment } : {}),
      commit: waiting.head!,
      who: readUserName(home) ?? "",
      ...stamp(home, by),
    });
    return undefined;
  });
  logActivity(home, project, {
    kind: verdict === "approved" ? "unit.approved" : "unit.changes",
    ref: { intent: i.ref, title: i.title, via: by.via, unit: title },
  });
  const end = launch(home, view, place, commands, by);
  return { intent: getIntent(home, project, i.ref), end } satisfies Started;
}

/* also while it runs: it holds from the next unit to finish (FL-SLICE-06) */
export function setBuildMode(home: string, project: string, wanted: unknown, mode: unknown, by: Actor): IntentView {
  const to: BuildMode = pick(mode, BUILD_MODES, "the construction mode");
  return change(
    home,
    project,
    wanted,
    by,
    (it) => {
      if (!it.construction) throw new ProjectError("invalid", "the construction has not started");
      if (it.construction.mode === to) return false;
      it.construction.mode = to;
      return undefined;
    },
    true,
  ).view;
}

export function stopBuild(home: string, project: string, wanted: unknown): IntentView {
  const i = getIntent(home, project, wanted);
  if (runs.has(keyOf(home, project, i.ref))) stopLive(home, project, i.ref);
  else askToStop(home, project, i.ref);
  return i;
}

/* the folders of the units, when the intent is deleted: what was committed stays in their branches */
export async function closeBuild(home: string, project: string, ref: string) {
  const root = join(home, "local", "worktrees", project, ref);
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    const dir = await mainOf(join(root, name));
    if (dir) await closeWorktree(dir, join(root, name));
  }
  rmSync(root, { recursive: true, force: true });
}

/* ---------- what the page shows ---------- */

export async function buildView(home: string, project: string, wanted: unknown): Promise<BuildView> {
  const i = getIntent(home, project, wanted);
  if (!i.plan) throw new ProjectError("invalid", "this intent has no work plan yet");
  const r = runs.get(keyOf(home, project, i.ref));
  let place: Place | null = null;
  let problem: BuildView["problem"] = null;
  try {
    place = await placeOf(home, i);
    if (!i.construction) await codeTip(place.dir);
    if (!installedAgents().some((a) => a.id === BUILDER))
      problem = { code: "no-builder", message: "only Claude Code builds for now, and it is not installed here" };
  } catch (e) {
    problem = { code: e instanceof PlaceError ? e.problem : "other", message: (e as Error).message };
  }
  const saved = place && savedCommands(home, project, place.key);
  return {
    repo: place?.name ?? null,
    problem,
    commands: saved ?? (place ? suggestCommands(place.dir) : { prepare: "", test: "", checks: [] }),
    confirmed: !!saved,
    branch: i.construction?.branch ?? branchOf(i),
    review: reviewPrefsOf(home, project).code,
    running: isBuilding(home, project, i.ref),
    stopping: !!r?.stopping || askedToStop(home, project, i.ref),
    units: i.plan.units.map((unit) => ({ unit, record: readUnit(home, project, i.ref, unit.key) })),
    now: r ? [...r.now.values()] : [],
  };
}

/* the change of a unit, or of everything built so far */
export async function buildDiff(home: string, project: string, wanted: unknown, key?: string) {
  const i = getIntent(home, project, wanted);
  if (!i.construction) throw new ProjectError("invalid", "the construction has not started");
  const { dir } = await placeOf(home, i);
  if (key !== undefined) {
    const u = readUnit(home, project, i.ref, key);
    if (!u?.base || !u.head) throw new ProjectError("not-found", "this work unit has no change yet");
    return { head: u.head, ...(await diffOf(dir, u.base, u.head, PAGE_DIFF_MAX)) };
  }
  const head = await branchTip(dir, i.construction.branch);
  if (!head) throw new ProjectError("not-found", `the branch ${i.construction.branch} is not on this machine`);
  return { head, ...(await diffOf(dir, await forkOf(dir, head), head, PAGE_DIFF_MAX)) };
}
