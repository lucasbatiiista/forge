/* Another agent reads a document before the user does: a conversation of its own, that never saw how the document was
   written, with the project's files to read and nothing to change. One at a time for each intent. What it finds is kept
   (reviews.ts); who wrote the document deals with it (next.ts), and the user decides as always. */
import { type AgentJob, agentAnswer, answeringAgents } from "../llm/agent.ts";
import { LlmError, parseObject } from "../llm/llm.ts";
import { logActivity } from "../projects/activity.ts";
import { readMachineName } from "../projects/home.ts";
import { isoNow, ProjectError } from "../projects/projects.ts";
import { expand, readSettings } from "../projects/settings.ts";
import { fill, REVIEW } from "../prompts/prompts.ts";
import { folderOf, lastAgent, openable } from "./agents.ts";
import { getIntent } from "./intents.ts";
import { chosenFor, TERMINAL } from "./live.ts";
import { reviewMaterial } from "./next.ts";
import { readDoc } from "./prd.ts";
import { reviewPrefsOf } from "./review-settings.ts";
import { addReview, clearMark, docOf, type Mark, markOf, setMark } from "./reviews.ts";
import type { Driver, NewItem } from "./turn.ts";
import { type DocKind, type Finding, isShort, type Review, SAME_AGENT } from "./types.ts";

const LIMIT_MS = 10 * 60_000;
const FINDINGS_MAX = 8;
const TEXT_MAX = 1_500;
const READS = ["list_notes", "read_note", "search_notes"];
/* the files too, for the agents that do not read them by themselves (as in live.ts) */
const FILES: Record<string, string[]> = {
  antigravity: ["list_files", "search_files"],
  codex: ["list_files", "search_files", "read_file"],
};

/* the one of the settings; else the one of the intent, the one asking and the last used in the project; else any */
export function reviewerFor(home: string, project: string, ref: string, via?: string): string | null {
  const here = answeringAgents()
    .filter((a) => a.installed)
    .map((a) => a.id);
  const wanted = reviewPrefsOf(home, project).agent;
  const list = [
    wanted === SAME_AGENT ? null : wanted,
    chosenFor(home, project, ref)?.replace(TERMINAL, ""),
    via,
    lastAgent(home, project),
    here[0],
  ];
  return list.find((a) => a && here.includes(a)) ?? null;
}

const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, TEXT_MAX) : "");
export function findingsIn(answer: string): Finding[] {
  const { findings } = parseObject(answer);
  if (!Array.isArray(findings)) throw new LlmError("bad-answer", "the review came without its list of findings");
  return findings
    .flatMap((f): Omit<Finding, "id">[] => {
      const v = (f ?? {}) as Record<string, unknown>;
      const problem = text(v.problem);
      if (!problem) return [];
      const section = Number.isInteger(v.section) ? (v.section as number) : 0;
      return [
        { section, serious: v.serious === true, problem, evidence: text(v.evidence), suggestion: text(v.suggestion) },
      ];
    })
    .slice(0, FINDINGS_MAX)
    .map((f, n) => ({ id: `F${n + 1}`, ...f }));
}

export type ReviewWatch = {
  started?: (d: Driver) => void;
  act?: (x: NewItem) => void;
  stopped?: () => boolean; // by the user
};

/* Checks everything and marks it as going on; `run` does it. Two steps, so that who asked hears at once why it cannot. */
export function prepareReview(home: string, project: string, wanted: unknown, kind: DocKind, via?: string) {
  const i = getIntent(home, project, wanted);
  openable(i);
  const { ref } = i;
  const doc = docOf(i, kind);
  if (!doc || i.stage.waitingFor !== kind)
    throw new ProjectError(
      "invalid",
      "a document is reviewed while it waits for the user's approval; this one does not",
    );
  if (isShort(i.profile))
    throw new ProjectError(
      "invalid",
      "a diagnosis or a mini-spec is short: the user reads it, with no other agent before",
    );
  const going = markOf(home, project, ref);
  if (going?.state === "running" || going?.state === "answering")
    throw new ProjectError("exists", "a review of this intent is already going on");
  const cwd = folderOf(home, project);
  const read = readDoc(home, project, ref, kind);
  const agent = reviewerFor(home, project, ref, via);
  if (!agent) throw new ProjectError("invalid", "no agent that can review is installed on this machine");
  const requirements = doc.versions.at(-1)!.requirements;
  const mark: Mark = { doc: kind, version: read.version, state: "running", agent, at: isoNow(), pid: process.pid };
  setMark(home, project, ref, mark);

  const run = async (watch: ReviewWatch = {}): Promise<Review> => {
    const from = performance.now(); // not the wall clock, which can jump
    try {
      const others = readSettings(home, project).repos.flatMap((r) => (r.found && r.path ? [expand(r.path)] : []));
      const job: AgentJob = {
        project,
        cwd,
        folders: others.filter((p) => p !== cwd),
        started: (d) => {
          setMark(home, project, ref, { ...mark, child: d.pid });
          watch.started?.(d);
        },
        act: (x) => watch.act?.(x),
      };
      const tools = [...READS, ...(FILES[agent] ?? [])];
      const answer = await agentAnswer(
        home,
        agent,
        {
          system: kind === "prd" ? REVIEW.requirements : REVIEW.spec,
          user: fill(REVIEW.material, {
            project,
            name: kind === "prd" ? "requirements" : "Spec",
            version: read.version,
            text: read.text.trim(),
            material: reviewMaterial(home, i, kind),
          }),
          server: { args: ["--page", tools.join(",")], tools },
        },
        LIMIT_MS,
        job,
      );
      if (watch.stopped?.()) throw new Error("the review was stopped");
      const review: Review = {
        doc: kind,
        version: read.version,
        ...(requirements ? { requirements } : {}),
        agent,
        at: isoNow(),
        seconds: Math.round((performance.now() - from) / 1000),
        machine: readMachineName(home),
        findings: findingsIn(answer.text),
      };
      addReview(home, project, ref, review);
      clearMark(home, project, ref);
      logActivity(home, project, {
        kind: "intent.reviewed",
        ref: {
          intent: ref,
          title: getIntent(home, project, ref).title,
          via: agent,
          ...(kind === "spec" ? { doc: "spec" } : {}),
        },
        to: String(review.findings.length),
      });
      return review;
    } catch (e) {
      const stopped = watch.stopped?.();
      const failure = e instanceof LlmError ? e.code : "failed";
      setMark(home, project, ref, {
        ...mark,
        state: stopped ? "stopped" : "failed",
        ...(stopped ? {} : { failure: failure === "unreachable" ? (e as Error).message.slice(0, 300) : failure }),
      });
      throw e;
    }
  };
  return { ref, agent, run };
}

/* For a terminal, whose client may give up on a long call: starts the review, or finds the one going on, and waits a
   little. What comes back says whether to call again. */
export async function reviewSome(
  home: string,
  project: string,
  wanted: unknown,
  kind: DocKind,
  via: string,
  waitMs: number,
) {
  const { ref } = getIntent(home, project, wanted);
  const going = () => {
    const m = markOf(home, project, ref);
    return m?.doc === kind && m.state === "running";
  };
  if (!going()) {
    const { run } = prepareReview(home, project, ref, kind, via);
    void run().catch(() => {}); // kept in its mark
  }
  const until = performance.now() + waitMs;
  while (going() && performance.now() < until) await Bun.sleep(200);
  return docOf(getIntent(home, project, ref), kind)!.review;
}
