/* Writing a project's summary, by hand or because it is past its validity (D221). The work belongs to the server, not to
   the page: one run per project, which whoever opens the page sees going on, and which saves its own result.
   Nothing here is kept on disk: a Forge that restarts in the middle writes it again the next time it is looked at. */
import { readFileSync } from "node:fs";
import { agentHere } from "../flow/agents.ts";
import { modelName } from "../llm/ask.ts";
import { LlmError, readLlm } from "../llm/llm.ts";
import { ProjectError, pulseFile, saveSummary } from "./projects.ts";
import { parsePulse } from "./pulse.ts";
import { readSettings } from "./settings.ts";
import { draftSummary } from "./summary.ts";
import { readSummaryTtl } from "./summary-ttl.ts";
import type { ProjectView, SummaryState } from "./types.ts";

const RETRY_MS = 30 * 60_000; // after a failure, how long until it tries by itself again
const AHEAD_MS = 5 * 60_000; // a date further ahead than this comes from a wrong clock

export type Written = {
  headline: string;
  summary: string;
  model: string;
  used: string[];
  before: { headline: string; summary: string };
};
const runs = new Map<string, Promise<Written>>();
const failures = new Map<string, { code: string; message: string; at: number }>();
let version = 0;
/* goes up when a run starts or ends, for the page's live updates */
export const summaryVersion = () => version;
const keyOf = (home: string, id: string) => `${home}\n${id}`;

/* another model was chosen: what failed with the last one says nothing of it */
export function forgetFailures(home: string) {
  for (const k of failures.keys()) if (k.startsWith(`${home}\n`)) failures.delete(k);
  version++;
}

type Seen = { status: string; headline: string; summary: string; summaryAt: string | null };
export function summaryState(home: string, id: string, p: Seen, now = Date.now()): SummaryState {
  const key = keyOf(home, id);
  const ttl = readSettings(home, id).summaryTtl ?? readSummaryTtl(home);
  const at = Date.parse(p.summaryAt ?? "");
  const written = !!(p.headline || p.summary);
  const expires = ttl && !Number.isNaN(at) ? at + ttl * 60_000 : null;
  const expired = written && ttl > 0 && (expires === null || now >= expires || at - now > AHEAD_MS);
  const failed = failures.get(key);
  const llm = readLlm(home);
  const agentMissing = llm?.provider === "agent" && !agentHere(llm.agent);
  return {
    generating: runs.has(key),
    expired,
    /* to be written now, by itself: the page that shows it asks for it */
    due:
      expired &&
      p.status !== "archived" &&
      (!failed || Math.abs(now - failed.at) >= RETRY_MS) &&
      llm !== null &&
      !agentMissing,
    agentMissing,
    expiresAt: expires === null ? null : new Date(expires).toISOString(),
    failure: failed ? { code: failed.code, message: failed.message } : null,
  };
}

const UNKNOWN: SummaryState = {
  generating: false,
  expired: false,
  due: false,
  agentMissing: false,
  expiresAt: null,
  failure: null,
};
/* for a list of projects: one that cannot be read has nothing to write again, and does not take the others down */
export function stateInList(home: string, p: ProjectView): SummaryState {
  if (p.signals.some((s) => s.kind === "invalid-pulse")) return UNKNOWN;
  try {
    return summaryState(home, p.id, p);
  } catch {
    return UNKNOWN;
  }
}

export function readSeen(home: string, id: string): Seen {
  let text: string;
  try {
    text = readFileSync(pulseFile(home, id), "utf8");
  } catch (e) {
    if (e instanceof ProjectError) throw e;
    throw new ProjectError("not-found", `no project "${id}"`);
  }
  const r = parsePulse(text);
  if (!r.ok) throw new ProjectError("invalid", r.reason);
  const { status, headline, summary, summaryAt } = r.pulse;
  return { status, headline, summary, summaryAt };
}

/* by hand: always, and what it wrote comes back. One already going on is the answer to both. */
export async function writeSummary(home: string, id: string, lang: string, auto = false): Promise<Written> {
  const key = keyOf(home, id);
  const going = runs.get(key);
  if (going) return going;
  readSeen(home, id); // a project that can be read, before anything is spent
  const cfg = readLlm(home);
  if (!cfg) throw new LlmError("not-configured", "no model is set on this machine"); // nothing tried: no failure to show
  const run = (async () => {
    try {
      const d = await draftSummary(home, id, lang, cfg);
      /* onto the project as it is by now: what else changed meanwhile stays */
      const seen = readSeen(home, id);
      const headline = d.headline || seen.headline;
      const summary = d.summary || seen.summary;
      saveSummary(home, id, { headline, summary }, auto);
      failures.delete(key);
      const before = { headline: seen.headline, summary: seen.summary };
      return { headline, summary, model: modelName(cfg), used: d.used, before };
    } catch (e) {
      const code = e instanceof LlmError || e instanceof ProjectError ? e.code : "failed";
      failures.set(key, { code, message: (e as Error).message, at: Date.now() });
      throw e;
    } finally {
      runs.delete(key);
      version++;
    }
  })();
  runs.set(key, run);
  version++;
  return run;
}

/* by itself, when it is due; it does not wait. Nothing but a page showing the project asks for this. */
export function refreshSummary(home: string, id: string, lang: string): SummaryState {
  if (summaryState(home, id, readSeen(home, id)).due) writeSummary(home, id, lang, true).catch(() => {}); // kept in `failure`
  return summaryState(home, id, readSeen(home, id));
}
