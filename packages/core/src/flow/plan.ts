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
import { checkPlan, sameUnits } from "./plan-list.ts";
import { criteriaFrom } from "./prd.ts";
import type { Plan, PlanUnit } from "./types.ts";

const UNITS_MAX = 40;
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

/* what is wrong with the plan, all at once (C20) */
function need(home: string, project: string, folder: string, it: IntentFile, docs: Docs, units: PlanUnit[]) {
  const repos = readSettings(home, project).repos.map((r) => r.name);
  const problems = checkPlan(units, criteriaFrom(home, project, folder, it, docs), repos);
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

export type PlanInput = { units?: unknown; spec?: unknown; base?: unknown; note?: unknown };

/* A new plan, whole. It names the version of the Spec it was made from, and the version of the plan it replaces. */
export function proposePlan(home: string, project: string, ref: unknown, input: PlanInput, by: Actor): IntentView {
  const units = readUnits(input.units);
  const note = input.note === undefined || input.note === null ? "" : oneLine(input.note, "the note", REASON_MAX);
  const r = change(home, project, ref, by, (it, folder, docs) => {
    active(it);
    const now = stageOf(it);
    const revising = now.id === "construction" && it.stages.plan?.state === "done";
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
    need(home, project, folder, it, docs, units);
    it.plan = { version: latest + 1, spec, units, ...(note ? { note } : {}), ...stamp(home, by) };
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

export type PlanDecision = { verdict?: unknown; version?: unknown; comment?: unknown; units?: unknown };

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
  const r = change(home, project, ref, by, (it, folder, docs) => {
    active(it);
    const stage = it.stages.plan;
    const { plan } = it;
    if (!plan || (stage?.waiting_for !== "plan" && !(stage?.state === "done" && verdict === "changes")))
      throw new ProjectError(
        "invalid",
        stage?.state === "done" ? "the work plan is already approved" : "there is no work plan waiting for a decision",
      );
    if (input.version !== plan.version)
      throw new ProjectError("stale", `the work plan is at version ${plan.version}; look at it again`);
    const units = given ?? plan.units;
    if (verdict === "approved") {
      readable(docs);
      need(home, project, folder, it, docs, units);
    }
    const at = stamp(home, by);
    const own: Plan = sameUnits(units, plan.units)
      ? plan
      : { version: plan.version + 1, spec: plan.spec, units, ...at };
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
    if (it.stages.construction) it.stages.construction = { state: "pending", at: at.at };
    return undefined;
  });
  logActivity(home, project, {
    kind: verdict === "approved" ? "intent.approved" : "intent.changes",
    ref: { intent: r.folder, title: r.view.title, via: by.via, doc: "plan" },
    to: String(r.view.plan!.version),
  });
  return r.view;
}
