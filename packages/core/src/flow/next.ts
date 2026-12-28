/* What an agent does now on an intent (R7): the stage, the instructions, what to read and what to deliver. Enough to
   run the stage with no Forge skill installed. The texts are in src/prompts/intents/: for an agent, so in
   English; it talks to the user in the user's language. */

import { listComments } from "../projects/comments.ts";
import { ProjectError } from "../projects/projects.ts";
import { expand, readSettings } from "../projects/settings.ts";
import { readBoard } from "../projects/tasks.ts";
import { fill, INTENT } from "../prompts/prompts.ts";
import {
  type Actor,
  childrenOf,
  getIntent,
  type IntentView,
  PROFILES,
  readIssue,
  startStage,
  TYPES,
  unmet,
  unreadable,
  waitsBeforeSpec,
} from "./intents.ts";
import { inPage, talkBefore } from "./live.ts";
import { fullPath } from "./plan-list.ts";
import { readCriteria, readDoc } from "./prd.ts";
import { problemText } from "./prd-text.ts";
import { missingText } from "./repo-docs.ts";
import { docOf, openFindings } from "./reviews.ts";
import { openIn, readInterview, readRounds } from "./rounds.ts";
import {
  type DocKind,
  type DocRead,
  type Fact,
  isClosed,
  isShort,
  type Question,
  type Round,
  type StageId,
  unitsOf,
} from "./types.ts";
import { readClosing, readUnit } from "./units.ts";

export type NextStep = {
  intent: IntentView;
  /* work: do the instructions · ask_the_user: only their answer moves it on · stop: nothing to do now */
  action: "work" | "ask_the_user" | "stop";
  instructions: string;
  read?: Record<string, unknown>;
  deliver?: Delivery;
  or?: Delivery; // the other thing the stage can deliver
  also?: Delivery; // what can be recorded on the way, as many times as needed
};
type Delivery = { tool: string; cli: string; fields: Record<string, string> };

const joined = (...texts: (string | false | null | undefined)[]) => texts.filter(Boolean).join("\n");
const waitsFor = (i: IntentView) =>
  unmet(i)
    .map((d) => `${d.id} (${d.title})`)
    .join(", ");

const ANSWER_DELIVERY = (i: IntentView): Delivery => ({
  tool: "answer_questions",
  cli: `forge interview answer ${i.ref} --project ${i.project} --file <file>`,
  fields: {
    answers:
      "list of { id, answer } with what the user said, or { id, recommended: true }, or { id, out_of_scope: true } when they leave it out, or { id, unspecified: true } when they do not know yet",
    all_recommended: "true when the user accepted every recommended answer still open",
    comment:
      "anything else the user said that should be taken into account, in their words; leave out when there is nothing",
  },
});

/* the settled questions, for who goes on from them */
const answersIn = (questions: Question[]) =>
  questions
    .filter((q) => q.state !== "open")
    .map((q) => ({
      question: q.text,
      answer: q.state === "answered" ? q.answer : q.state === "unspecified" ? "not decided yet" : "out of scope",
    }));

/* what the user added beside the answers */
const commentsIn = (rounds: Round[]) => {
  const comments = rounds.flatMap((r) => (r.comments ?? []).map((c) => c.text));
  return comments.length ? { user_comments: comments } : {};
};

/* what a delivery needs from the intent it came from (C49) */
function parentFor(home: string, i: IntentView): Record<string, unknown> | undefined {
  if (!i.parent) return undefined;
  const { ref, title, status } = i.parent;
  if (status === "missing") return { name: ref, note: "the parent intent no longer exists" };
  const p = getIntent(home, i.project, ref);
  const { rounds, facts } = readInterview(home, i.project, ref);
  return {
    name: ref,
    title,
    overview: p.split?.overview,
    answers: answersIn(rounds.flatMap((r) => r.questions)),
    ...commentsIn(rounds),
    ...(facts.length ? { facts: facts.map(({ text, source }) => ({ text, source })) } : {}),
    other_deliveries: childrenOf(home, i.project, ref)
      .filter((c) => c.ref !== i.ref && c.status === "active")
      .map((c) => ({ intent: c.ref, title: c.title, phase: c.phase })),
  };
}
const dependsOn = (i: IntentView) =>
  i.dependsOn.length
    ? {
        depends_on: i.dependsOn.map((d) => ({ intent: d.ref, title: d.title, status: d.done ? "done" : d.status })),
      }
    : {};

const answersStep = (home: string, i: IntentView): NextStep => ({
  intent: i,
  action: "ask_the_user",
  instructions: INTENT.answers,
  read: { questions: openIn(readRounds(home, i.project, i.ref), i.stage.id) },
  deliver: ANSWER_DELIVERY(i),
});

/* what was asked and found for the product, or for the Spec: a technical answer never gets into the requirements */
const OF_SPEC = (stage: StageId | undefined) => stage === "spec";
const product = <T extends { stage?: StageId }>(all: T[]) => all.filter((x) => !OF_SPEC(x.stage));
const technical = <T extends { stage?: StageId }>(all: T[]) => all.filter((x) => OF_SPEC(x.stage));
const factsIn = (facts: Fact[]) => facts.map(({ text, source }) => ({ text, source }));

const ASK_DELIVERY = (i: IntentView): Delivery => ({
  tool: "ask_questions",
  cli: `forge interview ask ${i.ref} --project ${i.project} --file <file>`,
  fields: { questions: "list of { text, recommended, options?, why? }, one line each" },
});

/* the diagnosis or the mini-spec of an intent that became a larger type: a Spec is always made from requirements */
const writtenBefore = (i: IntentView) => (i.spec && !i.spec.versions.at(-1)?.requirements ? i.spec : null);
const escalated = (home: string, i: IntentView) =>
  writtenBefore(i) ? { already_written: readDoc(home, i.project, i.ref, "spec").text } : {};

function interviewStep(home: string, i: IntentView): NextStep {
  const { rounds: all, facts } = readInterview(home, i.project, i.ref);
  const rounds = product(all);
  return {
    intent: i,
    action: "work",
    instructions: joined(
      INTENT.interview,
      i.parent && INTENT.interviewChild,
      writtenBefore(i) && INTENT.short.escalated,
    ),
    read: {
      ...escalated(home, i),
      origin: originOf(home, i),
      ...(i.parent ? { parent: parentFor(home, i) } : {}),
      ...dependsOn(i),
      ...where(home, i.project),
      answers: answersIn(rounds.flatMap((r) => r.questions)),
      ...commentsIn(rounds),
      facts: factsIn(product(facts)),
    },
    deliver: ASK_DELIVERY(i),
    or: { tool: "close_interview", cli: `forge interview close ${i.ref} --project ${i.project}`, fields: {} },
    also: FACT_DELIVERY(i),
  };
}

const FACT_DELIVERY = (i: IntentView): Delivery => ({
  tool: "record_fact",
  cli: `forge interview fact ${i.ref} --project ${i.project} --file <file>`,
  fields: {
    facts:
      'list of { text, source }; the source is a file from the project\'s folder with the line ("src/a.ts:42"), a note ("notes/Plans/x.md"), a link, or "origin"',
  },
});

const OPEN_FINDINGS = (i: IntentView, kind: DocKind) =>
  openFindings(i, kind).map(({ id, section, serious, problem, evidence, suggestion }) => ({
    id,
    section,
    serious,
    problem,
    evidence,
    suggestion,
  }));
const withFindings = (text: string, findings: unknown[]) => joined(text, findings.length ? INTENT.reviewOpen : null);
const FINDINGS_DELIVERY = (i: IntentView): Delivery => ({
  tool: "answer_findings",
  cli: `forge review answer ${i.ref} --project ${i.project} --file <file>`,
  fields: { findings: "list of { id, outcome: fixed | kept, note: what changed, or why it stays }" },
});

/* the document waits for the user, and another agent comes before them: to read it, or because it found something */
function reviewStep(home: string, i: IntentView, kind: DocKind, by: Actor): NextStep | null {
  const { review, version } = docOf(i, kind)!;
  if (review.state === "due" || review.state === "running") {
    if (inPage(home, i, by.via)) return { intent: i, action: "stop", instructions: INTENT.reviewDuePage };
    const document = kind === "prd" ? "requirements" : "spec";
    return {
      intent: i,
      action: "work",
      instructions: fill(INTENT.reviewDue, { version }),
      deliver: {
        tool: "review_document",
        cli: `forge review run ${i.ref} ${document} --project ${i.project}`,
        fields: { document },
      },
    };
  }
  if (!review.open) return null;
  const step = (kind === "prd" ? prdWork : specWork)(home, i);
  return {
    ...step,
    instructions: fill(INTENT.reviewFindings, { version: review.last!.version }),
    also: FINDINGS_DELIVERY(i),
  };
}

/* what a document has to respect, for the agent that reviews it */
export function reviewMaterial(home: string, i: IntentView, kind: DocKind): string {
  const { rounds, facts } = readInterview(home, i.project, i.ref);
  const parts: [string, unknown][] = [];
  if (kind === "spec") {
    parts.push(["The approved requirements", readDoc(home, i.project, i.ref, "prd").text]);
    parts.push([
      "How much the user takes part in the technical choices",
      INTENT.participationLevels[i.participation ?? "all"],
    ]);
    const mine = technical(rounds);
    parts.push(["What the user answered on the technical choices", answersIn(mine.flatMap((r) => r.questions))]);
    parts.push(["What the user added on their own", commentsIn(rounds).user_comments]);
    parts.push(["What the user answered on the product", answersIn(product(rounds).flatMap((r) => r.questions))]);
  } else {
    parts.push(["Where it started", originOf(home, i)]);
    parts.push(["What the user answered", answersIn(product(rounds).flatMap((r) => r.questions))]);
    parts.push(["What the user added on their own", commentsIn(product(rounds)).user_comments]);
  }
  const asked = i.decisions.filter((d) => d.what === kind && d.verdict === "changes").map((d) => d.comment);
  parts.push(["Changes the user asked for in earlier versions", asked]);
  parts.push(["Facts found", factsIn(kind === "spec" ? facts : product(facts))]);
  if (i.parent) parts.push(["The larger intent it is a part of", parentFor(home, i)]);
  return parts
    .filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))
    .map(([title, v]) => `## ${title}\n\n${typeof v === "string" ? v.trim() : JSON.stringify(v, null, 2)}`)
    .join("\n\n");
}

function prdStep(home: string, i: IntentView): NextStep {
  const doc = i.requirements;
  if (i.stage.waitingFor === "prd" && doc)
    return {
      intent: i,
      action: "ask_the_user",
      instructions: fill(INTENT.requirementsApproval, { version: doc.version }),
      read: {
        version: doc.version,
        ...(doc.outside ? { note: "the file was changed by hand after the last version" } : {}),
      },
      deliver: {
        tool: "record_decision",
        cli: `forge approve ${i.ref} prd --project ${i.project} --version ${doc.version}  ·  forge changes ${i.ref} prd --project ${i.project} --version ${doc.version} --file <comment>`,
        fields: {
          what: "prd",
          verdict: "approved, or changes",
          version: "the version in read.version",
          comment: "what to change, in the user's words; required for changes",
        },
      },
    };
  return prdWork(home, i);
}

function prdWork(home: string, i: IntentView): NextStep {
  const doc = i.requirements;
  const { rounds: all, facts } = readInterview(home, i.project, i.ref);
  const rounds = product(all);
  const current = doc && readDoc(home, i.project, i.ref, "prd");
  const findings = OPEN_FINDINGS(i, "prd");
  return {
    intent: i,
    action: "work",
    instructions: withFindings(
      joined(INTENT.requirements, current && INTENT.requirementsRevision, writtenBefore(i) && INTENT.short.escalated),
      findings,
    ),
    read: {
      ...escalated(home, i),
      ...(doc?.request ? { asked_for: { version: doc.request.version, comment: doc.request.comment } } : {}),
      ...(current ? { current: { version: current.version, text: current.text } } : {}),
      ...(findings.length ? { findings } : {}),
      answers: answersIn(rounds.flatMap((r) => r.questions)),
      ...commentsIn(rounds),
      facts: factsIn(product(facts)),
      origin: originOf(home, i),
      ...(i.parent ? { parent: parentFor(home, i) } : {}),
      ...dependsOn(i),
      ...where(home, i.project),
    },
    deliver: {
      tool: "submit_prd",
      cli: `forge prd submit ${i.ref} --project ${i.project} --base ${doc?.version ?? 0} --file <file>`,
      fields: {
        text: "the whole document, in markdown",
        base: String(doc?.version ?? 0),
        ...(doc ? { note: "what changed from the last version, in one or two sentences for the user" } : {}),
      },
    },
    or: ASK_DELIVERY(i),
    ...(findings.length ? { also: FINDINGS_DELIVERY(i) } : {}),
  };
}

/* the lines gone and new since the version it was made from; nothing when that is the same, or not on this machine */
function changesSince(home: string, i: IntentView, kind: "prd" | "spec", from: number | undefined, now: DocRead) {
  if (!from || from === now.version) return null;
  const { changes } = readDoc(home, i.project, i.ref, kind, { compare: from });
  return (
    changes
      ?.filter((c) => c.kind !== "same" && c.text.trim())
      .map((c) => `${c.kind === "gone" ? "-" : "+"} ${c.text}`) ?? null
  );
}

function levelStep(i: IntentView): NextStep {
  return {
    intent: i,
    action: "ask_the_user",
    instructions: INTENT.participation,
    deliver: {
      tool: "record_decision",
      cli: `forge approve ${i.ref} level --project ${i.project} --level <all|impact|auto>`,
      fields: { what: "level", level: "all | impact | auto" },
    },
  };
}

const SPEC_DECISION = (i: IntentView, version: number): Delivery => ({
  tool: "record_decision",
  cli: `forge approve ${i.ref} spec --project ${i.project} --version ${version}  ·  forge changes ${i.ref} spec --project ${i.project} --version ${version} --file <comment>`,
  fields: {
    what: "spec",
    verdict: "approved, or changes",
    version: "the version in read.version",
    comment: "what to change, in the user's words; required for changes",
  },
});

function specStep(home: string, i: IntentView): NextStep {
  const doc = i.spec;
  if (i.stage.waitingFor === "spec" && doc) {
    const { problems } = doc.outside ? readDoc(home, i.project, i.ref, "spec") : { problems: [] };
    return {
      intent: i,
      action: "ask_the_user",
      instructions: fill(INTENT.specApproval, { version: doc.version }),
      read: {
        version: doc.version,
        ...(doc.outside ? { note: "the file was changed by hand after the last version" } : {}),
        ...(problems.length ? { cannot_be_approved_until_fixed: problems.map(problemText) } : {}),
      },
      deliver: SPEC_DECISION(i, doc.version),
    };
  }
  return specWork(home, i);
}

function specWork(home: string, i: IntentView): NextStep {
  const doc = i.spec;
  const findings = OPEN_FINDINGS(i, "spec");
  const { rounds, facts } = readInterview(home, i.project, i.ref);
  const mine = technical(rounds);
  const requirements = readDoc(home, i.project, i.ref, "prd");
  const current = doc && !writtenBefore(i) ? readDoc(home, i.project, i.ref, "spec") : null;
  const from = doc?.versions.at(-1)?.requirements;
  const changes = current && changesSince(home, i, "prd", from, requirements);
  const level = i.participation ?? "all";
  return {
    intent: i,
    action: "work",
    instructions: withFindings(joined(INTENT.spec, current && INTENT.specRevision), findings),
    read: {
      participation: INTENT.participationLevels[level],
      ...(doc?.request ? { asked_for: { version: doc.request.version, comment: doc.request.comment } } : {}),
      requirements: { version: requirements.version, text: requirements.text },
      ...(changes ? { requirements_changes: { from_version: from, lines: changes } } : {}),
      ...(current ? { current: { version: current.version, text: current.text } } : {}),
      ...(findings.length ? { findings } : {}),
      answers: answersIn(mine.flatMap((r) => r.questions)),
      ...commentsIn(mine),
      product_answers: answersIn(product(rounds).flatMap((r) => r.questions)),
      facts: factsIn(facts),
      origin: originOf(home, i),
      ...(i.parent ? { parent: parentFor(home, i) } : {}),
      ...dependsOn(i),
      ...where(home, i.project),
    },
    deliver: {
      tool: "submit_spec",
      cli: `forge spec submit ${i.ref} --project ${i.project} --base ${doc?.version ?? 0} --requirements ${requirements.version} --file <file>`,
      fields: {
        text: "the whole document, in markdown",
        base: String(doc?.version ?? 0),
        requirements: String(requirements.version),
        ...(doc ? { note: "what changed from the last version, in one or two sentences for the user" } : {}),
      },
    },
    ...(level === "auto" ? {} : { or: ASK_DELIVERY(i) }),
    also: findings.length ? FINDINGS_DELIVERY(i) : FACT_DELIVERY(i),
  };
}

/* The diagnosis of a Bugfix, or the mini-spec of an Express or a Refactor (D233) */
function shortStep(home: string, i: IntentView): NextStep {
  const doc = i.spec;
  const bug = i.profile === "bugfix";
  const say = INTENT.short;
  if (i.stage.waitingFor === "spec" && doc) {
    const { problems } = doc.outside ? readDoc(home, i.project, i.ref, "spec") : { problems: [] };
    return {
      intent: i,
      action: "ask_the_user",
      instructions: fill(say[bug ? "approval-diagnosis" : "approval-mini"], { version: doc.version }),
      read: {
        version: doc.version,
        ...(doc.outside ? { note: "the file was changed by hand after the last version" } : {}),
        ...(problems.length ? { cannot_be_approved_until_fixed: problems.map(problemText) } : {}),
      },
      deliver: SPEC_DECISION(i, doc.version),
    };
  }
  const { rounds, facts } = readInterview(home, i.project, i.ref);
  const current = doc && readDoc(home, i.project, i.ref, "spec");
  const { repos } = readSettings(home, i.project);
  const several = repos.length > 1;
  return {
    intent: i,
    action: "work",
    instructions: [
      bug ? INTENT.diagnosis : INTENT.miniSpec,
      i.profile === "refactor" && say.refactor,
      several && say.repos,
      !repos.length && say["no-repos"],
      current && say.revision,
      say.larger,
      say.end,
    ]
      .filter(Boolean)
      .join("\n"),
    read: {
      ...(doc?.request ? { asked_for: { version: doc.request.version, comment: doc.request.comment } } : {}),
      ...(current ? { current: { version: current.version, text: current.text } } : {}),
      answers: answersIn(rounds.flatMap((r) => r.questions)),
      ...commentsIn(rounds),
      facts: factsIn(facts),
      origin: originOf(home, i),
      ...(i.parent ? { parent: parentFor(home, i) } : {}),
      ...dependsOn(i),
      ...where(home, i.project),
    },
    deliver: {
      tool: "submit_spec",
      cli: `forge spec submit ${i.ref} --project ${i.project} --base ${doc?.version ?? 0}${several ? " --repos <names>" : ""} --file <file>`,
      fields: {
        text: "the whole document, in markdown",
        base: String(doc?.version ?? 0),
        ...(several ? { repos: "list of the names of the repos it touches" } : {}),
        ...(doc ? { note: "what changed from the last version, in one or two sentences for the user" } : {}),
      },
    },
    or: ASK_DELIVERY(i),
    also: FACT_DELIVERY(i),
  };
}

function planStep(home: string, i: IntentView): NextStep {
  const { plan } = i;
  const units =
    "list of { key, title, description, criteria: [C1…], repos: [names], depends_on: [keys of other units] }";
  const criteria = readCriteria(home, i.project, i.ref);
  const repos = "list of { name, folder } of the repos to create; leave out when every one is in read.repos";
  const propose = (note: boolean): Delivery => ({
    tool: "propose_plan",
    cli: `forge plan submit ${i.ref} --project ${i.project} --base ${plan?.version ?? 0} --spec ${i.spec!.version} --file <file>`,
    fields: {
      units,
      repos,
      base: String(plan?.version ?? 0),
      spec: String(i.spec!.version),
      ...(note ? { note: "what changed from the last version, in one or two sentences for the user" } : {}),
    },
  });
  if (i.stage.waitingFor === "plan" && plan)
    return {
      intent: i,
      action: "ask_the_user",
      instructions: fill(INTENT.workPlanApproval, { version: plan.version }),
      read: { version: plan.version, units: plan.units, repos_to_create: reposWithPath(home, i), criteria },
      deliver: {
        tool: "record_decision",
        cli: `forge approve ${i.ref} plan --project ${i.project} --version ${plan.version}`,
        fields: { what: "plan", verdict: "approved", version: "the version in read.version" },
      },
      or: propose(true),
    };
  const spec = readDoc(home, i.project, i.ref, "spec");
  const changes = plan && changesSince(home, i, "spec", plan.spec, spec);
  return {
    intent: i,
    action: "work",
    instructions: joined(INTENT.workPlan, plan && INTENT.workPlanRevision),
    read: {
      ...(i.planRequest ? { asked_for: { version: i.planRequest.version, comment: i.planRequest.comment } } : {}),
      spec: { version: spec.version, text: spec.text },
      ...(changes ? { spec_changes: { from_version: plan.spec, lines: changes } } : {}),
      criteria,
      ...(plan ? { current: { version: plan.version, units: plan.units, repos: plan.repos ?? [] } } : {}),
      ...dependsOn(i),
      ...where(home, i.project),
    },
    deliver: propose(!!plan),
  };
}

function splitStep(home: string, i: IntentView): NextStep {
  const { stage } = i;
  const show = `forge intent split ${i.ref} --project ${i.project} --file <file>`;
  if (stage.waitingFor === "split")
    return {
      intent: i,
      action: "ask_the_user",
      instructions: INTENT.splitApproval,
      read: { version: i.split?.version, overview: i.split?.overview, items: i.split?.items },
      deliver: {
        tool: "record_decision",
        cli: `forge approve ${i.ref} split --project ${i.project} --version ${i.split?.version ?? "<n>"}`,
        fields: {
          what: "split",
          verdict: 'approved; or "one" when the user prefers to keep a single intent after all',
          version: "the version in read.version",
          items: "the full list the user confirmed, as in read.items",
        },
      },
      or: {
        tool: "propose_split",
        cli: show,
        fields: { overview: "as before, or changed", items: "the changed list" },
      },
    };
  if (stage.state === "done") {
    const children = childrenOf(home, i.project, i.ref).filter((c) => c.status === "active");
    return {
      intent: i,
      action: "stop",
      instructions: INTENT.splitDone,
      read: {
        overview: i.split?.overview,
        deliveries: children.map((c) => ({
          intent: c.ref,
          title: c.title,
          phase: c.phase,
          stage: c.stage.id,
          state: c.stage.state,
          waits_for: unmet(c).map((d) => d.ref),
        })),
      },
    };
  }
  return {
    intent: i,
    action: "work",
    instructions: INTENT.split,
    read: {
      origin: originOf(home, i),
      ...where(home, i.project),
      why_large: i.proposal?.reason,
      rounds: readRounds(home, i.project, i.ref),
      ...(i.split ? { last_proposal: { overview: i.split.overview, items: i.split.items } } : {}),
      profiles: INTENT.profiles,
    },
    deliver: ASK_DELIVERY(i),
    or: {
      tool: "propose_split",
      cli: show,
      fields: {
        overview: "a few paragraphs in markdown",
        items: `list of { key, title, description, profile: ${PROFILES.join(" | ")}, type: ${TYPES.join(" | ")}, reason, depends_on: keys of other items }`,
      },
    },
  };
}

/* where it started, in full: the task as it is now, or the idea as it was written */
function originOf(home: string, i: IntentView): Record<string, unknown> {
  const o = i.origin;
  if (o.kind === "idea") return { ...o };
  if (o.kind !== "task")
    return {
      ...o,
      note: INTENT.issue,
      issue: readIssue(home, i.project, i.ref) ?? "the imported copy (issue.md) is gone; only the title is known",
    };
  const task = readBoard(home, i.project).tasks.find((x) => x.id === o.task);
  if (!task) return { ...o, note: "this task no longer exists; only its title is known" };
  return {
    kind: "task",
    task: task.id,
    title: task.title,
    description: task.body,
    priority: task.priority,
    due: task.due,
    labels: task.labels,
    comments: listComments(home, i.project, task.id).map((c) => ({ author: c.author, at: c.created, text: c.body })),
  };
}

function where(home: string, project: string): Record<string, unknown> {
  const s = readSettings(home, project);
  return {
    project: { id: project, description: s.description },
    folder: s.folder?.exists ? expand(s.folder.path) : null,
    repos: s.repos.map((r) => ({ name: r.name, remote: r.remote, path: r.found && r.path ? expand(r.path) : null })),
  };
}

export function nextStep(home: string, project: string, ref: unknown, by: Actor): NextStep {
  const step = stepOf(home, project, ref, by);
  /* the user changed agents: what they told the other one in the page and no record holds */
  const talk = step.action === "stop" ? [] : talkBefore(home, step.intent, by.via);
  if (!talk.length) return step;
  return {
    ...step,
    instructions: `${step.instructions}\n${INTENT.otherAgent}`,
    read: { ...step.read, conversation: talk },
  };
}

function stepOf(home: string, project: string, ref: unknown, by: Actor): NextStep {
  const before = getIntent(home, project, ref);
  if (before.invalid) throw new ProjectError("invalid", `${before.ref}: ${before.invalid}`);
  const i = startStage(home, project, ref, by);
  if (i.status === "canceled")
    return {
      intent: i,
      action: "stop",
      instructions: INTENT.stops.canceled!,
    };
  const { stage } = i;
  if ((stage.id === "construction" || stage.id === "closing") && stage.available) {
    const closing = stage.id === "closing" ? readClosing(home, i.project, i.ref) : null;
    const closed = isClosed(i);
    return {
      intent: i,
      action: "stop",
      instructions: closed
        ? INTENT.stops.closed!
        : joined(
            fill(INTENT.stops[stage.id], { intent: i.ref, project: i.project }),
            i.profile === "bugfix" && !i.construction && INTENT.short.diagnosed,
          ),
      read: {
        mode: i.construction?.mode,
        waits_for: stage.waitingFor,
        units: unitsOf(i).map((u) => {
          const r = readUnit(home, i.project, i.ref, u.key);
          return { unit: u.key, title: u.title, state: r?.state ?? "pending", step: r?.step, stopped_by: r?.block };
        }),
        ...(closing ? { closing: { step: closing.step, stopped_by: closing.block, merges: closing.merges } } : {}),
      },
    };
  }
  if (!stage.available)
    return {
      intent: i,
      action: "stop",
      instructions:
        i.profile === "exploration"
          ? fill(INTENT.stops["profile-not-available"], { profile: i.profile, type: i.type ?? "" })
          : [
              fill(INTENT.stops["stage-not-available"], {
                stage: stage.id,
                chosen: i.profile ? ` (${i.profile} · ${i.type})` : "",
              }),
              ...(i.held ? [fill(INTENT.stops["stage-waits"], { waits_for: waitsFor(i) })] : []),
            ].join(" "),
    };
  if (waitsBeforeSpec(i))
    return {
      intent: i,
      action: "stop",
      instructions: fill(INTENT.stops["spec-waits"], { waits_for: waitsFor(i) }),
    };
  if (stage.waitingFor === "level") return levelStep(i);
  if (stage.waitingFor === "answers") return answersStep(home, i);
  if (stage.id === "split") return splitStep(home, i);
  if (stage.id === "interview") return interviewStep(home, i);
  const gone = unreadable(stage.id, { prd: i.requirements, spec: i.spec });
  if (gone) {
    const { location, missing } = (gone === "prd" ? i.requirements : i.spec)!;
    return {
      intent: i,
      action: "stop",
      instructions: fill(INTENT.stops["text-not-here"], {
        why: missingText(gone, location!, location!.name, missing!),
      }),
    };
  }
  const doc = stage.waitingFor === "prd" || stage.waitingFor === "spec" ? stage.waitingFor : null;
  const review = doc && reviewStep(home, i, doc, by);
  if (review) return review;
  if (stage.id === "spec" && (stage.state === "running" || stage.waitingFor === "spec"))
    return isShort(i.profile) ? shortStep(home, i) : specStep(home, i);
  if (stage.id === "plan" && (stage.state === "running" || stage.waitingFor === "plan")) return planStep(home, i);
  if (stage.id === "prd" && (stage.state === "running" || stage.waitingFor === "prd")) return prdStep(home, i);
  if (stage.state === "waiting" && stage.waitingFor === "profile")
    return {
      intent: i,
      action: "ask_the_user",
      instructions: fill(INTENT.triageApproval, {
        choices: i.parent ? "" : ` ${INTENT.triageChoices[i.proposal?.large ? "large" : "fits"]}`,
      }),
      read: { proposal: i.proposal, profiles: INTENT.profiles },
      deliver: {
        tool: "record_decision",
        cli: `forge approve ${i.ref} triage --project ${i.project} --profile <profile> --type <type> [--title "<title>"]`,
        fields: {
          what: "triage",
          profile: "the profile the user confirmed",
          type: "the type the user confirmed",
          title: "the title, when the user confirmed the proposed one or gave another",
          ...(i.parent ? {} : { verdict: '"split" when the user chose to split it; then leave profile and type out' }),
        },
      },
    };
  if (stage.state === "running")
    return {
      intent: i,
      action: "work",
      instructions: joined(INTENT.triage, i.parent ? INTENT.triageChild : INTENT.triageLarge),
      read: {
        origin: originOf(home, i),
        ...(i.parent ? { parent: parentFor(home, i), proposal: i.proposal } : {}),
        ...dependsOn(i),
        ...where(home, i.project),
        profiles: INTENT.profiles,
      },
      deliver: {
        tool: "propose_profile",
        cli: `forge intent propose ${i.ref} --project ${i.project} --profile <profile> --type <type> --title "<title>" --reason "<reason>"`,
        fields: {
          profile: PROFILES.join(" | "),
          type: TYPES.join(" | "),
          title: "3 to 8 words, up to 60 characters: what will exist when it is done, not the user's sentence",
          reason: "one or two sentences, on one line",
          ...(i.parent ? {} : { large: "true when it holds several deliveries (--large in the terminal)" }),
        },
      },
    };
  return {
    intent: i,
    action: "stop",
    instructions: fill(INTENT.stops.other, {
      stage: stage.id,
      state: `${stage.state}${stage.reason ? `: ${stage.reason}` : ""}`,
    }),
  };
}

/* each with where it goes on this machine: the user has to see it before approving */
function reposWithPath(home: string, i: IntentView) {
  const root = readSettings(home, i.project).folder?.path ?? null;
  return (i.plan?.repos ?? []).map((r) => ({ ...r, created_in: fullPath(r.folder, root) || null }));
}
