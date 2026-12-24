/* The closing (FL-CLOSE-01, FL-CLOSE-02, D198, D227-D231): every work unit is in the intent's branch, and the whole is
   looked at before it goes to the main one:
     review    others read everything together, for what no unit could show alone; skipped when there was only one
     checks    the repos' commands, on the whole
     evaluate  the user tries it, criterion by criterion
     merge     into the main branch of each repo: here, or by a merge request on GitHub or GitLab
   What fails becomes a work unit of its own (a fix), and the closing starts over. The last two always wait for the user. */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity } from "../projects/activity.ts";
import { isoNow, ProjectError } from "../projects/projects.ts";
import { tilde } from "../projects/settings.ts";
import { BUILD, fill } from "../prompts/prompts.ts";
import {
  branchTip,
  busyMain,
  closeWorktree,
  codeOf,
  fetchMain,
  forkOf,
  intentBranch,
  isAncestor,
  landHere,
  openAt,
  pushTo,
  untracked,
} from "./build-git.ts";
import { folderIn, type Place } from "./build-repos.ts";
import {
  type Bench,
  Blocked,
  command,
  commandsOf,
  failuresOf,
  findingsText,
  go,
  type Job,
  linesOf,
  log,
  type Run,
  record,
  stage,
  tell,
} from "./build-run.ts";
import { CUT, diffIn, look, lookAll, short } from "./build-unit.ts";
import { canUse, hostOf, mergeRequest, openRequest, requestOf } from "./hosts.ts";
import { type Actor, change, getIntent, type IntentView, isObject, stamp } from "./intents.ts";
import { readCriteria, readDoc } from "./prd.ts";
import { reviewPrefsOf } from "./review-settings.ts";
import {
  CLOSING,
  type CloseStep,
  type ClosingMerge,
  type ClosingRecord,
  type ClosingView,
  type CriterionSeen,
  type CriterionVerdict,
  FIX_ROUNDS,
  MERGE_MODES,
  type MergeMode,
  type MergeWay,
  type PlanUnit,
  unitsOf,
} from "./types.ts";
import { addFlow, readClosing, readUnit, writeClosing } from "./units.ts";

const DIFF_MAX = 300_000;
const LENSES = ["spec", "code"] as const;
const FIX_TEXT_MAX = 12_000;

const fresh = (plan: number): ClosingRecord => ({
  plan,
  step: "review",
  round: 0,
  heads: {},
  passed: false,
  checks: [],
  findings: [],
  seen: [],
  merges: [],
  runs: [],
  started: null,
  ended: null,
});
/* the one of this plan */
export function closingOf(home: string, i: IntentView): ClosingRecord | null {
  const c = readClosing(home, i.project, i.ref);
  return c && c.plan === i.plan?.version ? c : null;
}
export const headIn = (c: ClosingRecord) =>
  Object.entries(c.heads)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, h]) => h)
    .join("+");
const jobOf = (r: Run, c: ClosingRecord): Job => ({
  key: CLOSING,
  attempt: c.round + 1,
  runs: c.runs,
  save: () => writeClosing(r.home, r.project, r.ref, c),
});
export const closingRoot = (home: string, project: string, ref: string) =>
  join(home, "local", "worktrees", project, ref, CLOSING);
const benches = (root: string, places: Place[]): (Bench & { place: Place })[] =>
  places.map((p) => ({ repo: p.key, name: p.name, cwd: folderIn(root, p.name, places.length > 1), place: p }));

/* A work unit made of what is wrong. It stays beside the plan the user approved, which does not change. */
function fixOf(i: IntentView, places: Place[], title: string, description: string): PlanUnit {
  const taken = new Set(unitsOf(i).map((u) => u.key));
  let n = 1;
  while (taken.has(`fix-${n}`)) n++;
  return {
    key: `fix-${n}`,
    title: title.replace(/\s+/g, " ").trim().slice(0, 90),
    description: description.slice(0, FIX_TEXT_MAX),
    criteria: [],
    repos: places.map((p) => p.name),
    depends_on: [],
  };
}
export function addFix(home: string, i: IntentView, places: Place[], by: Actor, title: string, description: string) {
  const unit = fixOf(i, places, title, description);
  change(
    home,
    i.project,
    i.ref,
    by,
    (it) => {
      it.construction!.fixes = [...(it.construction!.fixes ?? []), unit];
      it.stages.construction = { state: "pending", at: isoNow() };
      it.stages.closing = { state: "pending", at: isoNow() };
      return undefined;
    },
    true,
  );
  return unit;
}
/* the whole starts over, and only what was found has to be looked at again */
const startOver = (c: ClosingRecord) => {
  Object.assign(c, { step: "review", passed: false, merges: [] });
  delete c.evaluation;
  delete c.accepted;
  delete c.block;
};

/* Goes as far as it can by itself. "fix": there is a unit more to build. "user": it waits for them. */
export async function close(r: Run): Promise<"fix" | "user"> {
  const i = getIntent(r.home, r.project, r.ref);
  const c = closingOf(r.home, i) ?? fresh(i.plan!.version);
  const job = jobOf(r, c);
  const root = closingRoot(r.home, r.project, r.ref);
  const all = benches(root, r.places);
  const several = all.length > 1;
  const at = (step: CloseStep) => {
    c.step = step;
    log(r, CLOSING, { kind: "step", step });
    job.save();
  };
  c.started ??= isoNow();
  delete c.block;
  stage(r, "closing", "running");
  log(r, CLOSING, { kind: "state", state: "running" });
  const wrong = async (kind: "review" | "checks", what: string, first: string): Promise<"fix"> => {
    log(r, CLOSING, { kind: "back", text: first });
    if (c.round >= FIX_ROUNDS) {
      job.save();
      throw new Blocked("failed", what);
    }
    const { title } = addFix(
      r.home,
      getIntent(r.home, r.project, r.ref),
      r.places,
      r.by,
      first,
      tell(BUILD.fix[kind]!, what),
    );
    c.round++;
    const found = c.findings;
    startOver(c);
    c.findings = found;
    log(r, CLOSING, { kind: "state", state: "pending", text: title });
    job.save();
    return "fix";
  };
  try {
    /* with what the main branch has of new, so that what is checked and tried is what will be there */
    const heads: Record<string, string> = {};
    const forks: Record<string, string> = {};
    for (const p of r.places) {
      heads[p.key] = await intentBranch(p.dir, r.branch);
      forks[p.key] = await forkOf(p.dir, heads[p.key]!);
    }
    if (headIn({ ...c, heads }) !== headIn(c)) {
      const back = c.step === "evaluate" || c.step === "merge";
      Object.assign(c, { heads, passed: false, merges: c.merges.filter((m) => m.state === "done") });
      delete c.evaluation;
      /* the review said what it had to say of the work; what came from the main branch goes through the checks */
      c.step = back ? "checks" : "review";
    }
    c.forks = forks;
    for (const b of all) await openAt(b.place.dir, b.cwd, c.heads[b.repo]!);
    go(r);
    if (c.step === "review") {
      const units = unitsOf(i);
      const alone = units.length === 1 && readUnit(r.home, r.project, r.ref, units[0]!.key)?.findings.length === 0;
      if (reviewPrefsOf(r.home, r.project).code) {
        at("review");
        const lenses = again(c, alone);
        const diff = await diffIn(
          all.map((b) => ({ dir: b.place.dir, name: b.name, from: forks[b.repo]!, to: c.heads[b.repo]! })),
          DIFF_MAX,
        );
        const criteria = readCriteria(r.home, r.project, r.ref);
        const user = fill(BUILD.wholeMaterial, {
          title: i.title,
          more: [
            `## The criteria\n\n${criteria.map((x) => `- **${x.id}** · ${x.text}`).join("\n")}`,
            ...(several ? [`## The repos, each in a folder\n\n${all.map((b) => `- ${b.name}/`).join("\n")}`] : []),
          ].join("\n\n"),
          cut: diff.cut ? CUT : "",
          diff: diff.text,
          spec: readDoc(r.home, r.project, r.ref, "spec").text.trim(),
        });
        const answers = await lookAll(
          r,
          lenses.map((l) => look(r, job, l, root, { system: BUILD.whole[l], user })),
        );
        c.findings = [
          ...c.findings.filter((f) => !lenses.includes(f.lens as (typeof LENSES)[number])),
          ...answers.flatMap((a) => a.findings),
        ];
        const seen = answers.find((a) => a.lens === "spec")?.answer.criteria;
        if (seen)
          c.seen = readSeen(
            seen,
            criteria.map((x) => x.id),
          );
        job.save();
        const serious = c.findings.filter((f) => f.serious);
        if (serious.length && !c.accepted) return await wrong("review", findingsText(serious), serious[0]!.problem);
      }
      c.step = "checks";
    }
    if (c.step === "checks") {
      at("checks");
      if (!c.passed && !r.places.every((p) => r.passed.has(c.heads[p.key]!))) {
        c.checks = [];
        for (const b of all) {
          const { prepare } = commandsOf(r, b.repo);
          b.left = await untracked(b.cwd);
          if (prepare) {
            const done = await command(r, job, b, "prepare", prepare, several);
            if (!done.ok) throw new Blocked("prepare", done.output ?? "");
          }
          for (const [name, line] of linesOf(commandsOf(r, b.repo))) {
            const x = await command(r, job, b, name, line, several);
            c.checks.push(x);
            log(r, CLOSING, {
              kind: "check",
              text: x.name,
              ok: x.ok,
              seconds: x.seconds,
              ...(x.repo ? { repo: x.repo } : {}),
            });
          }
        }
        const failed = c.checks.filter((x) => !x.ok);
        if (failed.length && !c.accepted)
          return await wrong("checks", failuresOf(r, c.checks), failed.map((x) => x.name).join(", "));
      }
      c.passed = true;
      c.step = "evaluate";
    }
    if (c.step === "evaluate" && c.evaluation) c.step = "merge";
    at(c.step);
    const waiting_for = c.step === "merge" ? ("merge" as const) : ("evaluation" as const);
    stage(r, "closing", "waiting", { waiting_for });
    log(r, CLOSING, { kind: "state", state: "waiting" });
    record(r, waiting_for === "merge" ? "closing.merging" : "closing.waiting");
    return "user";
  } catch (e) {
    if (e instanceof Blocked) {
      c.block = { why: e.why, detail: e.detail };
      job.save();
    } else job.save();
    throw e;
  }
}
/* everyone the first time; after a correction, only who had found something serious */
function again(c: ClosingRecord, alone: boolean) {
  const had = LENSES.filter((l) => c.findings.some((f) => f.lens === l && f.serious));
  /* a plan of one unit was already read as a whole: only what the user needs to try it is missing */
  if (had.length) return had;
  return alone || c.round ? LENSES.slice(0, 1) : [...LENSES];
}
function readSeen(v: unknown, known: string[]): CriterionSeen[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x): CriterionSeen[] => {
    if (!isObject(x) || typeof x.id !== "string" || !known.includes(x.id)) return [];
    return [{ id: x.id, met: x.met !== false, evidence: short(x.evidence), how: short(x.how) }];
  });
}

/* ---------- what the user does ---------- */

export type EvaluateInput = { criteria?: unknown; head?: unknown; text?: unknown };
/* The user tried it. `head`: what they had in front of them. All of them right: it can go to the main branch. */
export function evaluate(
  home: string,
  i: IntentView,
  places: Place[],
  input: EvaluateInput,
  by: Actor,
): "merge" | "fix" {
  const c = closingOf(home, i);
  if (!c || i.stage.id !== "closing" || i.stage.waitingFor !== "evaluation")
    throw new ProjectError("invalid", "this intent is not waiting for the evaluation of what was built");
  if (input.head !== headIn(c))
    throw new ProjectError(
      "stale",
      `what was built is at ${headIn(c)}; look at it again before saying whether it is right`,
    );
  const known = readCriteria(home, i.project, i.ref);
  if (!Array.isArray(input.criteria)) throw new ProjectError("invalid", "say, for each criterion, whether it is right");
  const said = new Map(
    input.criteria.map((x): [string, CriterionVerdict] => {
      if (!isObject(x) || typeof x.id !== "string" || typeof x.ok !== "boolean")
        throw new ProjectError("invalid", "each criterion has its id and ok, true or false");
      const note = typeof x.note === "string" ? x.note.trim().slice(0, 2_000) : "";
      if (!x.ok && !note) throw new ProjectError("invalid", `say what is wrong with ${x.id}: the note is required`);
      return [x.id, { id: x.id, ok: x.ok, note }];
    }),
  );
  const missing = known.filter((k) => !said.has(k.id));
  if (missing.length)
    throw new ProjectError("invalid", `these criteria have no answer: ${missing.map((k) => k.id).join(", ")}`);
  const criteria = known.map((k) => said.get(k.id)!);
  const wrong = criteria.filter((x) => !x.ok);
  const who = readUserName(home) ?? "";
  change(home, i.project, i.ref, by, (it) => {
    it.decisions.push({
      what: "evaluation",
      verdict: wrong.length ? "changes" : "approved",
      who,
      ...(wrong.length ? { comment: wrong.map((x) => `${x.id}: ${x.note}`).join("\n") } : {}),
      ...stamp(home, by),
    });
    if (!wrong.length) it.stages.closing = { state: "waiting", at: isoNow(), waiting_for: "merge" };
    return undefined;
  });
  addFlow(home, i.project, i.ref, {
    unit: CLOSING,
    role: "forge",
    kind: "decision",
    text: wrong.length ? "changes" : "approved",
    ok: !wrong.length,
  });
  logActivity(home, i.project, {
    kind: wrong.length ? "closing.changes" : "closing.approved",
    ref: { intent: i.ref, title: i.title, via: by.via },
  });
  if (!wrong.length) {
    c.evaluation = { ...stamp(home, by), who, head: headIn(c), criteria };
    c.step = "merge";
    writeClosing(home, i.project, i.ref, c);
    addFlow(home, i.project, i.ref, { unit: CLOSING, role: "forge", kind: "step", text: "", step: "merge" });
    return "merge";
  }
  const text = wrong
    .map((x) => `- **${x.id}** · ${known.find((k) => k.id === x.id)!.text}\n  What the user saw: ${x.note}`)
    .join("\n");
  addFix(home, i, places, by, wrong[0]!.note, tell(BUILD.fix.evaluation!, text));
  startOver(c);
  c.findings = [];
  c.round = 0; // the user decided to go on: the count starts again
  writeClosing(home, i.project, i.ref, c);
  return "fix";
}

/* It stopped with something still wrong: the user has it corrected once more, with what they say, or goes on as it is. */
export function unblock(
  home: string,
  i: IntentView,
  places: Place[],
  input: { text?: string; accept?: boolean },
  by: Actor,
) {
  const c = closingOf(home, i);
  if (!c?.block) return;
  if (c.block.why === "failed") {
    if (input.accept) c.accepted = true;
    else {
      const more = input.text ? `\n\n${tell(BUILD.fix.asked!, input.text)}` : "";
      const first = c.findings.find((f) => f.serious)?.problem ?? c.block.detail.split("\n")[0]!;
      const kind = c.step === "checks" ? "checks" : "review";
      addFix(home, i, places, by, first, `${tell(BUILD.fix[kind]!, c.block.detail)}${more}`);
      const found = c.findings;
      startOver(c);
      c.findings = found;
      c.round = 1;
    }
  }
  delete c.block;
  writeClosing(home, i.project, i.ref, c);
}

/* ---------- into the main branch ---------- */

const requestText = (home: string, i: IntentView, c: ClosingRecord): string => {
  const criteria = readCriteria(home, i.project, i.ref);
  const done = unitsOf(i).filter((u) => readUnit(home, i.project, i.ref, u.key)?.state === "done");
  return [
    done.map((u) => `- ${u.title}`).join("\n"),
    criteria
      .map((k) => `- [${c.evaluation?.criteria.find((x) => x.id === k.id)?.ok ? "x" : " "}] ${k.id} · ${k.text}`)
      .join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
};
export type MergeInput = { modes?: unknown; push?: unknown; confirm?: unknown };
/* One repo after the other, in the order of the plan. What went in stays in, and one that did not says why: doing it again
   goes on from there. A merge request is opened first, and merged there by another act, or by whoever approves it. */
export async function mergeAll(
  home: string,
  wanted: IntentView,
  places: Place[],
  branch: string,
  input: MergeInput,
  by: Actor,
) {
  const i = wanted;
  const c = closingOf(home, i);
  if (!c?.evaluation || i.stage.id !== "closing" || i.stage.waitingFor !== "merge")
    throw new ProjectError("invalid", "it only goes to the main branch after the user evaluates what was built");
  const modes = isObject(input.modes) ? input.modes : {};
  const title = `${i.type ?? "feat"}: ${i.title}`.slice(0, 72).trim();
  const ways = await waysOf(places, branch);
  /* what was evaluated is what goes in */
  for (const p of places) {
    if (c.merges.some((m) => m.repo === p.key && m.state !== "failed")) continue;
    const tip = await branchTip(p.dir, branch);
    if (tip !== c.heads[p.key])
      throw new ProjectError("stale", "the intent's branch changed after the evaluation; go on with the closing first");
    if (!(await isAncestor(p.dir, (await codeOf(p.dir)).tip, tip!)))
      throw new ProjectError("stale", `the main branch of ${p.name} has something new; check it together first`);
  }
  for (const p of places) {
    const had = c.merges.find((m) => m.repo === p.key);
    if (had?.state === "done") continue;
    const way = ways.find((x) => x.repo === p.key)!;
    const asked = modes[p.name] ?? modes[p.key] ?? had?.mode ?? way.modes[0];
    if (!MERGE_MODES.includes(asked as MergeMode) || !way.modes.includes(asked as MergeMode))
      throw new ProjectError("invalid", `${p.name} can only be merged by: ${way.modes.join(", ")}`);
    const mode = asked as MergeMode;
    let m: ClosingMerge = { repo: p.key, name: p.name, mode, state: "failed", into: way.into };
    try {
      if (mode === "local") {
        const made = await landHere(p.dir, branch, `Merge ${branch}\n\n${i.title}`);
        if (!made) throw new ProjectError("invalid", "it conflicts with what is in the main branch");
        m = { ...m, state: "done", into: made.name, commit: made.commit };
        if (input.push === true && way.remote) {
          const failed = await pushTo(p.dir, made.name);
          m = { ...m, pushed: !failed, ...(failed ? { error: failed } : {}) };
        }
      } else if (had?.state === "open" && had.url) {
        m = had;
        const now = await requestOf(p.dir, p.remote, had.url);
        if (now?.state === "open") await mergeRequest(p.dir, p.remote, had.url, c.heads[p.key]!);
        const then = await requestOf(p.dir, p.remote, had.url);
        if (then?.state === "merged") m = await landed(p, m);
        else if (then?.state === "closed") m = { ...m, state: "failed", error: "closed" };
      } else {
        const failed = await pushTo(p.dir, branch);
        if (failed) throw new ProjectError("invalid", failed);
        const url = await openRequest(p.dir, p.remote, {
          from: branch,
          into: way.into,
          title,
          text: requestText(home, i, c),
        });
        m = { ...m, state: "open", url };
      }
    } catch (e) {
      m = {
        ...m,
        ...(had?.state === "open" ? { state: "open" as const } : {}),
        error: (e as Error).message.slice(0, 600),
      };
    }
    keep(c, m);
    writeClosing(home, i.project, i.ref, c);
    addFlow(home, i.project, i.ref, {
      unit: CLOSING,
      role: "forge",
      kind: "merge",
      text: m.commit ?? m.url ?? m.error ?? "",
      ok: m.state !== "failed" && !m.error,
      ...(places.length > 1 ? { repo: p.name } : {}),
    });
    /* the next ones wait for this one to be right (D149) */
    if (m.state === "failed") break;
  }
  await finish(home, i, places, c, by);
}
const keep = (c: ClosingRecord, m: ClosingMerge) => {
  const at = c.merges.findIndex((x) => x.repo === m.repo);
  if (at < 0) c.merges.push(m);
  else c.merges[at] = m;
};
/* merged there: the next intent starts from it, so its code has to be known here */
async function landed(p: Place, m: ClosingMerge): Promise<ClosingMerge> {
  await fetchMain(p.dir, m.into);
  const { error: _, ...rest } = m;
  return { ...rest, state: "done" };
}

/* the merge requests as they are there now; one merged by someone else counts the same */
export async function refresh(home: string, i: IntentView, places: Place[], by: Actor) {
  const c = closingOf(home, i);
  if (!c) return;
  let changed = false;
  for (const m of c.merges.filter((x) => x.state === "open" && x.url)) {
    const p = places.find((x) => x.key === m.repo);
    const now = p && (await requestOf(p.dir, p.remote, m.url!));
    if (!p || !now || now.state === "open") continue;
    keep(c, now.state === "merged" ? await landed(p, m) : { ...m, state: "failed", error: "closed" });
    changed = true;
  }
  if (!changed) return;
  writeClosing(home, i.project, i.ref, c);
  await finish(home, i, places, c, by);
}
async function finish(home: string, i: IntentView, places: Place[], c: ClosingRecord, by: Actor) {
  if (!places.every((p) => c.merges.some((m) => m.repo === p.key && m.state === "done"))) return;
  c.ended = isoNow();
  writeClosing(home, i.project, i.ref, c);
  change(home, i.project, i.ref, by, (it) => {
    it.stages.closing = { state: "done", at: isoNow() };
    it.decisions.push({ what: "merge", verdict: "approved", who: readUserName(home) ?? "", ...stamp(home, by) });
    return undefined;
  });
  addFlow(home, i.project, i.ref, { unit: CLOSING, role: "forge", kind: "state", text: "", state: "done" });
  logActivity(home, i.project, {
    kind: "intent.closed",
    ref: { intent: i.ref, title: i.title, via: by.via },
    to: [...new Set(c.merges.map((m) => m.into))].join(", "),
  });
  for (const b of benches(closingRoot(home, i.project, i.ref), places)) await closeWorktree(b.place.dir, b.cwd);
  rmSync(closingRoot(home, i.project, i.ref), { recursive: true, force: true });
}

/* ---------- what the page shows ---------- */

export async function waysOf(places: Place[], branch: string): Promise<MergeWay[]> {
  return Promise.all(
    places.map(async (p): Promise<MergeWay> => {
      const { name } = await codeOf(p.dir);
      const host = p.remote ? hostOf(p.remote) : null;
      const there = !!host && name !== branch && (await canUse(host, p.remote));
      return {
        repo: p.key,
        name: p.name,
        into: name,
        modes: there ? ["mr", "local"] : ["local"],
        remote: !!p.remote,
        problem: await busyMain(p.dir).then((at) => at && tilde(at)),
      };
    }),
  );
}
export async function closingView(home: string, i: IntentView, places: Place[]): Promise<ClosingView> {
  const record = closingOf(home, i);
  const { stage: now } = i;
  const open = !!record && now.id === "closing" && now.state !== "done";
  return {
    record,
    head: record ? headIn(record) : null,
    folders: open
      ? benches(closingRoot(home, i.project, i.ref), places).map((b) => ({ name: b.name, path: tilde(b.cwd) }))
      : [],
    ways: open && now.waitingFor === "merge" ? await waysOf(places, i.construction!.branch) : [],
  };
}
