/* The work plan as a list the dev can change (R9): which criteria are left out, and merging and splitting work units. No
   node imports: the page edits it with these too. */
import { cycleIn, mergeItems } from "./graph.ts";
import type { Criterion, PlanUnit } from "./types.ts";

export const uncovered = (units: readonly PlanUnit[], criteria: readonly Criterion[]): Criterion[] => {
  const covered = new Set(units.flatMap((u) => u.criteria));
  return criteria.filter((c) => !covered.has(c.id));
};

const joined = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];
const byNumber = (ids: string[]) => ids.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

/* `from` goes into `into`, with all it demonstrates, covers and touches; null when a third one stands between them */
export function mergeUnits(units: readonly PlanUnit[], from: string, into: string): PlanUnit[] | null {
  const gone = units.find((u) => u.key === from);
  const merged = mergeItems(units, from, into);
  if (!gone || !merged) return null;
  return merged.map((u) =>
    u.key === into
      ? { ...u, criteria: byNumber(joined(u.criteria, gone.criteria)), repos: joined(u.repos, gone.repos) }
      : u,
  );
}

export function freeKey(units: readonly PlanUnit[], base = "unit"): string {
  const taken = new Set(units.map((u) => u.key));
  const stem = base.slice(0, 34).replace(/-+$/, "");
  let n = 2;
  while (taken.has(`${stem}-${n}`)) n++;
  return `${stem}-${n}`;
}

/* A second unit right after this one, still to be written, that starts where this one does. What depended on this one
   depends on both, so that the order holds. */
export function splitUnit(units: readonly PlanUnit[], key: string): { units: PlanUnit[]; made: string } | null {
  const at = units.findIndex((u) => u.key === key);
  if (at < 0) return null;
  const one = units[at]!;
  const made = freeKey(units, key);
  const next = units.map((u) => (u.depends_on.includes(key) ? { ...u, depends_on: [...u.depends_on, made] } : u));
  next.splice(at + 1, 0, {
    key: made,
    title: "",
    description: "",
    criteria: [],
    repos: [...one.repos],
    depends_on: [...one.depends_on],
  });
  return { units: next, made };
}

export const sameUnits = (a: readonly PlanUnit[], b: readonly PlanUnit[]) => JSON.stringify(a) === JSON.stringify(b);

/* every problem at once, for whoever wrote the plan; `repos`: the names in the project */
export function checkPlan(
  units: readonly PlanUnit[],
  criteria: readonly Criterion[],
  repos: readonly string[],
): string[] {
  const out: string[] = [];
  const keys = new Set(units.map((u) => u.key));
  const known = new Set(criteria.map((c) => c.id));
  if (keys.size !== units.length) out.push("two work units have the same key");
  for (const u of units) {
    for (const c of u.criteria)
      if (!known.has(c)) out.push(`"${u.key}" covers ${c}, which is not a criterion of the requirements`);
    for (const r of u.repos)
      if (!repos.includes(r))
        out.push(
          `"${u.key}" touches the repo "${r}", which is not in the project${repos.length ? ` (${repos.join(", ")})` : ", which has none: leave repos empty"}`,
        );
    if (!u.repos.length && repos.length)
      out.push(`"${u.key}" says no repo: name what it touches (${repos.join(", ")})`);
    for (const d of u.depends_on) if (!keys.has(d)) out.push(`"${u.key}" depends on "${d}", which is not in the list`);
  }
  const left = uncovered(units, criteria);
  if (left.length)
    out.push(`no work unit covers ${left.map((c) => (c.text ? `${c.id} (${c.text})` : c.id)).join("; ")}`);
  const cycle = cycleIn(units);
  if (cycle) out.push(`the dependencies go around in a circle: ${cycle.join(" → ")}`);
  return out;
}
