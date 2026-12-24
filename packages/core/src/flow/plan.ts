/* The work plan (R7-R10, D220): the agent proposes the work units of an approved Spec, the dev adjusts the list and
   approves it, or asks for changes. It lives in intent.yaml and names the version of the Spec it was made from. */
import { readUserName } from "../profile/profile.ts";
import { logActivity } from "../projects/activity.ts";
import { ProjectError } from "../projects/projects.ts";
import { readSettings } from "../projects/settings.ts";
import {
  type Actor,
  active,
  change,
  type Docs,
  type IntentFile,
  type IntentView,
  isObject,
  latestOf,
  oneLine,
  pick,
  REASON_MAX,
  stageOf,
  stamp,
  TITLE_MAX,
  unreadable,
} from "./intents.ts";
import { checkPlan, checkRepos, folderOf, isPlace, sameRepos, sameUnits } from "./plan-list.ts";
import { criteriaFrom } from "./prd.ts";
import { isAgent, type Plan, type PlanRepo, type PlanUnit } from "./types.ts";

const UNITS_MAX = 40;
const REPOS_MAX = 10;
const DESCRIPTION_MAX = 4_000;
const COMMENT_MAX = 4_000;
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/* The shape of the list. `draft`: the dev's own copy, sent with a request for changes, can be half written. */
function readUnits(v: unknown, draft = false): PlanUnit[] {
  if (!Array.isArray(v) || !v.length || v.length > UNITS_MAX)
    throw new ProjectError("invalid", `a work plan has from 1 to ${UNITS_MAX} work units`);
  return v.map((x, n): PlanUnit => {
    const at = `work unit ${n + 1}`;
    if (!isObject(x)) throw new ProjectError("invalid", `${at} is not an object`);
    if (typeof x.key !== "string" || !KEY_RE.test(x.key))
      throw new ProjectError("invalid", `${at}: the key has lowercase letters, numbers and hyphens, like "sign-in"`);
    const list = (name: "criteria" | "repos" | "depends_on"): string[] => {
      const all = x[name] ?? [];
      if (!Array.isArray(all) || !all.every((d) => typeof d === "string"))
        throw new ProjectError("invalid", `${at}: ${name} is a list of texts`);
      return [...new Set((all as string[]).map((d) => d.trim()))];
    };
    const text = typeof x.description === "string" ? x.description.trim() : "";
    if (!text && !draft)
      throw new ProjectError("invalid", `${at}: say what can be demonstrated when it is done (description)`);
    if (text.length > DESCRIPTION_MAX)
      throw new ProjectError("invalid", `${at}: the description takes up to ${DESCRIPTION_MAX} characters`);
    return {
      key: x.key,
      title: draft && !String(x.title ?? "").trim() ? "" : oneLine(x.title, `${at}: the title`, TITLE_MAX),
      description: text,
      criteria: list("criteria").map((c) => c.toUpperCase()),
      repos: list("repos"),
      depends_on: list("depends_on"),
    };
  });
}

/* The repos to create. What is published under the user's name is only theirs to ask for: never an agent's. */
export function readRepos(v: unknown, by: Actor): PlanRepo[] {
  if (!Array.isArray(v) || v.length > REPOS_MAX)
    throw new ProjectError("invalid", `the repos to create are a list of up to ${REPOS_MAX}`);
  return v.map((x, n): PlanRepo => {
    if (!isObject(x)) throw new ProjectError("invalid", `repo ${n + 1} is not an object`);
    const name = oneLine(x.name, `repo ${n + 1}: the name`, 60);
    const given = x.folder === undefined || x.folder === "" ? name : x.folder;
    if (typeof given !== "string" || given.length > 200)
      throw new ProjectError("invalid", `repo ${n + 1}: the folder is a path`);
    const host = x.host === undefined || x.host === null || x.host === "" ? null : pick(x.host, HOSTS, "the host");
    if (host && isAgent(by.via))
      throw new ProjectError(
        "invalid",
        "only the user can ask for a repo on GitHub or GitLab, on the page of the intent or in a terminal; leave host out",
      );
    return { name, folder: folderOf(given, null) ?? given.trim(), ...(host ? { host } : {}) };
  });
}
const HOSTS = ["github", "gitlab"] as const;
/* Where the user put a repo, here and on a host, stays when an agent sends the list again. Out of the project's folder, an
   agent puts none. */
function asTheUserSaid(repos: PlanRepo[], before: PlanRepo[] | undefined, by: Actor): PlanRepo[] {
  if (!isAgent(by.via)) return repos;
  return repos.map((r) => {
    const had = before?.find((x) => x.name === r.name);
    const folder = had && isPlace(had.folder) ? had.folder : r.folder;
    if (isPlace(folder) && folder !== had?.folder)
      throw new ProjectError(
        "invalid",
        `the folder of "${r.name}" is a path inside the project's folder; only the user can choose another place, on the page of the intent or in a terminal`,
      );
    return { ...r, folder, ...(had?.host ? { host: had.host } : {}) };
  });
}

/* A project that has no repo gets one, in its own folder, when the plan names none: where the code goes is always said. */
export function placed(project: string, known: string[], repos: PlanRepo[], units: PlanUnit[]) {
  if (known.length || repos.length > 1) return { repos, units };
  const only = repos[0] ?? { name: project, folder: "." };
  if (!repos.length && units.some((u) => u.repos.length)) return { repos, units };
  return { repos: [only], units: units.map((u) => (u.repos.length ? u : { ...u, repos: [only.name] })) };
}
const namesIn = (home: string, project: string) => readSettings(home, project).repos.map((r) => r.name);

/* what is wrong with the plan, all at once (C20) */
function need(
  home: string,
  project: string,
  folder: string,
  it: IntentFile,
  docs: Docs,
  units: PlanUnit[],
  repos: PlanRepo[],
) {
  const known = namesIn(home, project);
  const problems = [
    ...checkRepos(repos, known, units),
    ...checkPlan(units, criteriaFrom(home, project, folder, it, docs), [...known, ...repos.map((r) => r.name)]),
  ];
  if (problems.length)
    throw new ProjectError(
      "invalid",
      `the work plan has ${problems.length === 1 ? "a problem" : `${problems.length} problems`}:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
}

function readable(docs: Docs) {
  if (unreadable("plan", docs))
    throw new ProjectError(
      "not-found",
      "the texts this plan is made from are not on this machine; call next_step to see where they are",
    );
}

export type PlanInput = { units?: unknown; repos?: unknown; spec?: unknown; base?: unknown; note?: unknown };

/* A new plan, whole. It names the version of the Spec it was made from, and the version of the plan it replaces. */
export function proposePlan(home: string, project: string, ref: unknown, input: PlanInput, by: Actor): IntentView {
  const given = readUnits(input.units);
  const asked = input.repos === undefined || input.repos === null ? [] : readRepos(input.repos, by);
  const note = input.note === undefined || input.note === null ? "" : oneLine(input.note, "the note", REASON_MAX);
  const r = change(home, project, ref, by, (it, folder, docs) => {
    active(it);
    const now = stageOf(it);
    const revising =
      now.state !== "done" && (now.id === "construction" || now.id === "closing") && it.stages.plan?.state === "done";
    if (!revising && (now.id !== "plan" || !["running", "changes", "waiting"].includes(now.state)))
      throw new ProjectError("invalid", "this intent is not at its work plan; call next_step");
    readable(docs);
    const spec = latestOf(it, "spec", docs.spec);
    if (input.spec !== spec)
      throw new ProjectError(
        "stale",
        `the approved Spec is at version ${spec}; say which version this plan was made from (spec), after reading it`,
      );
    const latest = it.plan?.version ?? 0;
    if (input.base !== latest)
      throw new ProjectError("stale", `the work plan is at version ${latest}; read it again (base is ${latest})`);
    /* one that another intent created meanwhile is the project's by now */
    const known = namesIn(home, project);
    const kept = asked.filter((r) => !known.includes(r.name));
    const { repos: own, units } = placed(project, known, asTheUserSaid(kept, it.plan?.repos, by), given);
    need(home, project, folder, it, docs, units, own);
    it.plan = {
      version: latest + 1,
      spec,
      units,
      ...(own.length ? { repos: own } : {}),
      ...(note ? { note } : {}),
      ...stamp(home, by),
    };
    it.stages.plan = { state: "waiting", at: it.plan.at, waiting_for: "plan" };
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.submitted",
    ref: { intent: r.folder, title: r.view.title, via: by.via, doc: "plan" },
    to: String(r.view.plan!.version),
  });
  return r.view;
}

export type PlanDecision = {
  verdict?: unknown;
  version?: unknown;
  comment?: unknown;
  units?: unknown;
  repos?: unknown;
};

/* The dev approves the list they see, or says what to change. What they changed in it comes along and is a version of
   theirs, so the agent starts from it. */
export function decidePlan(home: string, project: string, ref: unknown, input: PlanDecision, by: Actor): IntentView {
  const verdict = pick(input.verdict ?? "approved", ["approved", "changes"] as const, "the verdict on the work plan");
  const comment = typeof input.comment === "string" ? input.comment.trim() : "";
  if (verdict === "changes" && !comment)
    throw new ProjectError("invalid", "say what to change: the comment is required");
  if (comment.length > COMMENT_MAX)
    throw new ProjectError("invalid", `the comment takes up to ${COMMENT_MAX} characters`);
  const given =
    input.units === undefined || input.units === null ? null : readUnits(input.units, verdict === "changes");
  const asked = input.repos === undefined || input.repos === null ? null : readRepos(input.repos, by);
  const r = change(home, project, ref, by, (it, folder, docs) => {
    active(it);
    const stage = it.stages.plan;
    const { plan } = it;
    if (!plan || (stage?.waiting_for !== "plan" && !(stage?.state === "done" && verdict === "changes")))
      throw new ProjectError(
        "invalid",
        stage?.state === "done" ? "the work plan is already approved" : "there is no work plan waiting for a decision",
      );
    if (it.stages.closing?.state === "done")
      throw new ProjectError("invalid", "this intent is done; what is new is another intent");
    if (input.version !== plan.version)
      throw new ProjectError("stale", `the work plan is at version ${plan.version}; look at it again`);
    const known = namesIn(home, project);
    const kept = (asked ?? plan.repos ?? []).filter((r) => !known.includes(r.name));
    const mine = asTheUserSaid(kept, plan.repos, by);
    const { repos, units } = placed(project, known, mine, given ?? plan.units);
    if (verdict === "approved") {
      readable(docs);
      need(home, project, folder, it, docs, units, repos);
    }
    const at = stamp(home, by);
    const own: Plan =
      sameUnits(units, plan.units) && sameRepos(repos, plan.repos)
        ? plan
        : { version: plan.version + 1, spec: plan.spec, units, ...(repos.length ? { repos } : {}), ...at };
    it.plan = own;
    it.decisions.push({
      what: "plan",
      verdict,
      version: own.version,
      ...(comment ? { comment } : {}),
      who: readUserName(home) ?? "",
      ...at,
    });
    it.stages.plan = { state: verdict === "approved" ? "done" : "changes", at: at.at };
    /* what stopped it was in the plan it had */
    for (const id of ["construction", "closing"] as const)
      if (it.stages[id]) it.stages[id] = { state: "pending", at: at.at };
    if (it.construction) {
      delete it.construction.fixes;
      delete it.construction.repos;
    }
    return undefined;
  });
  logActivity(home, project, {
    kind: verdict === "approved" ? "intent.approved" : "intent.changes",
    ref: { intent: r.folder, title: r.view.title, via: by.via, doc: "plan" },
    to: String(r.view.plan!.version),
  });
  return r.view;
}
