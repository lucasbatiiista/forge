/* The construction (D16, D24, D34, D35, D47, D198-D200): Forge itself takes each work unit of the approved plan through
   the same steps, one at a time (build-unit.ts), and closes the whole after the last one (closing.ts). It starts only by
   an act of the user, makes the repos the plan asks for (build-repos.ts), and goes on until it needs them. Where it is
   stays in the units' files, in closing.yaml and in git, so what a stop or a crash cut goes on from its last step. */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity } from "../projects/activity.ts";
import { isoNow, ProjectError } from "../projects/projects.ts";
import { readSettings } from "../projects/settings.ts";
import { BUILD, fill } from "../prompts/prompts.ts";
import { hasProgram } from "../system.ts";
import { installedAgents, openable } from "./agents.ts";
import { branchTip, closeWorktree, forkOf, intentBranch, mainOf } from "./build-git.ts";
import {
  askedRepos,
  type Place,
  PlaceError,
  placeIn,
  placesOf,
  prepareRepos,
  problemOf,
  worktreesIn,
} from "./build-repos.ts";
import { Blocked, BUILDER, go, log, type Run, record, Stopped, stage } from "./build-run.ts";
import { buildUnit, diffIn, freshUnit, placesOfUnit } from "./build-unit.ts";
import { readCommands } from "./checks.ts";
import {
  close,
  closingOf,
  closingView,
  type EvaluateInput,
  evaluate,
  type MergeInput,
  mergeAll,
  refresh,
  unblock,
} from "./closing.ts";
import { type Actor, change, getIntent, type IntentView, isObject, pick, stamp } from "./intents.ts";
import { endWithForge, holdTurn, stopLive } from "./live.ts";
import { readRepos } from "./plan.ts";
import { checkRepos, folderOf } from "./plan-list.ts";
import { reviewPrefsOf } from "./review-settings.ts";
import {
  BUILD_MODES,
  type BuildMode,
  type BuildRepo,
  type BuildView,
  CLOSING,
  type Commands,
  isAgent,
  type PlanRepo,
  type PlanUnit,
  type UnitRecord,
  unitsOf,
} from "./types.ts";
import {
  addFlow,
  askedToStop,
  askToStop,
  clearBuildMark,
  clockAgain,
  isBuilding,
  readUnit,
  saveCommands,
  savedCommands,
  setBuildMark,
  writeUnit,
} from "./units.ts";

export { BUILDER } from "./build-run.ts";

const PAGE_DIFF_MAX = 400_000;
const ASK_MAX = 4_000;

const runs = new Map<string, Run>();
const starting = new Set<string>(); // between the act of the user and the first agent, or during a merge
const keyOf = (home: string, project: string, ref: string) => `${home}\n${project}/${ref}`;
const branchOf = (i: IntentView) => i.spec?.location?.branch ?? `${i.type ?? "feat"}/${i.ref}/intent`;
const treeOf = (home: string, i: IntentView, key: string) =>
  join(home, "local", "worktrees", i.project, i.ref, key === "intent" ? "intent-unit" : key);

/* ---------- running ---------- */

async function recordOf(r: Run, i: IntentView, unit: PlanUnit): Promise<UnitRecord> {
  const had = readUnit(r.home, r.project, r.ref, unit.key);
  if (had && (had.state === "done" || had.plan === i.plan!.version)) return had;
  const places = placesOfUnit(r, unit);
  const root = `${r.branch.slice(0, -"/intent".length)}/${unit.key === "intent" ? "intent-unit" : unit.key}`;
  let branch = root;
  const taken = async () => (await Promise.all(places.map((p) => branchTip(p.dir, branch)))).some(Boolean);
  for (let n = 2; await taken(); n++) branch = `${root}-${n}`;
  if (had) await closeTrees(treeOf(r.home, i, unit.key));
  return freshUnit(unit.key, i.plan!.version, branch, places);
}
/* the next one whose dependencies are in the intent's branch, in the order of the plan */
function nextUnit(home: string, i: IntentView): PlanUnit | null {
  const done = (key: string) => readUnit(home, i.project, i.ref, key)?.state === "done";
  return unitsOf(i).find((u) => !done(u.key) && u.depends_on.every(done)) ?? null;
}

/* one unit; false when it stopped, for the user or for good */
async function workUnit(r: Run, i: IntentView, unit: PlanUnit): Promise<boolean> {
  const u = await recordOf(r, i, unit);
  const put = (state: UnitRecord["state"], text = "") => {
    u.state = state;
    writeUnit(r.home, r.project, r.ref, u);
    log(r, u.key, { kind: "state", state, text });
  };
  try {
    const at = await buildUnit(r, unit, u, treeOf(r.home, i, unit.key));
    if (at === "done") {
      put("done");
      record(r, "unit.done", unit.title);
      return true;
    }
    put("waiting");
    stage(r, "construction", "waiting", { waiting_for: at === "commands" ? "commands" : "unit" });
    record(r, at === "commands" ? "unit.commands" : "unit.waiting", unit.title);
  } catch (e) {
    if (e instanceof Stopped || r.stopping) {
      put("pending");
      stage(r, "construction", "pending");
      return false;
    }
    const known = e instanceof Blocked;
    u.block = { why: known ? e.why : "agent", detail: known ? e.detail : String((e as Error).message) };
    put("blocked", u.block.detail);
    stage(r, "construction", "blocked", { reason: unit.title });
    record(r, "unit.blocked", unit.title);
  }
  return false;
}
async function work(r: Run) {
  for (;;) {
    go(r);
    const i = getIntent(r.home, r.project, r.ref);
    const unit = nextUnit(r.home, i);
    if (unit) {
      if (i.stage.state !== "running") stage(r, "construction", "running");
      if (!(await workUnit(r, i, unit))) return;
      continue;
    }
    if (i.stage.id === "construction") {
      stage(r, "construction", "done");
      record(r, "intent.built", undefined, r.branch);
    }
    try {
      if ((await close(r)) === "user") return;
    } catch (e) {
      const stopped = e instanceof Stopped || r.stopping;
      const state = stopped ? "pending" : "blocked";
      const why = stopped ? "" : (e as Error).message;
      log(r, CLOSING, { kind: "state", state, text: why });
      stage(r, "closing", state, why ? { reason: why.slice(0, 600) } : {});
      if (!stopped) record(r, "closing.blocked");
      return;
    }
  }
}

/* ---------- what the user does ---------- */

function ready(home: string, project: string, wanted: unknown): IntentView {
  const i = getIntent(home, project, wanted);
  openable(i);
  if (i.stage.id !== "construction" && i.stage.id !== "closing")
    throw new ProjectError("invalid", "this intent is not at its construction; its work plan has to be approved first");
  if (i.stage.state === "done") throw new ProjectError("invalid", "this intent is already in the main branch");
  if (isBuilding(home, project, i.ref) || starting.has(keyOf(home, project, i.ref)))
    throw new ProjectError("exists", "agents are already building this intent");
  return i;
}
const needBuilder = () => {
  if (!installedAgents().some((a) => a.id === BUILDER))
    throw new ProjectError("invalid", "only Claude Code builds for now, and it is not installed on this machine");
};
/* the repos of what is already going on: all of them exist */
async function placesNow(home: string, i: IntentView): Promise<Place[]> {
  const repos = await placesOf(home, i);
  const problem = problemOf(repos);
  if (problem) throw new PlaceError(problem.code, problem.message);
  const gone = repos.find((r) => r.state !== "ready");
  if (gone) throw new PlaceError("not-ready", `the repo ${gone.name} is not ready; start the construction again`);
  return repos.map((r) => placeIn(home, i.project, r));
}
/* one act at a time on an intent, also before there is an agent to say so */
async function alone<T>(home: string, i: IntentView, fn: () => Promise<T>): Promise<T> {
  const key = keyOf(home, i.project, i.ref);
  starting.add(key);
  clockAgain();
  try {
    return await fn();
  } finally {
    starting.delete(key);
  }
}

/* Starts the work and answers at once; `end` is for who waits (the terminal). */
function launch(home: string, i: IntentView, places: Place[], by: Actor): Promise<void> {
  const { project, ref } = i;
  const r: Run = {
    home,
    project,
    ref,
    by,
    places,
    branch: i.construction!.branch,
    stopping: false,
    at: new Set(),
    now: new Map(),
    sessions: new Map(),
    passed: new Set(),
  };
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
    const at = i.stage.id === "closing" ? "closing" : "construction";
    try {
      stage(r, at, "running");
      for (const p of places) await intentBranch(p.dir, r.branch);
      await work(r);
    } catch (e) {
      if (e instanceof Stopped) stage(r, at, "pending");
      else stage(r, at, "blocked", { reason: (e as Error).message.slice(0, 600) });
    } finally {
      clearInterval(watch);
      runs.delete(keyOf(home, project, ref));
      clearBuildMark(home, project, ref);
      over();
      release();
    }
  })();
}

/* `commands`: of the only repo, or of each by its name. `repos`: those to create, as the user wants them. `files`: they
   saw what goes in the first commit of a folder that has files. `accept`: the closing goes on with what was found. */
export type BuildInput = {
  mode?: unknown;
  commands?: unknown;
  text?: unknown;
  repos?: unknown;
  files?: unknown;
  accept?: unknown;
};
export type Started = { intent: IntentView; end: Promise<void> };

/* Starts the construction, or goes on with it after a stop. What runs or is created on the machine is what the user read:
   an agent can only start what they already confirmed. On what is stopped, `text` is what the user says to who builds. */
export async function startBuild(home: string, project: string, wanted: unknown, input: BuildInput, by: Actor) {
  const i = ready(home, project, wanted);
  needBuilder();
  const { state, waitingFor } = i.stage;
  if (state === "waiting" && waitingFor === "unit")
    throw new ProjectError("invalid", "a work unit waits for the user: approve it, or ask for changes");
  const mode =
    input.mode === undefined
      ? (i.construction?.mode ?? "auto")
      : pick(input.mode, BUILD_MODES, "the construction mode");
  const text = asked(input.text);
  const mine = ["commands", "repos", "files", "accept"].filter((k) => input[k as keyof BuildInput] !== undefined);
  if (isAgent(by.via) && mine.length)
    throw new ProjectError("invalid", `only the user sets this, on the page of the intent or in the terminal: ${mine}`);
  return alone(home, i, async () => {
    const given = input.repos === undefined ? undefined : chosen(home, i, readRepos(input.repos, by));
    const repos = await placesOf(home, i, given);
    const problem = problemOf(repos);
    if (problem) throw new PlaceError(problem.code, problem.message);
    const commands = commandsFor(input.commands, repos);
    needConsent(home, i, repos, commands, input.files === true, by);
    const say = (name: string, what: string) => {
      addFlow(home, project, i.ref, { unit: "", role: "forge", kind: "repo", text: what, repo: name });
      if (what === "created")
        logActivity(home, project, {
          kind: "repo.created",
          ref: { intent: i.ref, title: i.title, via: by.via },
          to: name,
        });
    };
    const places = await prepareRepos(home, project, repos, say);
    for (const [name, c] of commands) saveCommands(home, project, places.find((p) => p.name === name)!.key, c);
    goOn(home, i, text, places, input.accept === true, by);
    const first = !i.construction;
    const { view } = change(home, project, i.ref, by, (it) => {
      it.construction = {
        ...(it.construction ?? {
          repo: places[0]!.key,
          branch: branchOf(i),
          who: readUserName(home) ?? "",
          ...stamp(home, by),
        }),
        ...(given ? { repos: given } : {}),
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
    const end = launch(home, view, places, by);
    return { intent: getIntent(home, project, i.ref), end } satisfies Started;
  });
}
/* Those the user wants, in place of what the plan says of them. One that exists by now keeps only where it is published. */
export function chosen(home: string, i: IntentView, given: PlanRepo[]): PlanRepo[] {
  const { repos: own, folder } = readSettings(home, i.project);
  const known = own.map((r) => r.name);
  const repos = given.map((r) => ({ ...r, folder: folderOf(r.folder, folder?.path ?? null) ?? r.folder }));
  const names = repos.map((r) => r.name);
  const units = unitsOf(i).map((u) => (u.repos.length ? u : { ...u, repos: names }));
  const wrong = checkRepos(
    repos.filter((r) => !known.includes(r.name)),
    known,
    units,
  );
  if (wrong.length) throw new ProjectError("invalid", wrong.join("; "));
  return repos;
}
function commandsFor(given: unknown, repos: BuildRepo[]): Map<string, Commands> {
  const all = new Map<string, Commands>();
  if (given === undefined) return all;
  if (!isObject(given)) throw new ProjectError("invalid", "the commands are an object, of one repo or by repo");
  if (["prepare", "test", "checks"].some((k) => typeof given[k] === "string" || Array.isArray(given[k]))) {
    if (repos.length > 1) throw new ProjectError("invalid", "say of which repo these commands are");
    return all.set(repos[0]!.name, readCommands(given));
  }
  for (const [name, c] of Object.entries(given)) {
    if (!repos.some((r) => r.name === name)) throw new ProjectError("invalid", `no repo of this plan is "${name}"`);
    all.set(name, readCommands(c));
  }
  return all;
}
/* the repos that a work unit has just started, with the commands it left for the user to confirm */
const foundingOf = (home: string, i: IntentView): Record<string, Commands> | null =>
  (i.stage.waitingFor === "commands" &&
    unitsOf(i)
      .map((u) => readUnit(home, i.project, i.ref, u.key))
      .find((u) => u?.state === "waiting")?.founding) ||
  null;
/* everything the user has to see before it happens, said before anything is touched */
function needConsent(
  home: string,
  i: IntentView,
  repos: BuildRepo[],
  commands: Map<string, Commands>,
  files: boolean,
  by: Actor,
) {
  const makes = repos.filter((r) => r.state === "new" || r.state === "files");
  if (makes.length && isAgent(by.via) && !askedRepos(i).length)
    throw new ProjectError(
      "invalid",
      "the approved plan does not say where the code lives; the user confirms the new repo when they start the construction, on the page of the intent or with `forge build`",
    );
  const full = makes.find((r) => r.state === "files");
  if (full && !files)
    throw new ProjectError(
      "invalid",
      `the folder ${full.path} already has files, which go in the first commit of the repo ${full.name}; the user has to see them and confirm`,
    );
  const starts = foundingOf(home, i);
  const open = repos.filter((r) => !r.confirmed && !commands.has(r.name) && (starts?.[r.name] || !r.empty));
  if (open.length)
    throw new ProjectError(
      "invalid",
      `the user has to confirm the commands that check the work first (${open.map((r) => r.name).join(", ")}): on the page of the intent, or with \`forge build\``,
    );
}
/* what was stopped goes on, with what the user says */
function goOn(home: string, i: IntentView, text: string, places: Place[], accept: boolean, by: Actor) {
  if (i.stage.id === "closing") return unblock(home, i, places, { text, accept }, by);
  const unit = nextUnit(home, i);
  const u = unit && readUnit(home, i.project, i.ref, unit.key);
  if (!u || u.state === "done") return;
  /* the user decided to go on: the count starts again (D155) */
  if (u.state === "blocked") u.attempt = 1;
  /* there was nothing to change, says the user too */
  if (accept && u.block?.why === "nothing") {
    delete u.back;
    u.step = u.parts.some((p) => Object.keys(p.locked).length) ? "checks" : "merge";
    u.approved = u.head ?? undefined;
  }
  if (text) {
    u.asked = { text, at: isoNow() };
    u.back = fill(BUILD.back.asked, { what: text });
    if (u.step === "checks" || u.step === "review" || u.step === "merge") u.step = "code";
  }
  writeUnit(home, i.project, i.ref, u);
}
function asked(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" || v.length > ASK_MAX)
    throw new ProjectError("invalid", `the text takes up to ${ASK_MAX} characters`);
  return v.trim();
}

export type UnitDecision = { unit?: unknown; verdict?: unknown; head?: unknown; comment?: unknown };
/* The user read the change of a unit: it goes in, or back to who builds with what they ask for. `head`: the commits they
   read, so that another one is never approved by accident. */
export async function decideUnit(home: string, project: string, wanted: unknown, input: UnitDecision, by: Actor) {
  const i = ready(home, project, wanted);
  needBuilder();
  const verdict = pick(input.verdict ?? "approved", ["approved", "changes"] as const, "the verdict on the work unit");
  const comment = asked(input.comment);
  if (verdict === "changes" && !comment)
    throw new ProjectError("invalid", "say what to change: the comment is required");
  const waiting =
    i.stage.waitingFor === "unit"
      ? unitsOf(i)
          .map((x) => readUnit(home, project, i.ref, x.key))
          .find((x) => x?.state === "waiting")
      : null;
  if (!waiting || (input.unit !== undefined && input.unit !== waiting.key))
    throw new ProjectError("invalid", "that work unit is not waiting for a decision");
  if (input.head !== waiting.head)
    throw new ProjectError("stale", `the work unit is at the commit ${waiting.head}; read its change again`);
  return alone(home, i, async () => {
    const places = await placesNow(home, i);
    if (places.some((p) => !savedCommands(home, project, p.key) && waiting.parts.some((x) => x.repo === p.key)))
      throw new ProjectError("invalid", "the commands that check the work are not set on this machine");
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
    addFlow(home, project, i.ref, {
      unit: waiting.key,
      role: "forge",
      kind: "decision",
      text: verdict,
      ok: verdict === "approved",
    });
    const title = unitsOf(i).find((x) => x.key === waiting.key)!.title;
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
    const end = launch(home, view, places, by);
    return { intent: getIntent(home, project, i.ref), end } satisfies Started;
  });
}

/* The user tried the whole, criterion by criterion. What is wrong is corrected at once; all right, it can be merged. */
export async function evaluateBuild(home: string, project: string, wanted: unknown, input: EvaluateInput, by: Actor) {
  const i = ready(home, project, wanted);
  return alone(home, i, async () => {
    const places = await placesNow(home, i);
    const next = evaluate(home, i, places, input, by);
    const view = getIntent(home, project, i.ref);
    if (next === "merge") return { intent: view, end: Promise.resolve() } satisfies Started;
    needBuilder();
    const end = launch(home, view, places, by);
    return { intent: getIntent(home, project, i.ref), end } satisfies Started;
  });
}
export async function mergeBuild(home: string, project: string, wanted: unknown, input: MergeInput, by: Actor) {
  const i = ready(home, project, wanted);
  return alone(home, i, async () => {
    await mergeAll(home, i, await placesNow(home, i), i.construction!.branch, input, by);
    return getIntent(home, project, i.ref);
  });
}
/* merged there by someone else: asked of GitHub or GitLab when the user looks */
export async function refreshBuild(home: string, project: string, wanted: unknown, by: Actor) {
  const i = getIntent(home, project, wanted);
  if (i.stage.id !== "closing" || i.stage.waitingFor !== "merge" || starting.has(keyOf(home, project, i.ref))) return i;
  return alone(home, i, async () => {
    await refresh(home, i, await placesNow(home, i), by);
    return getIntent(home, project, i.ref);
  });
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
  await closeTrees(join(home, "local", "worktrees", project, ref));
}
async function closeTrees(root: string) {
  for (const path of worktreesIn(root)) {
    const dir = await mainOf(path);
    if (dir) await closeWorktree(dir, path);
  }
  rmSync(root, { recursive: true, force: true });
}

/* ---------- what the page shows ---------- */

/* `given`: the repos to create as the user is choosing them, before they start */
export async function buildView(
  home: string,
  project: string,
  wanted: unknown,
  given?: PlanRepo[],
): Promise<BuildView> {
  const i = getIntent(home, project, wanted);
  if (!i.plan) throw new ProjectError("invalid", "this intent has no work plan yet");
  const r = runs.get(keyOf(home, project, i.ref));
  const units = unitsOf(i).map((unit) => ({
    unit,
    record: readUnit(home, project, i.ref, unit.key),
    fix: !i.plan!.units.includes(unit),
  }));
  let repos: BuildRepo[] = [];
  let problem: BuildView["problem"] = null;
  try {
    if (!hasProgram("git")) throw new PlaceError("no-git", "the construction needs git, which is not installed here");
    repos = await placesOf(home, i, given);
    problem = problemOf(repos);
    if (!problem && !installedAgents().some((a) => a.id === BUILDER))
      problem = { code: "no-builder", message: "only Claude Code builds for now, and it is not installed here" };
  } catch (e) {
    problem = { code: e instanceof PlaceError ? e.problem : "other", message: (e as Error).message };
  }
  /* a repo that starts here: its commands are what the first work unit left, for the user to confirm */
  const founding = foundingOf(home, i);
  repos = repos.map((x) => {
    const c = !x.confirmed && founding?.[x.name];
    return c ? { ...x, commands: c } : x;
  });
  const known = readSettings(home, project).repos;
  const places = repos
    .filter((x) => x.state === "ready" && known.some((k) => k.key === x.key))
    .map((x) => placeIn(home, project, x));
  return {
    repos,
    problem,
    commandsFor: repos.filter((x) => !x.confirmed && (!!founding?.[x.name] || !x.empty)).map((x) => x.name),
    branch: i.construction?.branch ?? branchOf(i),
    review: reviewPrefsOf(home, project).code,
    running: isBuilding(home, project, i.ref),
    stopping: !!r?.stopping || askedToStop(home, project, i.ref),
    units,
    now: r ? [...r.now.values()] : [],
    closing: await closingView(home, i, i.construction && places.length === repos.length ? places : []),
  };
}

/* the change of a unit, or of everything built so far */
export async function buildDiff(home: string, project: string, wanted: unknown, key?: string) {
  const i = getIntent(home, project, wanted);
  if (!i.construction) throw new ProjectError("invalid", "the construction has not started");
  const places = await placesNow(home, i);
  if (key !== undefined) {
    const u = readUnit(home, project, i.ref, key);
    if (!u?.head || u.parts.some((p) => !p.base))
      throw new ProjectError("not-found", "this work unit has no change yet");
    const all = u.parts.map((p) => {
      const at = places.find((x) => x.key === p.repo) ?? places[0]!;
      return { dir: at.dir, name: at.name, from: p.base!, to: p.head ?? p.base! };
    });
    return { head: u.head, ...(await diffIn(all, PAGE_DIFF_MAX)) };
  }
  const { branch } = i.construction;
  const c = closingOf(home, i);
  const all = await Promise.all(
    places.map(async (p) => {
      const head = await branchTip(p.dir, branch);
      if (!head) throw new ProjectError("not-found", `the branch ${branch} is not on this machine`);
      /* merged, the main branch has it: there would be nothing to compare with */
      const kept = c?.heads[p.key] === head ? c.forks?.[p.key] : null;
      return { dir: p.dir, name: p.name, from: kept ?? (await forkOf(p.dir, head)), to: head };
    }),
  );
  return { head: all.map((x) => x.to).join("+"), ...(await diffIn(all, PAGE_DIFF_MAX)) };
}
