/* Large ideas (D210): the agent proposes a list of deliveries, the dev adjusts and confirms it, and each becomes an
   intent. The original stays as their parent. */

import { readUserName } from "../profile/profile.ts";
import { logActivity } from "../projects/activity.ts";
import { ProjectError } from "../projects/projects.ts";
import { creationOrder, cycleIn } from "./graph.ts";
import {
  type Actor,
  active,
  change,
  childrenOf,
  type DecisionInput,
  decide,
  dependencies,
  getIntent,
  type IntentFile,
  type IntentView,
  isObject,
  needFolder,
  oneLine,
  PROFILES,
  parentOf,
  pick,
  REASON_MAX,
  type SplitItem,
  stamp,
  TITLE_MAX,
  TYPES,
  writeIntent,
  writeNew,
} from "./intents.ts";
import { decidePlan } from "./plan.ts";
import { decideDoc } from "./prd.ts";
import { chooseLevel, toInterview } from "./rounds.ts";
import { isAgent, isShort } from "./types.ts";

const ITEMS_MAX = 20;
const DESCRIPTION_MAX = 4_000;
const OVERVIEW_MAX = 4_000;
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

function longText(v: unknown, what: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new ProjectError("invalid", `${what} is required`);
  if (v.length > max) throw new ProjectError("invalid", `${what} takes up to ${max} characters`);
  return v.trim();
}

function checkItems(v: unknown, least: number): SplitItem[] {
  if (!Array.isArray(v) || v.length < least || v.length > ITEMS_MAX)
    throw new ProjectError("invalid", `a split has from ${least} to ${ITEMS_MAX} deliveries`);
  const items = v.map((x, n): SplitItem => {
    const at = `delivery ${n + 1}`;
    if (!isObject(x)) throw new ProjectError("invalid", `${at} is not an object`);
    if (typeof x.key !== "string" || !KEY_RE.test(x.key))
      throw new ProjectError("invalid", `${at}: the key has lowercase letters, numbers and hyphens, like "sign-in"`);
    const deps = x.depends_on ?? [];
    if (!Array.isArray(deps) || !deps.every((d) => typeof d === "string"))
      throw new ProjectError("invalid", `${at}: depends_on is a list of keys`);
    return {
      key: x.key,
      title: oneLine(x.title, `${at}: the title`, TITLE_MAX),
      description: longText(x.description, `${at}: the description`, DESCRIPTION_MAX),
      profile: pick(x.profile, PROFILES, `${at}: the profile`),
      type: pick(x.type, TYPES, `${at}: the type`),
      reason: oneLine(x.reason, `${at}: the reason`, REASON_MAX),
      depends_on: [...new Set(deps as string[])],
      created: null,
    };
  });
  const keys = new Set(items.map((x) => x.key));
  if (keys.size !== items.length) throw new ProjectError("invalid", "two deliveries have the same key");
  for (const x of items)
    for (const d of x.depends_on)
      if (!keys.has(d)) throw new ProjectError("invalid", `"${x.key}" depends on "${d}", which is not in the list`);
  const cycle = cycleIn(items);
  if (cycle) throw new ProjectError("invalid", `the dependencies go around in a circle: ${cycle.join(" → ")}`);
  return items;
}

const inSplit = (it: IntentFile) => {
  active(it);
  const s = it.stages.split;
  if (!s)
    throw new ProjectError("invalid", "the user has not chosen to split this intent; that is decided in the triage");
  if (s.state === "done")
    throw new ProjectError("invalid", "this intent is already split; create_intent with parent adds another");
  if (it.split?.confirmed)
    throw new ProjectError("invalid", "the list is confirmed; confirm it again to finish creating");
  return s;
};

export type SplitInput = { overview?: unknown; items?: unknown };

/* a new proposal replaces the one still open, with the next version */
export function proposeSplit(home: string, project: string, ref: unknown, input: SplitInput, by: Actor): IntentView {
  const overview = longText(input.overview, "the overview", OVERVIEW_MAX);
  const items = checkItems(input.items, 2);
  const r = change(home, project, ref, by, (it) => {
    if (inSplit(it).waiting_for === "answers")
      throw new ProjectError("invalid", "there are questions waiting for the user; call next_step");
    it.split = { version: (it.split?.version ?? 0) + 1, overview, items, ...stamp(home, by) };
    it.stages.split = { state: "waiting", at: it.split.at, waiting_for: "split" };
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.split_proposed",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: String(items.length),
  });
  return r.view;
}

export type AnyDecision = DecisionInput & {
  version?: unknown;
  items?: unknown;
  comment?: unknown;
  hash?: unknown;
  level?: unknown;
  units?: unknown;
  repos?: unknown;
};

/* every decision of the dev goes through here */
export function decideOn(home: string, project: string, ref: unknown, input: AnyDecision, by: Actor): IntentView {
  const what = pick(input.what, ["triage", "split", "prd", "level", "spec", "plan"] as const, "what");
  if (what === "triage") {
    const { profile } = getIntent(home, project, ref);
    const now = decide(home, project, ref, input, by);
    return isShort(profile) && !isShort(now.profile) ? toInterview(home, project, ref, by) : now;
  }
  if (what === "prd" || what === "spec") return decideDoc(home, project, ref, what, input, by);
  if (what === "level") return chooseLevel(home, project, ref, input.level, by);
  if (what === "plan") return decidePlan(home, project, ref, input, by);
  const verdict = pick(input.verdict ?? "approved", ["approved", "one"] as const, "the verdict on the split");
  return verdict === "one" ? keepAsOne(home, project, ref, by) : confirmSplit(home, project, ref, input, by);
}

/* Creates the children. The list comes whole, with the version it was made from: what the dev saw, never "whatever is
   proposed now". Cut in the middle, confirming again goes on with the confirmed list and creates only what is missing. */
function confirmSplit(home: string, project: string, ref: unknown, input: AnyDecision, by: Actor): IntentView {
  needFolder(home, project);
  let n = 0;
  const r = change(home, project, ref, by, (it, folder) => {
    active(it);
    const { split } = it;
    if (it.stages.split?.state === "done") throw new ProjectError("invalid", "this intent is already split");
    if (!split || it.stages.split?.waiting_for !== "split")
      throw new ProjectError("invalid", "there is no proposed list to confirm");
    if (!split.confirmed) {
      if (input.version !== split.version)
        throw new ProjectError("stale", `the list changed: it is at version ${split.version}; look at it again`);
      const proposed = new Set(split.items.map((x) => x.key));
      const { via } = split;
      split.items = checkItems(input.items, 1).map((x) =>
        proposed.has(x.key) && isAgent(via) ? { ...x, made_by: via } : x,
      );
      split.confirmed = stamp(home, by).at;
      writeIntent(home, project, folder, it);
    }
    const made = new Map(childrenOf(home, project, folder).map((c) => [c.ref, c]));
    const byKey = new Map([...made.values()].flatMap((c) => (c.key ? [[c.key, c.ref] as const] : [])));
    for (const x of creationOrder(split.items)) {
      if (!x.created || !made.has(x.created))
        x.created =
          byKey.get(x.key) ??
          writeNew(
            home,
            project,
            childOf(folder, split.items, x, split, stamp(home, by), readUserName(home) ?? ""),
            by,
          );
      writeIntent(home, project, folder, it);
      n++;
    }
    const at = stamp(home, by);
    it.stages.split = { state: "done", at: at.at };
    it.decisions.push({
      what: "split",
      verdict: "approved",
      version: split.version,
      who: readUserName(home) ?? "",
      ...at,
    });
    return undefined;
  });
  logActivity(home, project, {
    kind: "intent.split",
    ref: { intent: r.folder, title: r.view.title, via: by.via },
    to: String(n),
  });
  return r.view;
}

/* pre-triaged: the triage is pending with its suggestion already there, and nothing starts by itself (S47) */
function childOf(
  parent: string,
  items: SplitItem[],
  x: SplitItem,
  proposed: { at: string; via: string; machine: string },
  at: ReturnType<typeof stamp>,
  who: string,
): IntentFile {
  const refs = x.depends_on.map((k) => items.find((i) => i.key === k)!.created!);
  const { profile, type, title, reason } = x;
  return {
    schema: 1,
    title,
    status: "active",
    profile: null,
    type: null,
    origin: { kind: "idea", text: x.description },
    parent,
    key: x.key,
    order: items.indexOf(x) + 1,
    ...(refs.length ? { depends_on: refs } : {}),
    stages: {
      triage: { state: "pending", at: at.at },
      interview: { state: "pending", at: null },
      prd: { state: "pending", at: null },
    },
    proposal: { profile, type, title, reason, at: proposed.at, via: proposed.via, machine: proposed.machine },
    decisions: [],
    created: { ...at, who },
    ...(x.made_by ? { made_by: x.made_by } : {}),
    last: at,
  };
}

/* back to one intent, while nothing was created: the triage waits again with its suggestion */
function keepAsOne(home: string, project: string, ref: unknown, by: Actor): IntentView {
  const r = change(home, project, ref, by, (it) => {
    inSplit(it);
    const at = stamp(home, by);
    it.stages = {
      triage: it.proposal ? { state: "waiting", at: at.at, waiting_for: "profile" } : { state: "pending", at: at.at },
      interview: { state: "pending", at: null },
      prd: { state: "pending", at: null },
    };
    delete it.split;
    it.decisions.push({ what: "split", verdict: "one", who: readUserName(home) ?? "", ...at });
    return undefined;
  });
  logActivity(home, project, { kind: "intent.kept_one", ref: { intent: r.folder, title: r.view.title, via: by.via } });
  return r.view;
}

export type RelationsInput = { depends_on?: unknown; order?: unknown; parent?: unknown; release?: unknown };

/* what the intent depends on, its place among the others, its parent, and going on without waiting (C51-C53) */
export function setRelations(
  home: string,
  project: string,
  ref: unknown,
  input: RelationsInput,
  by: Actor,
): IntentView {
  const { order, release } = input;
  if (order !== undefined && order !== null && !(Number.isInteger(order) && (order as number) > 0))
    throw new ProjectError("invalid", "the order is a whole number from 1");
  if (release !== undefined && typeof release !== "boolean")
    throw new ProjectError("invalid", "release is true or false");
  if ([input.depends_on, order, input.parent, release].every((v) => v === undefined))
    throw new ProjectError("invalid", "say what to change: depends_on, order, parent or release");
  let related = false;
  let released = false;
  const r = change(home, project, ref, by, (it, folder) => {
    active(it);
    if (input.parent !== undefined) {
      const parent = input.parent === null ? undefined : parentOf(home, project, input.parent);
      if (parent && it.stages.split)
        throw new ProjectError("invalid", "a split intent cannot go under another: there is only one level");
      if (parent !== it.parent) {
        it.parent = parent;
        delete it.key;
        if (!parent) delete it.parent;
        related = true;
      }
    }
    /* a new parent can close a circle too */
    if (input.depends_on !== undefined || input.parent) {
      const had = it.depends_on ?? [];
      const next = dependencies(home, project, folder, input.depends_on ?? had, it.parent);
      if (next.join() !== had.join()) {
        related = true;
        if (next.some((d) => !had.includes(d))) delete it.released; // released for the ones it had
        if (next.length) it.depends_on = next;
        else delete it.depends_on;
      }
    }
    if (order !== undefined && (order ?? undefined) !== it.order) {
      if (order === null) delete it.order;
      else it.order = order as number;
      related = true;
    }
    if (release !== undefined && release !== !!it.released) {
      if (release) it.released = { ...stamp(home, by), who: readUserName(home) ?? "" };
      else delete it.released;
      released = true;
    }
    return related || released ? undefined : false;
  });
  const about = { intent: r.folder, title: r.view.title, via: by.via };
  if (related)
    logActivity(home, project, {
      kind: "intent.related",
      ref: about,
      to: r.view.dependsOn.map((d) => d.id).join(", ") || undefined,
    });
  if (released) logActivity(home, project, { kind: release ? "intent.released" : "intent.held", ref: about });
  return r.view;
}
