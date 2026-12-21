import { computeHarbor } from "./compute.ts";
import { forgeHome, readMachineName, readProjects } from "./home.ts";
import { readLimits } from "../profile/profile.ts";
import type { HarborData } from "./types.ts";

/* Reads $FORGE_HOME and computes Harbor now. Throws HomeError when the home is unreadable. */
export function loadHarbor(home = forgeHome(), now = new Date()): HarborData {
  return computeHarbor({ projects: readProjects(home), machine: readMachineName(home), now, limits: readLimits(home) });
}

export { computeHarbor, forgeHome };
export * from "./types.ts";
