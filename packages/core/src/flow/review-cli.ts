/* `forge review …`: another agent reads a document before the user does. The same functions as the page and the MCP
   server. Text of any length comes from a file (D92). */
import { EXIT, ok, t } from "@forge/shared";
import { answeringAgents, usableAgents } from "../llm/agent.ts";
import { LlmError } from "../llm/llm.ts";
import { forgeHome } from "../projects/home.ts";
import { readSettings, writeSettings } from "../projects/settings.ts";
import { listFrom, parse, print, refuse, stop } from "./cli.ts";
import { findIntent, getIntent } from "./intents.ts";
import { prepareReview } from "./review-run.ts";
import { readReviewPrefs, reviewPrefsOf, writeReviewPrefs } from "./review-settings.ts";
import { answerFindings, docOf } from "./reviews.ts";
import type { DocKind, ReviewView } from "./types.ts";

const KINDS: Record<string, DocKind> = { spec: "spec", requirements: "prd", prd: "prd" };
const ON: Record<string, boolean | null> = { on: true, off: false, general: null };

function show(r: ReviewView) {
  if (r.failure) print(t("review.failed", { why: r.failure }));
  const { last } = r;
  if (!last) return print(t("review.none"));
  print(t("review.by", { agent: last.agent, version: last.version, n: last.findings.length, seconds: last.seconds }));
  for (const f of last.findings) {
    print(`  ${f.serious ? "▲" : "·"} ${f.id}  ${f.problem}`);
    if (f.evidence) print(`       ${f.evidence}`);
    print(`       ${f.outcome ? `${t(`review.${f.outcome.state}`)}: ${f.outcome.note}` : f.suggestion}`);
  }
}

export async function review(args: string[]) {
  const [sub, ...more] = args;
  const { json, flags, rest } = parse(more, ["project", "file", "spec", "requirements", "code", "agent"]);
  const home = forgeHome();
  try {
    if (sub === "settings" && !rest.length && !flags.file) {
      const input: Record<string, unknown> = {};
      for (const k of ["spec", "requirements", "code"] as const) {
        if (flags[k] === undefined) continue;
        if (!(flags[k] in ON)) stop(json, EXIT.usage, "USAGE", t("err.reviewUsage"));
        input[k] = ON[flags[k]];
      }
      if (flags.agent) input.agent = flags.agent === "general" ? null : flags.agent;
      const change = Object.keys(input).length > 0;
      const { project } = flags;
      if (change && project) writeSettings(home, project, { review: input }, usableAgents());
      else if (change) writeReviewPrefs(home, input, usableAgents());
      const own = project ? readSettings(home, project).review : undefined;
      const now = project ? reviewPrefsOf(home, project) : readReviewPrefs(home);
      if (json) return print(JSON.stringify(ok({ review: now, ...(own ? { own } : {}), agents: answeringAgents() })));
      const word = (on: boolean) => t(on ? "review.on" : "review.off");
      return print(
        t("review.settings", {
          spec: word(now.spec),
          requirements: word(now.requirements),
          code: word(now.code),
          agent: now.agent,
        }),
      );
    }
    const [ref, doc] = rest;
    if (!ref || !["run", "show", "answer"].includes(sub ?? "") || rest.length > 2 || (doc && !KINDS[doc]))
      stop(json, EXIT.usage, "USAGE", t("err.reviewUsage"));
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    const i = getIntent(home, at.project, at.ref);
    if (sub === "answer") {
      answerFindings(home, i, { findings: listFrom(json, flags.file, "findings") });
    }
    const kind = doc ? KINDS[doc]! : i.stage.waitingFor === "prd" || !i.spec ? "prd" : "spec";
    if (sub === "run") {
      const { run, agent } = prepareReview(home, at.project, i.ref, kind);
      if (!json) print(t("review.running", { agent }));
      await run();
    }
    const now = docOf(getIntent(home, at.project, i.ref), kind);
    if (json) return print(JSON.stringify(ok({ review: now?.review ?? null })));
    if (now) show(now.review);
    else print(t("review.none"));
  } catch (e) {
    if (e instanceof LlmError) stop(json, EXIT.env, e.code.toUpperCase().replaceAll("-", "_"), e.message);
    refuse(json, e);
  }
}
