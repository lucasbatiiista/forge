/* How long a project's summary holds before it is written again: [summary] ttl_minutes in config.toml, for every
   project (synced), or summary.ttl_minutes in a project's config.yaml, which wins. 0: only when asked for. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeTomlSection } from "../profile/profile.ts";
import { ProjectError } from "./projects.ts";

export const TTL_DEFAULT = 120;
export const TTL_RANGE = [5, 43_200] as const; // 5 minutes to 30 days

const valid = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && (v === 0 || (v >= TTL_RANGE[0] && v <= TTL_RANGE[1]));

export function checkTtl(v: unknown): number {
  if (valid(v)) return v;
  throw new ProjectError(
    "invalid",
    `the summary's validity is ${TTL_RANGE[0]} to ${TTL_RANGE[1]} minutes, or 0 to write it only when asked`,
  );
}
/* a value changed by hand into something else counts as not set */
export const ttlIn = (config: { ttl_minutes?: unknown }): number | null =>
  valid(config.ttl_minutes) ? config.ttl_minutes : null;

export function readSummaryTtl(home: string): number {
  const file = join(home, "config.toml");
  if (!existsSync(file)) return TTL_DEFAULT;
  try {
    const { summary } = Bun.TOML.parse(readFileSync(file, "utf8")) as { summary?: { ttl_minutes?: unknown } };
    return ttlIn(summary ?? {}) ?? TTL_DEFAULT;
  } catch {
    return TTL_DEFAULT;
  }
}

export function writeSummaryTtl(home: string, minutes: unknown): number {
  const n = checkTtl(minutes);
  writeTomlSection(join(home, "config.toml"), "summary", `ttl_minutes = ${n}`);
  return n;
}
