/* Whether another agent reviews a document before the user reads it, and which one: [intents.review] in config.toml,
   for every project (synced), or intents.review in a project's config.yaml, which wins field by field. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeTomlSection } from "../profile/profile.ts";
import { ProjectError } from "../projects/projects.ts";
import { type DocKind, REVIEW_DEFAULT, type ReviewOwn, type ReviewPrefs, SAME_AGENT } from "./types.ts";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/* a value changed by hand into something else counts as not set */
export function reviewIn(config: unknown): ReviewOwn {
  const c = isObject(config) ? config : {};
  const yes = (v: unknown) => (typeof v === "boolean" ? v : null);
  return {
    spec: yes(c.spec),
    requirements: yes(c.requirements),
    code: yes(c.code),
    agent: typeof c.agent === "string" && c.agent ? c.agent : null,
  };
}

/* only what was given changes; null: back to what it follows */
export function reviewWith(now: ReviewOwn, input: unknown, agents: string[]): ReviewOwn {
  if (!isObject(input))
    throw new ProjectError("invalid", "the review settings are { spec, requirements, code, agent }");
  const next = { ...now };
  for (const k of ["spec", "requirements", "code"] as const) {
    const v = input[k];
    if (v === undefined) continue;
    if (v !== null && typeof v !== "boolean") throw new ProjectError("invalid", `the review of the ${k} is on or off`);
    next[k] = v;
  }
  const { agent } = input;
  if (agent !== undefined && agent !== now.agent) {
    if (agent !== null && agent !== SAME_AGENT && !(typeof agent === "string" && agents.includes(agent)))
      throw new ProjectError("invalid", `the reviewing agent is "${SAME_AGENT}" or one of: ${agents.join(", ")}`);
    next.agent = agent as string | null;
  }
  return next;
}

export const setOnly = (r: ReviewOwn) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null));

function general(home: string): ReviewOwn {
  const file = join(home, "config.toml");
  if (!existsSync(file)) return reviewIn(null);
  try {
    const { intents } = Bun.TOML.parse(readFileSync(file, "utf8")) as { intents?: { review?: unknown } };
    return reviewIn(intents?.review);
  } catch {
    return reviewIn(null);
  }
}
const over = (own: ReviewOwn, base: ReviewPrefs): ReviewPrefs => ({
  spec: own.spec ?? base.spec,
  requirements: own.requirements ?? base.requirements,
  code: own.code ?? base.code,
  agent: own.agent ?? base.agent,
});

export const readReviewPrefs = (home: string): ReviewPrefs => over(general(home), REVIEW_DEFAULT);

export function writeReviewPrefs(home: string, input: unknown, agents: string[]): ReviewPrefs {
  const next = setOnly(reviewWith(general(home), input, agents));
  writeTomlSection(
    join(home, "config.toml"),
    "intents.review",
    Object.entries(next)
      .map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
      .join("\n"),
  );
  return readReviewPrefs(home);
}

/* what holds for a project */
export function reviewPrefsOf(home: string, project: string): ReviewPrefs {
  let own = reviewIn(null);
  try {
    const file = join(home, "projects", project, "config.yaml");
    const config = existsSync(file) ? Bun.YAML.parse(readFileSync(file, "utf8")) : null;
    own = reviewIn(isObject(config) && isObject(config.intents) ? config.intents.review : null);
  } catch {
    /* a file that cannot be read sets nothing */
  }
  return over(own, readReviewPrefs(home));
}
export const reviewOn = (prefs: ReviewPrefs, kind: DocKind) => (kind === "prd" ? prefs.requirements : prefs.spec);
