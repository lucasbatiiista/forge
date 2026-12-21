import { computeHome } from "./compute.ts";
import { forgeHome, readMachineName, readProjects } from "./home.ts";
import type { HomeData } from "./types.ts";
import type { RawProject } from "./home.ts";
import { ALL_AREAS, projectArea, readAreas, readCurrentArea } from "./areas.ts";

/* Reads $FORGE_HOME and computes the Home now. Throws HomeError when the home is unreadable. */
export function loadHome(home = forgeHome(), now = new Date()): HomeData {
  const areas = readAreas(home);
  const current = readCurrentArea(home, areas);
  const raw = readProjects(home).filter((r) => current === ALL_AREAS || projectArea(home, r.id, areas) === current);
  return computeByArea(home, raw, now, false, areas, current);
}

/* Each area has its own focus (WIP limit, cooling, deadline horizon): compute every area's projects with its own
   limits, then join them. In one area, `limits` is that area's; across areas the WIP limit is the sum of the areas
   that have it on (for the "n/limit" shown), and over-limit means any area is over its own. */
export function computeByArea(
  home: string,
  raw: RawProject[],
  now: Date,
  includeArchived: boolean,
  areas = readAreas(home),
  current = readCurrentArea(home, areas),
): HomeData {
  const machine = readMachineName(home);
  const groups = areas
    .map((a) => ({ a, raw: raw.filter((r) => projectArea(home, r.id, areas) === a.id) }))
    .filter((g) => g.raw.length || g.a.id === current);
  const parts = groups.map((g) => computeHome({ projects: g.raw, machine, now, limits: g.a.focus, includeArchived }));
  const one = areas.find((a) => a.id === current);
  if (!parts.length)
    return computeHome({ projects: [], machine, now, limits: one?.focus ?? areas[0]!.focus, includeArchived });
  const rank = new Map(raw.map((r, i) => [r.id, i]));
  const on = areas.filter((a) => a.focus.wipEnabled);
  const limits = one
    ? one.focus
    : {
        ...areas[0]!.focus,
        wipEnabled: on.length > 0,
        wipLimit: on.reduce((n, a) => n + a.focus.wipLimit, 0) || areas[0]!.focus.wipLimit,
        deadlineHorizonDays: Math.max(...areas.map((a) => a.focus.deadlineHorizonDays)),
      };
  const sum = (k: "active" | "dueSoon" | "cooling" | "invalid") => parts.reduce((n, p) => n + p.summary[k], 0);
  return {
    ...parts[0]!,
    limits,
    summary: {
      active: sum("active"),
      dueSoon: sum("dueSoon"),
      cooling: sum("cooling"),
      invalid: sum("invalid"),
      overWip: parts.some((p) => p.summary.overWip),
    },
    projects: parts.flatMap((p) => p.projects).sort((x, y) => (rank.get(x.id) ?? 0) - (rank.get(y.id) ?? 0)),
    unavailable: parts.flatMap((p) => p.unavailable),
  };
}
export { computeHome, forgeHome };
export * from "./types.ts";
