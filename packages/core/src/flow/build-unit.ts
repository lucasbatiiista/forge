/* One work unit, from its folder to the intent's branch (build.ts says which, and when):
     prepare  a folder of its own for the unit, the repo's dependencies, and its checks passing before any change
     tests    an agent writes the acceptance tests; they must fail, and from there on nobody changes them
     code     another one builds
     checks   Forge runs the repo's commands, with no AI
     review   others look at the change, each from its point of view, without knowing how it was made
     merge    into the intent's branch, never the user's nor the default one
   A unit can touch more than one repo: it has a part in each, and they go in together or not at all.
   What fails goes back to who builds, up to ATTEMPTS; after that, and whenever something was agreed that does not hold,
   the unit stops and the user decides. */
import { rmSync } from "node:fs";
import { agentAnswer } from "../llm/agent.ts";
import { parseObject } from "../llm/llm.ts";
import { isoNow } from "../projects/projects.ts";
import { BUILD, fill } from "../prompts/prompts.ts";
import {
  branchTip,
  changedFiles,
  closeWorktree,
  commitAll,
  commitFiles,
  diffOf,
  hashesOf,
  joined,
  moveTo,
  openWorktree,
  putBack,
  sizeOf,
  tidy,
  trackedFiles,
} from "./build-git.ts";
import { folderIn, type Place, reposOfUnit } from "./build-repos.ts";
import {
  act,
  type Bench,
  Blocked,
  BUILDER,
  command,
  commandsOf,
  failuresOf,
  findingsText,
  follow,
  go,
  type Job,
  linesOf,
  log,
  type Run,
  TEXT_MAX,
  tell,
  working,
} from "./build-run.ts";
import { lockFiles, readCommands, saidCommands, suggestCommands, testFiles } from "./checks.ts";
import { getIntent } from "./intents.ts";
import { readCriteria, readDoc } from "./prd.ts";
import { reviewPrefsOf } from "./review-settings.ts";
import type { Driver } from "./turn.ts";
import { claudeTurn } from "./turn-claude.ts";
import {
  ATTEMPTS,
  type BuildStep,
  type Commands,
  isShort,
  LENSES,
  type Lens,
  type PlanUnit,
  type Profile,
  SHORT_UNIT,
  type UnitFinding,
  type UnitPart,
  type UnitRecord,
  unitsOf,
} from "./types.ts";
import { readUnit, savedCommands, writeUnit } from "./units.ts";

const TURN_MS = 45 * 60_000;
const REVIEW_MS = 15 * 60_000;
const DIFF_MAX = 150_000;
const FINDINGS_MAX = 6;
const NOTES = ["list_notes", "read_note", "search_notes"];
const BLOCKED_RE = /^\W*BLOCKED:\s*(.+)$/ms;

export type Site = Bench & { place: Place; part: UnitPart };
type Work = {
  r: Run;
  u: UnitRecord;
  unit: PlanUnit;
  job: Job;
  root: string;
  sites: Site[];
  profile: Profile | null;
};

export const jobOf = (r: Run, u: UnitRecord): Job => ({
  key: u.key,
  get attempt() {
    return u.attempt;
  },
  runs: u.runs,
  save: () => writeUnit(r.home, r.project, r.ref, u),
});
const several = (w: Work) => w.sites.length > 1;
/* what the user reads and approves, in every repo */
export const headOf = (parts: UnitPart[]) => parts.map((p) => p.head ?? p.base).join("+");
const under = (w: Work, s: Site) => (several(w) ? s.name : "");
const step = (w: Work, to: BuildStep) => {
  w.u.step = to;
  log(w.r, w.u.key, { kind: "step", step: to, attempt: w.u.attempt });
};

/* One turn of the agent that writes. In a retry it goes back to its conversation; without one (Forge restarted), it is
   told everything again. */
async function writes(w: Work, role: "tests" | "code", task: string): Promise<string> {
  const { r, u, job } = w;
  const id = `${u.key} ${role}`;
  const said = await working(r, job, role, BUILDER, "", async (tokens) => {
    const turn = async (session: string | null): Promise<string> => {
      const back = u.back ? `${u.back}\n\n${BUILD.back.end}` : "";
      const message = session && back ? back : [material(w, task), back].filter(Boolean).join("\n\n");
      let said = "";
      const driver = claudeTurn(
        {
          home: r.home,
          project: r.project,
          cwd: w.root,
          folders: [],
          session,
          message,
          tools: [],
          build: { system: several(w) ? `${BUILD.system}\n\n${BUILD.repos}` : BUILD.system },
        },
        [],
        {
          session: (s) => void r.sessions.set(id, s),
          apiKey: () => {},
          usage: () => {},
          partial: () => {},
          tokens,
          item: (x) => {
            if (x.kind === "text") {
              said = x.text;
              log(r, u.key, { kind: "text", role, text: x.text });
            } else if (x.kind === "tool") act(r, job, role, x.tool ?? "", x.text);
          },
        },
      );
      const { failure, lost } = await follow(r, driver, TURN_MS);
      go(r);
      if (lost) return turn(null);
      if (failure !== null) throw new Blocked("agent", failure.slice(0, 600) || "the agent stopped without saying why");
      return said;
    };
    return turn(r.sessions.get(id) ?? null);
  });
  const wrong = BLOCKED_RE.exec(said)?.[1];
  if (wrong) throw new Blocked("spec", wrong.trim().slice(0, TEXT_MAX));
  return said;
}

/* what the unit has to make true, for every agent on it */
function about(w: Work): string {
  const { r, u, unit } = w;
  const i = getIntent(r.home, r.project, r.ref);
  const mine = readCriteria(r.home, r.project, r.ref).filter((c) => unit.criteria.includes(c.id));
  const others = unitsOf(i).filter((x) => x.key !== unit.key);
  const isDone = (key: string) => readUnit(r.home, r.project, r.ref, key)?.state === "done";
  const list = (title: string, lines: string[]) => (lines.length ? `## ${title}\n\n${lines.join("\n")}` : "");
  return [
    list("The repos, each in a folder", several(w) ? w.sites.map((s) => `- ${s.name}/`) : []),
    list(
      "Its criteria",
      mine.map((c) => `- **${c.id}** · ${c.text}`),
    ),
    list("What is already there", [
      ...(w.u.partly ? [BUILD.profiles.later!] : []),
      ...(w.u.failing ? [fill(BUILD.profiles.failing, { output: w.u.failing })] : []),
    ]),
    list("What kind of work it is", w.profile === "refactor" ? [BUILD.profiles["refactor-review"]!] : []),
    list(
      "The locked acceptance tests",
      /* of a refactor they are all the tests of the repo */
      (w.profile === "refactor" ? [] : w.sites).flatMap((s) =>
        Object.keys(s.part.locked).map((f) => `- ${under(w, s) ? `${s.name}/` : ""}${f}`),
      ),
    ),
    list(
      "The other work units, which are not part of this one",
      others.map((x) => `- ${x.title}: ${isDone(x.key) ? "already here" : "not built yet"}`),
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}
const material = (w: Work, task: string) =>
  fill(BUILD.material, {
    task,
    title: w.unit.title,
    description: w.unit.description,
    more: about(w),
    spec: readDoc(w.r.home, w.r.project, w.r.ref, "spec").text.trim(),
  });

/* ---------- the steps ---------- */

const subject = (type: string, title: string) => `${type}: ${title}`.slice(0, 72).trim();
/* everything left in every folder, as a commit in each */
async function commit(w: Work, message: string) {
  for (const s of w.sites) {
    const was = s.part.head ?? s.part.base;
    s.part.head = await commitAll(s.cwd, message, s.left ?? []);
    if (s.part.head !== was)
      log(w.r, w.u.key, { kind: "commit", text: s.part.head, ...(several(w) ? { repo: s.name } : {}) });
  }
  w.u.head = headOf(w.sites.map((s) => s.part));
}

/* what failed goes back to who builds, while there are attempts */
function goBack(w: Work, back: string, detail: string) {
  const { u, r } = w;
  log(r, u.key, { kind: "back", text: detail });
  u.back = back;
  u.step = "code";
  if (u.attempt >= ATTEMPTS) throw new Blocked("attempts", detail);
  u.attempt++;
  w.job.save();
}

async function prepare(w: Work) {
  const { r, u, job } = w;
  for (const s of w.sites) {
    const line = commandsOf(r, s.repo).prepare;
    if (!line) continue;
    const done = await command(r, job, s, "prepare", line, several(w));
    if (!done.ok) throw new Blocked("prepare", done.output ?? "");
    /* the exact versions of a repo that starts here are part of it */
    const locks = u.founding?.[s.name] ? lockFiles(s.left ?? []) : [];
    if (locks.length && s.part.head) {
      s.part.head = await commitFiles(s.cwd, locks, "build: lock the versions of the dependencies");
      s.left = s.left?.filter((f) => !locks.includes(f));
      u.head = headOf(w.sites.map((x) => x.part));
    }
    s.part.left = s.left;
  }
  if (u.step !== "prepare") return;
  /* a check that fails already would say nothing of the work */
  u.checks = [];
  for (const s of w.sites) {
    if (r.passed.has(s.part.base!)) continue;
    let broken = false;
    for (const [name, line] of linesOf(commandsOf(r, s.repo))) {
      const c = await command(r, job, s, name, line, several(w));
      if (c.ok) continue;
      /* a test that fails already can be the very thing to correct */
      if (w.profile !== "bugfix" || name !== "test") throw new Blocked("baseline", `${line}\n\n${c.output}`);
      broken = true;
      u.failing = `${several(w) ? `${s.name}: ` : ""}${line}\n\n${c.output}`.slice(0, TEXT_MAX);
      log(r, u.key, { kind: "note", text: "failing", ...(several(w) ? { repo: s.name } : {}) });
    }
    if (!broken) r.passed.add(s.part.base!);
  }
}

async function writeTests(w: Work) {
  const { r, u, job } = w;
  for (let left = 1; ; left--) {
    const bug = w.profile === "bugfix";
    await writes(w, "tests", bug ? `${BUILD.tests}\n\n${BUILD.profiles["bugfix-tests"]}` : BUILD.tests);
    await commit(w, subject("test", w.unit.title));
    const wrote = await Promise.all(w.sites.map((s) => changedFiles(s.cwd, s.part.base!, s.part.head!)));
    let red = false;
    for (const [n, s] of w.sites.entries()) {
      const { test } = commandsOf(r, s.repo);
      if (wrote[n]!.length && test) red = !(await command(r, job, s, "test", test, several(w))).ok || red;
    }
    const files = wrote.flat();
    if (files.length && red) {
      for (const [n, s] of w.sites.entries()) {
        s.part.tests = s.part.head;
        s.part.locked = await hashesOf(s.cwd, s.part.head!, wrote[n]!.length ? testFiles(wrote[n]!) : []);
      }
      log(r, u.key, { kind: "note", text: u.failing ? "locked-failing" : "locked" });
      delete u.back;
      return;
    }
    /* what changed in the document may be there already: who builds says it, and the user reads it */
    if (!left && u.partly) {
      for (const [n, s] of w.sites.entries()) {
        s.part.tests = s.part.head;
        s.part.locked = await hashesOf(s.cwd, s.part.head!, wrote[n]!.length ? testFiles(wrote[n]!) : []);
      }
      log(r, u.key, { kind: "note", text: "there" });
      delete u.back;
      return;
    }
    if (!left)
      throw files.length
        ? new Blocked(bug ? "not-reproduced" : "green", files.join("\n"))
        : new Blocked("no-tests", "the agent left no acceptance test");
    u.back = files.length ? (bug ? BUILD.profiles["bugfix-green"]! : BUILD.back.green!) : BUILD.back["no-tests"]!;
    job.save();
  }
}

/* a refactor is held by the tests there already are: they pass now, and nobody changes them (FL-TRACK-03) */
async function lockAll(w: Work) {
  for (const s of w.sites) {
    const files = await trackedFiles(s.cwd, s.part.base!);
    const found = testFiles(files);
    s.part.tests = s.part.base;
    /* with no test in it, `testFiles` gives everything back */
    s.part.locked = found.length < files.length ? await hashesOf(s.cwd, s.part.base!, found) : {};
  }
  if (w.sites.some((s) => Object.keys(s.part.locked).length)) log(w.r, w.u.key, { kind: "note", text: "kept" });
}

async function check(w: Work): Promise<boolean> {
  const { r, u, job } = w;
  u.checks = [];
  const add = (c: UnitRecord["checks"][number]) => {
    u.checks.push(c);
    log(r, u.key, { kind: "check", text: c.name, ok: c.ok, seconds: c.seconds, ...(c.repo ? { repo: c.repo } : {}) });
    job.save();
  };
  const touched: string[] = [];
  let locks = 0;
  for (const s of w.sites) {
    const files = Object.keys(s.part.locked);
    locks += files.length;
    const now = await hashesOf(s.cwd, s.part.head!, files);
    const changed = files.filter((f) => now[f] !== s.part.locked[f]);
    if (!changed.length) continue;
    await putBack(s.cwd, s.part.tests!, changed);
    s.part.head = await commitAll(s.cwd, "test: put the acceptance tests back", s.left ?? []);
    touched.push(...changed.map((f) => (several(w) ? `${s.name}/${f}` : f)));
  }
  u.head = headOf(w.sites.map((s) => s.part));
  if (locks)
    add({ name: "locked", ok: !touched.length, seconds: 0, ...(touched.length ? { output: touched.join("\n") } : {}) });
  for (const s of w.sites)
    for (const [name, line] of linesOf(commandsOf(r, s.repo))) add(await command(r, job, s, name, line, several(w)));
  const sizes = await Promise.all(w.sites.map((s) => sizeOf(s.cwd, s.part.base!, s.part.head!)));
  u.size = sizes.reduce((a, b) => ({
    files: a.files + b.files,
    added: a.added + b.added,
    removed: a.removed + b.removed,
  }));
  const failed = u.checks.filter((c) => !c.ok);
  if (!failed.length) return true;
  const said = [
    ...(touched.length ? [tell(BUILD.back.locked!, touched.join(", "))] : []),
    failuresOf(r, u.checks),
  ].filter(Boolean);
  goBack(w, tell(BUILD.back.failed!, said.join("\n\n")), failed.map((c) => c.name).join(", "));
  return false;
}

export const short = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, TEXT_MAX) : "");
/* one point of view on a change, by an agent that only reads; a finding that shows nothing is thrown away (D120) */
export async function look(
  r: Run,
  job: Job,
  lens: Lens,
  cwd: string,
  ask: { system: string; user: string },
): Promise<{ lens: Lens; findings: UnitFinding[]; answer: Record<string, unknown> }> {
  const role = `review-${lens}` as const;
  return working(r, job, role, BUILDER, "", async (tokens) => {
    let mine: Driver | null = null;
    try {
      const got = await agentAnswer(
        r.home,
        BUILDER,
        { ...ask, server: { args: ["--page", NOTES.join(",")], tools: NOTES } },
        REVIEW_MS,
        {
          project: r.project,
          cwd,
          folders: [],
          started: (d) => {
            mine = d;
            r.at.add(d);
          },
          act: (x) => act(r, job, role, x.tool ?? "", x.text),
          tokens,
        },
      );
      go(r);
      const answer = parseObject(got.text) as Record<string, unknown>;
      if (!Array.isArray(answer.findings)) throw new Error("the review came without its list of findings");
      const findings = answer.findings.flatMap((f): UnitFinding[] => {
        const v = (f ?? {}) as Record<string, unknown>;
        const [problem, evidence] = [short(v.problem), short(v.evidence)];
        return problem && evidence
          ? [{ lens, serious: v.serious === true, problem, evidence, suggestion: short(v.suggestion) }]
          : [];
      });
      for (const f of findings.slice(0, FINDINGS_MAX))
        log(r, job.key, { kind: "finding", role, text: f.problem, ok: !f.serious });
      return { lens, findings: findings.slice(0, FINDINGS_MAX), answer };
    } catch (e) {
      go(r);
      throw new Blocked("agent", (e as Error).message.slice(0, 600));
    } finally {
      if (mine) r.at.delete(mine);
    }
  });
}
/* several at once; one that cannot run stops the rest from counting */
export async function lookAll<T>(r: Run, all: Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(all);
  go(r);
  const failed = settled.find((s) => s.status === "rejected");
  if (failed) throw failed.reason;
  return settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
}
/* the change in every repo, as one text */
export async function diffIn(
  all: { dir: string; name: string; from: string; to: string }[],
  max: number,
): Promise<{ text: string; cut: boolean }> {
  const parts = await Promise.all(all.map((x) => diffOf(x.dir, x.from, x.to, max, all.length > 1 ? x.name : "")));
  const text = parts
    .map((p) => p.text)
    .filter(Boolean)
    .join("\n");
  return { text: text.slice(0, max), cut: text.length > max || parts.some((p) => p.cut) };
}
export const CUT = " (only its beginning: read the rest in the files of this folder)";

async function review(w: Work): Promise<boolean> {
  const { r, u, unit, job } = w;
  /* after a correction, only who had found something serious looks again */
  const again = LENSES.filter((l) => u.findings.some((f) => f.lens === l && f.serious));
  const lenses = again.length ? again : LENSES;
  const diff = await diffIn(
    w.sites.map((s) => ({ dir: s.cwd, name: s.name, from: s.part.base!, to: s.part.head! })),
    DIFF_MAX,
  );
  const user = fill(BUILD.reviewMaterial, {
    title: unit.title,
    description: unit.description,
    more: about(w),
    cut: diff.cut ? CUT : "",
    diff: diff.text,
    spec: readDoc(r.home, r.project, r.ref, "spec").text.trim(),
  });
  const all = await lookAll(
    r,
    lenses.map((l) => look(r, job, l, w.root, { system: BUILD.review[l], user })),
  );
  u.findings = [...u.findings.filter((f) => !lenses.includes(f.lens)), ...all.flatMap((a) => a.findings)];
  const risk = short(all.find((a) => a.lens === "spec")?.answer.risk);
  if (risk) u.risk = risk;
  job.save();
  const serious = u.findings.filter((f) => f.serious);
  if (!serious.length) return true;
  goBack(w, tell(BUILD.back.findings!, findingsText(serious)), serious.map((f) => f.problem).join("\n"));
  return false;
}

/* a commit in each repo, all of them or none */
async function goIn(w: Work) {
  const { r, u, unit } = w;
  const made = [];
  for (const s of w.sites) {
    const commit = await joined(s.place.dir, r.branch, s.part.head!, `Merge ${u.branch}\n\n${unit.title}`);
    if (!commit) throw new Blocked("conflict", several(w) ? `${u.branch} (${s.name})` : u.branch);
    made.push({ s, commit });
  }
  for (const { s, commit } of made) {
    await moveTo(s.place.dir, r.branch, commit);
    s.part.merged = commit;
    if (commit === s.part.head || (await sizeOf(s.place.dir, s.part.head!, commit)).files === 0) r.passed.add(commit);
    log(r, u.key, { kind: "merge", text: commit, ...(several(w) ? { repo: s.name } : {}) });
  }
}

/* ---------- the unit ---------- */

export const freshUnit = (key: string, plan: number, branch: string, places: Place[]): UnitRecord => ({
  key,
  plan,
  state: "pending",
  step: "prepare",
  attempt: 1,
  branch,
  parts: places.map((p) => ({
    repo: p.key,
    name: p.name,
    base: null,
    tests: null,
    locked: {},
    head: null,
    merged: null,
  })),
  head: null,
  size: null,
  checks: [],
  findings: [],
  runs: [],
  started: null,
  ended: null,
});
export function placesOfUnit(r: Run, unit: PlanUnit): Place[] {
  return reposOfUnit(unit.repos, r.places).map((n) => r.places.find((p) => p.name === n)!);
}

/* From wherever it is to the intent's branch. "read": it waits for the user to read it; "commands": the repo starts with
   it, and the user has to confirm what checks it from here on. */
export async function buildUnit(
  r: Run,
  unit: PlanUnit,
  u: UnitRecord,
  root: string,
): Promise<"done" | "read" | "commands"> {
  const i = getIntent(r.home, r.project, r.ref);
  const sites = u.parts.map((part, n): Site => {
    const place = r.places.find((p) => p.key === part.repo) ?? placesOfUnit(r, unit)[n]!;
    Object.assign(part, { repo: place.key, name: place.name });
    const cwd = folderIn(root, place.name, u.parts.length > 1);
    return { repo: place.key, name: place.name, cwd, place, part, left: part.left };
  });
  const w: Work = { r, u, unit, job: jobOf(r, u), root, sites, profile: i.profile };
  const { save } = w.job;
  u.state = "running";
  u.started ??= isoNow();
  delete u.block;
  /* nothing done yet: from the intent's branch as it is now, which may have what was missing */
  const anew = u.step === "prepare";
  log(r, u.key, { kind: "state", state: "running", title: unit.title, attempt: u.attempt });
  log(r, u.key, { kind: "step", step: u.step, attempt: u.attempt });
  if (anew)
    for (const s of sites) {
      s.part.base = await branchTip(s.place.dir, r.branch);
      delete s.part.left;
      delete s.left;
    }
  save();
  for (const s of sites) await openWorktree(s.place.dir, s.cwd, u.branch, s.part.base!, anew);
  /* what a stopped agent left half done stays, for the next one to go on from */
  for (const s of sites)
    if (u.step === "tests" || u.step === "code") await commitAll(s.cwd, subject("wip", unit.title), s.left ?? []);
    else await tidy(s.cwd, s.left ?? []);
  if (u.step !== "merge") await prepare(w);
  const tested = sites.some((s) => commandsOf(r, s.repo).test);
  /* a repo whose commands nobody confirmed has no code: this is the unit that starts it */
  if (u.step === "prepare") {
    if (isShort(i.profile) && unit.key.startsWith(`${SHORT_UNIT}-`)) u.partly = true;
    const starts = sites.filter((s) => !savedCommands(r.home, r.project, s.repo));
    if (starts.length) u.founding = Object.fromEntries(starts.map((s) => [s.name, commandsOf(r, s.repo)]));
    const holds = i.profile === "refactor" && tested && !starts.length;
    if (holds) await lockAll(w);
    step(w, unit.criteria.length && tested && !starts.length && !holds ? "tests" : "code");
  }
  const written = () => sites.some((s) => Object.keys(s.part.locked).length > 0);
  u.untested = !tested || ((!!u.founding || i.profile === "refactor") && unit.criteria.length > 0 && !written());
  const starting = () => sites.filter((s) => !savedCommands(r.home, r.project, s.repo));
  for (;;) {
    go(r);
    save();
    if (u.step === "tests") {
      await writeTests(w);
      step(w, "code");
    } else if (u.step === "code") {
      const first = starting().map((s) => s.name);
      const kind = first.length ? undefined : BUILD.profiles[`${i.profile}-code`];
      const task = [BUILD.code, first.length && tell(BUILD.founding, several(w) ? first.join(", ") : "this one"), kind]
        .filter(Boolean)
        .join("\n\n");
      const said = await writes(w, "code", task);
      const before = headOf(sites.map((s) => s.part));
      const again = sites.some(({ part: x }) => x.head && x.head !== (x.tests ?? x.base));
      await commit(w, subject(again ? "fix" : (i.type ?? "feat"), unit.title));
      /* the same work again would only fail the same way */
      if (u.head === before && !u.back) {
        goBack(w, tell(BUILD.back.failed!, "You changed nothing."), "the agent changed nothing");
        step(w, "code");
        continue;
      }
      if (u.head === before && !again) throw new Blocked("nothing", said.trim().slice(0, TEXT_MAX));
      delete u.back;
      step(w, "checks");
      if (first.length) {
        const sizes = await Promise.all(sites.map((s) => sizeOf(s.cwd, s.part.base!, s.part.head!)));
        u.size = sizes.reduce((a, b) => ({
          files: a.files + b.files,
          added: a.added + b.added,
          removed: a.removed + b.removed,
        }));
        const given = saidCommands(said) ?? {};
        for (const s of starting())
          u.founding = { ...u.founding, [s.name]: proposed(several(w) ? given[s.name] : given, s.cwd) };
        save();
        return "commands";
      }
    } else if (u.step === "checks") {
      if (await check(w)) step(w, reviewPrefsOf(r.home, r.project).code ? "review" : "merge");
      else step(w, "code");
    } else if (u.step === "review") step(w, (await review(w)) ? "merge" : "code");
    else {
      const { mode } = getIntent(r.home, r.project, r.ref).construction!;
      if ((mode === "review" || u.risk || u.untested || u.failing || u.partly) && u.approved !== u.head) return "read";
      await goIn(w);
      Object.assign(u, { state: "done", ended: isoNow() });
      save();
      for (const s of sites) await closeWorktree(s.place.dir, s.cwd);
      rmSync(root, { recursive: true, force: true });
      return "done";
    }
  }
}
/* as the agent that started the repo says, or as the repo itself does; the user confirms them in any case */
function proposed(given: unknown, dir: string): Commands {
  const own = suggestCommands(dir);
  try {
    const c = readCommands(given);
    return {
      prepare: c.prepare || own.prepare,
      test: c.test || own.test,
      checks: c.checks.length ? c.checks : own.checks,
    };
  } catch {
    return own;
  }
}
