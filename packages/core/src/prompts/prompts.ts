/* Every text that tells an AI what to do is a markdown file of this folder; this is the only place that imports them (Bun
   embeds them in the binary). A file is one text, or several short ones, each under a "## name". "{{name}}" is filled in
   by `fill`. The code picks and joins texts, and never writes one. */

import notAvailable from "./agents/not-available.md" with { type: "text" };
import oneAnswer from "./agents/one-answer.md" with { type: "text" };
import page from "./agents/page.md" with { type: "text" };
import pageAntigravity from "./agents/page-antigravity.md" with { type: "text" };
import pageCodex from "./agents/page-codex.md" with { type: "text" };
import resume from "./agents/resume.md" with { type: "text" };
import start from "./agents/start.md" with { type: "text" };
import terminal from "./agents/terminal.md" with { type: "text" };
import buildBack from "./build/back.md" with { type: "text" };
import buildCode from "./build/code.md" with { type: "text" };
import buildFix from "./build/fix.md" with { type: "text" };
import buildFounding from "./build/founding.md" with { type: "text" };
import buildMaterial from "./build/material.md" with { type: "text" };
import buildProfiles from "./build/profiles.md" with { type: "text" };
import buildRepos from "./build/repos.md" with { type: "text" };
import buildReviewAnswer from "./build/review-answer.md" with { type: "text" };
import buildReviewCode from "./build/review-code.md" with { type: "text" };
import buildReviewMaterial from "./build/review-material.md" with { type: "text" };
import buildReviewSpec from "./build/review-spec.md" with { type: "text" };
import buildReviewTests from "./build/review-tests.md" with { type: "text" };
import buildSystem from "./build/system.md" with { type: "text" };
import buildTests from "./build/tests.md" with { type: "text" };
import wholeAnswer from "./build/whole-answer.md" with { type: "text" };
import wholeCode from "./build/whole-code.md" with { type: "text" };
import wholeMaterial from "./build/whole-material.md" with { type: "text" };
import wholeSpec from "./build/whole-spec.md" with { type: "text" };
import answers from "./intents/answers.md" with { type: "text" };
import diagnosis from "./intents/diagnosis.md" with { type: "text" };
import interview from "./intents/interview.md" with { type: "text" };
import interviewChild from "./intents/interview-child.md" with { type: "text" };
import issue from "./intents/issue.md" with { type: "text" };
import miniSpec from "./intents/mini-spec.md" with { type: "text" };
import otherAgent from "./intents/other-agent.md" with { type: "text" };
import participation from "./intents/participation.md" with { type: "text" };
import participationLevels from "./intents/participation-levels.md" with { type: "text" };
import profiles from "./intents/profiles.md" with { type: "text" };
import requirements from "./intents/requirements.md" with { type: "text" };
import requirementsApproval from "./intents/requirements-approval.md" with { type: "text" };
import requirementsRevision from "./intents/requirements-revision.md" with { type: "text" };
import reviewDue from "./intents/review-due.md" with { type: "text" };
import reviewDuePage from "./intents/review-due-page.md" with { type: "text" };
import reviewFindings from "./intents/review-findings.md" with { type: "text" };
import reviewOpen from "./intents/review-open.md" with { type: "text" };
import short from "./intents/short.md" with { type: "text" };
import spec from "./intents/spec.md" with { type: "text" };
import specApproval from "./intents/spec-approval.md" with { type: "text" };
import specRevision from "./intents/spec-revision.md" with { type: "text" };
import split from "./intents/split.md" with { type: "text" };
import splitApproval from "./intents/split-approval.md" with { type: "text" };
import splitDone from "./intents/split-done.md" with { type: "text" };
import stops from "./intents/stops.md" with { type: "text" };
import triage from "./intents/triage.md" with { type: "text" };
import triageApproval from "./intents/triage-approval.md" with { type: "text" };
import triageChild from "./intents/triage-child.md" with { type: "text" };
import triageChoices from "./intents/triage-choices.md" with { type: "text" };
import triageLarge from "./intents/triage-large.md" with { type: "text" };
import workPlan from "./intents/work-plan.md" with { type: "text" };
import workPlanApproval from "./intents/work-plan-approval.md" with { type: "text" };
import workPlanRevision from "./intents/work-plan-revision.md" with { type: "text" };
import jsonOnly from "./json-only.md" with { type: "text" };
import mcpServer from "./mcp-server.md" with { type: "text" };
import reviewAnswer from "./review/answer.md" with { type: "text" };
import reviewMaterial from "./review/material.md" with { type: "text" };
import reviewRequirements from "./review/requirements.md" with { type: "text" };
import reviewSpec from "./review/spec.md" with { type: "text" };
import summary from "./summary.md" with { type: "text" };

/* the texts of a file with several */
function parts(text: string): Record<string, string> {
  const [, ...found] = text.split(/^## (.+)$/m);
  return Object.fromEntries(found.flatMap((name, i) => (i % 2 ? [] : [[name.trim(), found[i + 1]!.trim()]])));
}

/* what is filled in is never read again, so a "{{" that a person wrote stays as it is */
export function fill(text: string | undefined, values: Record<string, string | number>): string {
  if (text === undefined) throw new Error("there is no such prompt");
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`the prompt needs "${name}"`);
    return String(value);
  });
}

/* what the user's agent does at each stage of an intent (src/flow/next.ts) */
export const INTENT = {
  answers: answers.trim(),
  interviewChild: interviewChild.trim(),
  interview: interview.trim(),
  /* one document in place of requirements, Spec and plan: what is common to both is in `short` */
  diagnosis: diagnosis.trim(),
  miniSpec: miniSpec.trim(),
  short: parts(short),
  issue: issue.trim(),
  otherAgent: otherAgent.trim(),
  participationLevels: parts(participationLevels),
  participation: participation.trim(),
  profiles: parts(profiles),
  requirementsApproval: requirementsApproval.trim(),
  requirementsRevision: requirementsRevision.trim(),
  requirements: requirements.trim(),
  reviewDue: reviewDue.trim(),
  reviewDuePage: reviewDuePage.trim(),
  reviewFindings: reviewFindings.trim(),
  reviewOpen: reviewOpen.trim(),
  specApproval: specApproval.trim(),
  specRevision: specRevision.trim(),
  spec: spec.trim(),
  splitApproval: splitApproval.trim(),
  splitDone: splitDone.trim(),
  split: split.trim(),
  stops: parts(stops),
  triageApproval: triageApproval.trim(),
  triageChild: triageChild.trim(),
  triageChoices: parts(triageChoices),
  triageLarge: triageLarge.trim(),
  triage: triage.trim(),
  workPlanApproval: workPlanApproval.trim(),
  workPlanRevision: workPlanRevision.trim(),
  workPlan: workPlan.trim(),
};

/* how an agent is started, and what it can do where it runs (src/flow) */
export const AGENT = {
  notAvailable: notAvailable.trim(),
  oneAnswer: oneAnswer.trim(),
  pageAntigravity: pageAntigravity.trim(),
  pageCodex: pageCodex.trim(),
  page: page.trim(),
  resume: parts(resume),
  start: parts(start),
  terminal: terminal.trim(),
};

/* the agents that build a work unit, each in a conversation of its own (src/flow/build.ts) */
export const BUILD = {
  system: buildSystem.trim(),
  tests: buildTests.trim(),
  code: buildCode.trim(),
  material: buildMaterial.trim(),
  founding: buildFounding.trim(), // the unit that starts a repo
  repos: buildRepos.trim(), // the unit is in more than one
  profiles: parts(buildProfiles), // what changes with the type of the intent
  back: parts(buildBack),
  fix: parts(buildFix), // a work unit made of what the closing found
  review: {
    spec: `${buildReviewSpec.trim()}\n\n${buildReviewAnswer.trim()}`,
    code: `${buildReviewCode.trim()}\n\n${buildReviewAnswer.trim()}`,
    tests: `${buildReviewTests.trim()}\n\n${buildReviewAnswer.trim()}`,
  },
  reviewMaterial: buildReviewMaterial.trim(),
  /* the closing: everything that was built, read together */
  whole: {
    spec: `${wholeSpec.trim()}\n\n${buildReviewAnswer.trim()}\n\n${wholeAnswer.trim()}`,
    code: `${wholeCode.trim()}\n\n${buildReviewAnswer.trim()}`,
  },
  wholeMaterial: wholeMaterial.trim(),
};

/* another agent reads a document before the user does (src/flow/review-run.ts) */
export const REVIEW = {
  requirements: `${reviewRequirements.trim()}\n\n${reviewAnswer.trim()}`,
  spec: `${reviewSpec.trim()}\n\n${reviewAnswer.trim()}`,
  material: reviewMaterial.trim(),
};

export const JSON_ONLY = jsonOnly.trim(); // asked again, when a model answered in prose
export const MCP_SERVER = mcpServer.trim(); // what a client reads when it connects
export const SUMMARY = summary.trim();
