/* The work plan as a list the dev can change (R9): which criteria are left out, and merging and splitting work units. No
   node imports: the page edits it with these too. */
import { cycleIn, mergeItems } from "./graph.ts";
import type { Criterion, PlanRepo, PlanUnit } from "./intents.ts";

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
export const sameRepos = (a: readonly PlanRepo[] = [], b: readonly PlanRepo[] = []) =>
  JSON.stringify(a.map((r) => [r.name, r.folder, r.host ?? ""])) ===
  JSON.stringify(b.map((r) => [r.name, r.folder, r.host ?? ""]));

/* the units go along with a repo that changes its name */
export const renameRepo = (units: readonly PlanUnit[], from: string, to: string): PlanUnit[] =>
  units.map((u) => ({ ...u, repos: [...new Set(u.repos.map((r) => (r === from ? to : r)))] }));

/* a folder inside the project's, as it is written: "." is that one. Null when it is not one. */
export function cleanFolder(v: string): string | null {
  const parts = v
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+$/, "")
    .split("/")
    .filter((p, n) => !(p === "." && n === 0));
  if (/^[/~]|^[A-Za-z]:/.test(v.trim())) return null;
  if (
    parts.some(
      (p) =>
        !p.trim() ||
        p === "." ||
        p === ".." ||
        p.toLowerCase() === ".git" ||
        /[:*?"<>|]/.test(p) ||
        [...p].some((c) => c < " "),
    )
  )
    return v.trim() === "." || v.trim() === "./" ? "." : null;
  return parts.join("/") || ".";
}
/* anywhere on this machine, as only the user says it: "/data/shop", "~/code/shop", "D:\\code" */
export const isPlace = (v: string) => /^(\/|~\/|[A-Za-z]:[\\/])/.test(v);
const cleanPlace = (v: string) => {
  const s = v.trim().replace(/[\\/]+$/, "");
  const parts = s.split(/[\\/]/).slice(1);
  const bad = !parts.length || parts.some((p) => !p.trim() || p === "." || p === ".." || p.toLowerCase() === ".git");
  return bad || [...s].some((c) => c < " ") ? null : s;
};
/* where a repo goes, as it is kept: from the project's folder when it is in there, so that it holds on any machine */
export function folderOf(v: string, root: string | null): string | null {
  if (!isPlace(v.trim())) return cleanFolder(v);
  const full = cleanPlace(v);
  const base = root?.replace(/[\\/]+$/, "");
  if (!full || !base) return full;
  if (full === base) return ".";
  return /^[\\/]/.test(full.slice(base.length)) && full.startsWith(base)
    ? cleanFolder(full.slice(base.length + 1))
    : full;
}
export const fullPath = (folder: string, root: string | null): string => {
  if (isPlace(folder)) return folder;
  if (!root) return "";
  const base = root.replace(/[\\/]+$/, "");
  return folder === "." ? base : `${base}/${folder}`;
};

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
/* one from the project's folder and one from elsewhere are told apart when the paths are known (build-repos.ts) */
const within = (a: string, b: string) =>
  a !== b &&
  isPlace(a) === isPlace(b) &&
  (b === "." || a.replaceAll("\\", "/").startsWith(`${b.replaceAll("\\", "/")}/`));

/* what is wrong with the repos to create; `known`: the project's */
export function checkRepos(repos: readonly PlanRepo[], known: readonly string[], units: readonly PlanUnit[]): string[] {
  const out: string[] = [];
  repos.forEach((r, n) => {
    if (!REPO_NAME.test(r.name) || r.name.endsWith(".git"))
      out.push(`"${r.name}" cannot be the name of a repo: use letters, numbers, dots and hyphens`);
    if (repos.findIndex((x) => x.name.toLowerCase() === r.name.toLowerCase()) !== n || known.includes(r.name))
      out.push(`there are two repos named "${r.name}"`);
    if ((isPlace(r.folder) ? cleanPlace(r.folder) : cleanFolder(r.folder)) !== r.folder)
      out.push(
        `the folder of "${r.name}" is a full path, or one inside the project's folder, like "web", or "." for that one`,
      );
    for (const x of repos)
      if (x !== r && (within(r.folder, x.folder) || (r.folder === x.folder && repos.indexOf(x) < n)))
        out.push(`the folder of "${r.name}" is inside the one of "${x.name}"; one repo cannot be inside another`);
    if (!units.some((u) => u.repos.includes(r.name))) out.push(`no work unit touches the repo "${r.name}"`);
  });
  return out;
}

/* every problem at once, for whoever wrote the plan; `repos`: the names there are, in the project and in the plan */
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

/* A project that has no repo gets one, in its own folder, when the plan names none: where the code goes is always said. */
export function placed(project: string, known: string[], repos: PlanRepo[], units: PlanUnit[]) {
  if (known.length || repos.length > 1) return { repos, units };
  const only = repos[0] ?? { name: project, folder: "." };
  if (!repos.length && units.some((u) => u.repos.length)) return { repos, units };
  return { repos: [only], units: units.map((u) => (u.repos.length ? u : { ...u, repos: [only.name] })) };
}
