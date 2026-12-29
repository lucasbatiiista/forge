/* The factory's vocabulary, shared with the page (types and constants only, no node imports). */

import type { DiffLine, DocProblem } from "./prd-text.ts";

export const PROFILES = ["bugfix", "express", "refactor", "feature", "exploration"] as const;
export type Profile = (typeof PROFILES)[number];

/* These go through one document, written and read in one go: the diagnosis of a Bugfix, the mini-spec of the others. It
   takes the place of the Spec, holds its own acceptance criteria, and is built as a single work unit (D233). */
export const SHORT = ["bugfix", "express", "refactor"] as const;
export const isShort = (p: Profile | null | undefined): boolean => SHORT.includes(p as (typeof SHORT)[number]);

/* the work unit Forge makes from that document; with a number when an earlier one is already built */
export const SHORT_UNIT = "change";

export const TYPES = ["feat", "fix", "refactor", "perf", "docs", "test", "build", "chore"] as const;
export type WorkType = (typeof TYPES)[number];

export const STATES = ["pending", "running", "waiting", "changes", "blocked", "done", "skipped"] as const; // D200
export type State = (typeof STATES)[number];

/* `split` takes the place of every stage after the triage in an intent divided into others (D210) */
export const STAGES = ["triage", "split", "interview", "prd", "spec", "plan", "construction", "closing"] as const;
export type StageId = (typeof STAGES)[number];
/* what this version can run; the rest shows as "not available yet" */
export const AVAILABLE: readonly StageId[] = STAGES;

export type WaitingFor =
  | "profile"
  | "answers"
  | "split"
  | "issue"
  | "prd"
  | "level"
  | "spec"
  | "plan"
  | "unit"
  | "commands"
  | "evaluation"
  | "merge";

/* the documents of an intent: its requirements and its Spec */
export const DOCS = ["prd", "spec"] as const;
export type DocKind = (typeof DOCS)[number];

/* How much of the technical decisions goes through the user, asked at the start of each Spec (D219): every one, only
   those with impact, or none. The Spec waits for their approval in any case. */
export const LEVELS = ["all", "impact", "auto"] as const;
export type Level = (typeof LEVELS)[number];

export type Origin =
  | { kind: "idea"; text: string }
  | { kind: "task"; task: string; title: string }
  | { kind: "github" | "gitlab"; url: string; number: number; title: string; imported: string };

export type IssueSource = "github" | "gitlab";
/* the open issues of one of the project's repos, or why they cannot be read */
export type IssueItem = {
  number: number;
  title: string;
  url: string;
  labels: string[];
  updated: string;
  intent: string | null; // the active intent that started from it
};
export type IssueRepo = {
  name: string;
  kind: IssueSource;
  repo: string; // host/owner/name
  issues: IssueItem[];
  error: { code: string; message: string; hint: string | null } | null;
};

export type StageRecord = { state: State; at: string | null; waiting_for?: WaitingFor; reason?: string };

/* who is calling: "ui", "cli" or the agent's name from the MCP connection (S39) */
export type Actor = { via: string };
type Stamp = { at: string; via: string; machine: string };

export type Decision = Stamp & {
  what: "triage" | "split" | "issue" | "prd" | "level" | "spec" | "plan" | "unit" | "evaluation" | "merge";
  unit?: string; // the key of the work unit
  verdict: "approved" | "changes" | "refused" | "split" | "one";
  who: string;
  version?: number;
  comment?: string;
  commit?: string; // the text it was about, when the documents are in a repo
  level?: Level;
};

/* what the agent suggested in the triage, until and after the dev decides (C23) */
export type Proposal = Stamp & {
  profile: Profile;
  type: WorkType;
  title: string;
  reason: string;
  large?: boolean; // several deliveries in one: the agent suggests dividing it
};

/* one delivery of a split. `created` is the child's folder name, once it exists. */
export type SplitItem = {
  key: string;
  title: string;
  description: string;
  profile: Profile;
  type: WorkType;
  reason: string;
  depends_on: string[]; // keys of other items
  made_by?: string; // the agent that proposed it; not there when the user added it
  created: string | null;
};
/* One work unit of the plan: a piece that can be demonstrated when it is done. Without criteria, it prepares others. */
export type PlanUnit = {
  key: string;
  title: string;
  description: string; // what can be demonstrated when it is done
  criteria: string[]; // C1, C2… of the requirements
  repos: string[]; // by name; empty in a project without them
  depends_on: string[]; // keys of other units
};
/* A repo the plan asks for and the project does not have yet, created (or only linked, when git already has it) at the
   start of the construction. `folder`: from the project's folder, "." being that one. `host`: also there, private; only
   the user can ask for it. */
export type RepoHost = "github" | "gitlab";
export type PlanRepo = { name: string; folder: string; host?: RepoHost };
/* `spec`: the version of the Spec it was made from */
export type Plan = Stamp & { version: number; spec: number; units: PlanUnit[]; repos?: PlanRepo[]; note?: string };
export type Criterion = { id: string; text: string };

export type Split = Stamp & { version: number; overview: string; items: SplitItem[]; confirmed?: string };

/* interview.yaml: questions in rounds, what the dev answered, and the facts the agent found.
   out-of-scope: the dev left it out · unspecified: they do not know yet, and it is decided later */
export type Question = {
  id: string; // Q1, Q2… across the rounds
  text: string;
  options?: string[];
  recommended: string;
  why?: string;
  state: "open" | "answered" | "out-of-scope" | "unspecified";
  answer?: string;
  who?: string;
  via?: string;
  at?: string;
  previous?: { answer: string; at: string; via: string }[];
};
/* `comments`: what the dev added on their own, beside the answers */
export type RoundComment = { text: string; who: string; at: string; via: string };
export type Round = { at: string; via: string; stage: StageId; questions: Question[]; comments?: RoundComment[] };
/* what the agent found out by itself, apart from what the dev decided. `source`: "origin", a link, or a file of the
   project, from its folder, with the line when there is one ("src/a.ts:42"). `stage`: only for those of the Spec */
export type Fact = { id: string; text: string; source: string; at: string; via: string; stage?: StageId };

/* who made a version of a document when its file was changed by hand */
export const OUTSIDE = "outside";
/* `note`: what changed, in the words of whoever submitted it */
/* `commit`: where its text is, when the documents are in a repo */
/* `requirements`: for a version of the Spec, the version of the requirements it was made from */
export type DocVersion = Stamp & {
  version: number;
  hash: string;
  note?: string;
  commit?: string;
  requirements?: number;
};

/* ---------- the construction (build.ts) ---------- */

/* auto: a unit whose checks and review pass goes into the intent's branch by itself · review: each one waits for the
   user (D199) */
export const BUILD_MODES = ["auto", "review"] as const;
export type BuildMode = (typeof BUILD_MODES)[number];
export const BUILD_STEPS = ["prepare", "tests", "code", "checks", "review", "merge"] as const;
export type BuildStep = (typeof BUILD_STEPS)[number];
export const ATTEMPTS = 3; // that agents make by themselves before the user decides (D35)
/* who is at work: it writes the acceptance tests, builds, or reviews by one of the three points of view (D119) */
export const LENSES = ["spec", "code", "tests"] as const;
export type Lens = (typeof LENSES)[number];
export type BuildRole = "tests" | "code" | `review-${Lens}` | "forge";

/* why a unit stopped: agent: it could not run · baseline: the checks fail before any change · green: its tests pass
   before the work · spec: what was agreed does not hold · attempts: out of them · conflict: with the intent's branch.
   Of the closing: failed: what the review or the checks found is still there after the corrections. */
export type BlockWhy =
  | "prepare"
  | "agent"
  | "baseline"
  | "green"
  | "no-tests"
  | "spec"
  | "not-reproduced"
  | "attempts"
  | "conflict"
  | "failed"
  | "nothing";
/* `repo`: its name, when there is more than one */
export type UnitCheck = { name: string; ok: boolean; seconds: number; output?: string; repo?: string };
export type UnitFinding = {
  lens: Lens;
  serious: boolean;
  problem: string;
  evidence: string;
  suggestion: string;
};
export type UnitRun = {
  role: BuildRole;
  agent: string;
  attempt: number;
  at: string;
  seconds: number;
  ok: boolean;
  tokens?: number;
};
/* what checks a repo, as the user confirmed it on this machine */
export type Commands = { prepare: string; test: string; checks: string[] };
/* the work of a unit in one repo */
export type UnitPart = {
  repo: string; // its key
  name: string;
  base: string | null; // the intent's branch when it started
  tests: string | null; // the commit with the acceptance tests
  left?: string[]; // what the preparation of the repo left in its folder, out of the commits
  locked: Record<string, string>; // each file of the acceptance tests, by hash
  head: string | null; // the last commit
  merged: string | null; // the intent's branch with it
};
export type UnitRecord = {
  key: string;
  plan: number; // the version of the plan it was started from
  state: State;
  step: BuildStep;
  attempt: number;
  branch: string; // the same name in each repo
  parts: UnitPart[];
  head: string | null; // of every part, joined by "+": what the user reads and approves
  size: { files: number; added: number; removed: number } | null;
  checks: UnitCheck[];
  findings: UnitFinding[];
  risk?: string; // what the Spec marks as risky and it touches: it waits for the user in any mode
  untested?: boolean; // no command for tests, or no acceptance tests: it waits for the user too
  /* a red test alone proves nothing here, and it waits for the user too: the repo's tests already failed (what came
     out), or part of the work was there before it */
  failing?: string;
  partly?: boolean;
  /* repos that had no code: this unit starts them, and their commands wait for the user, by repo, as suggested */
  founding?: Record<string, Commands>;
  back?: string; // what the agent has to correct in this attempt
  approved?: string; // the commits the user approved
  asked?: { text: string; at: string }; // what the user asked for, the last time
  block?: { why: BlockWhy; detail: string };
  runs: UnitRun[];
  started: string | null;
  ended: string | null;
};

/* One line of the construction's log (units.ts), written as it happens. The page draws where everything stands from it,
   now or at any moment of the past (flow-state.ts).
     begin, end      an agent, or a command of Forge, at work · text, tool: what it said and did
     step            the unit is at `step` · back: what failed sent it back to who builds
     check, finding  what the checks and the reviews gave · commit, merge: what git has of it
     state           of the unit · repo: created or linked · decision: of the user · note: a sentence of Forge, by name */
export const FLOW_KINDS = [
  "begin",
  "end",
  "text",
  "tool",
  "step",
  "back",
  "check",
  "finding",
  "commit",
  "merge",
  "state",
  "repo",
  "decision",
  "note",
] as const;
export type FlowKind = (typeof FLOW_KINDS)[number];
/* `unit`: its key; CLOSING for the closing, and empty for what is of the whole construction */
export const CLOSING = "_closing";
export type FlowEvent = {
  n: number; // its line
  at: string;
  unit: string;
  role: BuildRole;
  kind: FlowKind;
  text: string;
  title?: string; // of the unit, when it starts
  tool?: string;
  step?: BuildStep | CloseStep;
  state?: State;
  attempt?: number;
  ok?: boolean;
  seconds?: number;
  tokens?: number;
  repo?: string;
};

/* what was built is in the main branch: nothing is left to do or to cancel */
export const isClosed = (i: IntentView) => i.stage.id === "closing" && i.stage.state === "done";

/* an agent, or a command, at work now */
export type BuildNow = { unit: string; role: BuildRole; agent: string; since: string; doing: string; tool: string };
/* `repo`: the key of the first one. `repos`: those to create, when the approved plan did not say. `fixes`: work units
   that the closing asked for, beside the plan the user approved. */
export type Construction = Stamp & {
  mode: BuildMode;
  repo: string;
  branch: string;
  who: string;
  repos?: PlanRepo[];
  fixes?: PlanUnit[];
};
export type ConstructionView = Construction & { running: boolean; done: number; total: number };
/* every work unit there is to build: the plan's, and what the closing sent back */
export const unitsOf = (i: { plan?: Plan | null; construction?: Construction | null }): PlanUnit[] => [
  ...(i.plan?.units ?? []),
  ...(i.construction?.fixes ?? []),
];

/* ready · link: git has it, the project does not · new: to be created · files: to be created over files that are there ·
   missing: of the project, with no folder here · inside: in the folder of another one */
export type RepoState = "ready" | "link" | "new" | "files" | "missing" | "inside" | "nowhere" | "cannot";
export type BuildRepo = {
  key: string | null; // null until it exists
  name: string;
  path: string;
  folder: string | null; // when the plan creates it: from the project's folder, or a full path the user chose
  host: RepoHost | null;
  state: RepoState;
  files: string[]; // what goes in the first commit
  out: string[]; // and what stays out of it
  commands: Commands; // the saved ones, or what the repo suggests
  confirmed: boolean; // by the user, on this machine
  empty: boolean; // no code yet: its commands come with the first work unit
};

/* ---------- the closing (closing.ts) ---------- */

export const CLOSE_STEPS = ["review", "checks", "evaluate", "merge"] as const;
export type CloseStep = (typeof CLOSE_STEPS)[number];
export const FIX_ROUNDS = 2; // that agents make by themselves before the user decides
/* local: Forge merges into the main branch here · mr: the merge is done on GitHub or GitLab */
export const MERGE_MODES = ["local", "mr"] as const;
export type MergeMode = (typeof MERGE_MODES)[number];
/* what an agent saw of a criterion in the whole, for the user to check it */
export type CriterionSeen = { id: string; met: boolean; evidence: string; how: string };
export type CriterionVerdict = { id: string; ok: boolean; note: string };
export type ClosingMerge = {
  repo: string;
  name: string;
  mode: MergeMode;
  state: "open" | "done" | "failed";
  into: string; // the main branch
  commit?: string;
  pushed?: boolean;
  url?: string;
  error?: string;
};
export type ClosingRecord = {
  plan: number;
  step: CloseStep;
  round: number; // of corrections
  heads: Record<string, string>; // what is being closed: the intent's branch in each repo
  forks?: Record<string, string>; // where the intent left the main branch, to see its change after the merge
  passed: boolean; // the checks, on those
  checks: UnitCheck[];
  findings: UnitFinding[];
  accepted?: boolean; // the user goes on with what was found
  seen: CriterionSeen[];
  evaluation?: Stamp & { who: string; head: string; criteria: CriterionVerdict[] };
  merges: ClosingMerge[];
  block?: { why: BlockWhy; detail: string };
  runs: UnitRun[];
  started: string | null;
  ended: string | null;
};
export type MergeWay = {
  repo: string;
  name: string;
  into: string;
  modes: MergeMode[]; // what can be done with it, the suggested one first
  remote: boolean;
  problem: string | null; // why the local one would not go through now
};
export type ClosingView = {
  record: ClosingRecord | null;
  head: string | null; // what the user evaluates
  folders: { name: string; path: string }[]; // where to try it
  ways: MergeWay[];
};

/* what the page shows of it */
export type BuildView = {
  repos: BuildRepo[];
  problem: { code: string; message: string } | null; // why it cannot start here
  /* whose commands wait for the user, by the repo's name */
  commandsFor: string[];
  branch: string;
  review: boolean; // others review each unit
  running: boolean;
  stopping: boolean;
  units: { unit: PlanUnit; record: UnitRecord | null; fix: boolean }[];
  now: BuildNow[];
  closing: ClosingView;
};

/* why their text is not here: the repo has no folder on this machine (or left the project), or it has, without the
   commit yet. `machine` wrote it. */
export type Missing = { why: "repo" | "commit"; machine: string };
/* the documents in one of the project's repos: its key (host/owner/name), the intent's branch and the folder */
export type DocLocation = { repo: string; branch: string; path: string };

/* ---------- the review by another agent ---------- */

/* `outcome`: what the agent that wrote the document did with it; `version`: the one with the correction */
export type Finding = {
  id: string; // F1, F2… in its review
  section: number;
  serious: boolean;
  problem: string;
  evidence: string;
  suggestion: string;
  outcome?: { state: "fixed" | "kept"; note: string; at: string; version?: number };
};
/* `requirements`: for a Spec, the version of the requirements it was made from */
export type Review = {
  doc: DocKind;
  version: number; // that it read
  requirements?: number;
  agent: string;
  at: string; // when it ended
  seconds: number;
  machine: string;
  findings: Finding[];
};
/* due: to be done before the user reads it · answering: the agent that wrote it deals with what was found */
export type ReviewView = {
  state: "none" | "due" | "running" | "answering" | "failed" | "stopped" | "done";
  agent: string | null; // the one at work, or that failed
  since: string | null;
  failure: string | null;
  last: Review | null;
  count: number;
  open: number; // findings of the last with no outcome, while the document can still change
};

/* the settings: for every project, and what a project has of its own (null: as in the general ones) */
export type ReviewPrefs = { spec: boolean; requirements: boolean; code: boolean; agent: string };
export type ReviewOwn = { [K in keyof ReviewPrefs]: ReviewPrefs[K] | null };
export const SAME_AGENT = "intent"; // the one working on the intent, with a conversation of its own
export const REVIEW_DEFAULT: ReviewPrefs = { spec: true, requirements: false, code: true, agent: SAME_AGENT };

/* who signs a write: the page and the terminal are the user's own hands */
export const isAgent = (via: string) => via !== "ui" && via !== "cli";

export type DocRead = {
  version: number;
  latest: number;
  hash: string; // of the text, for a decision to say exactly what was read
  text: string;
  versions: DocVersion[]; // the first to the latest; one changed outside Forge is the last, still not recorded
  problems: DocProblem[]; // only what was changed outside Forge can have them
  compare?: number;
  changes?: DiffLine[]; // from `compare` to `version`
};

/* intent.yaml; its number and slug are the folder's name */
export type IntentFile = {
  schema: 1;
  title: string;
  status: "active" | "canceled";
  profile: Profile | null;
  type: WorkType | null;
  origin: Origin;
  stages: Partial<Record<StageId, StageRecord>>;
  proposal?: Proposal;
  split?: Split;
  documents?: Partial<Record<DocKind, DocVersion[]>>; // every version, the latest last
  participation?: Stamp & { level: Level; who: string };
  plan?: Plan;
  construction?: Construction; // set when the user starts it
  location?: DocLocation; // set with the first version; without it they are in ~/.forge
  /* other intents of the project, by folder name: a number alone can repeat between offline machines */
  parent?: string;
  key?: string; // the item of the parent's split it came from
  order?: number; // only a suggestion
  depends_on?: string[];
  released?: Stamp & { who: string }; // goes on without waiting for what it depends on
  decisions: Decision[];
  created: Stamp & { who: string };
  made_by?: string; // the agent that wrote it, when the user confirmed its creation (a delivery of a split)
  last: Stamp;
};

export type StageView = {
  id: StageId;
  state: State;
  at: string | null;
  waitingFor: WaitingFor | null;
  reason: string | null;
  available: boolean;
};

export type Related = {
  ref: string;
  id: string;
  title: string;
  status: "active" | "canceled" | "missing";
  done: boolean;
};

/* a document of an intent, without its text */
export type DocView = {
  version: number; // the latest
  versions: DocVersion[];
  outside: boolean; // the latest was changed outside Forge, and nobody decided on it yet
  approved: Decision | null; // of the latest, while it holds
  request: Decision | null; // the changes asked for on the latest, until a new version comes
  location: (DocLocation & { name: string }) | null; // in a repo; null in ~/.forge
  missing: Missing | null; // their text cannot be read on this machine
  review: ReviewView;
};

export type IntentView = {
  id: string; // "0012"
  ref: string; // "0012-monthly-transactions", unique in the project
  slug: string;
  project: string;
  title: string;
  status: "active" | "canceled";
  profile: Profile | null;
  type: WorkType | null;
  origin: Origin;
  stages: StageView[];
  stage: StageView; // the first one not finished
  needsYou: boolean; // waiting or blocked: the Home shows it
  proposal: Proposal | null;
  split: Split | null;
  requirements: DocView | null;
  participation: Level | null; // chosen at the start of the Spec
  spec: DocView | null;
  plan: Plan | null;
  construction: ConstructionView | null;
  planApproved: Decision | null; // of the plan as it is, while it holds
  planRequest: Decision | null; // the changes asked for on it, until a new version comes
  parent: Related | null;
  key: string | null; // the item of the parent's split it came from
  order: number | null;
  dependsOn: Related[];
  phase: number; // from the dependencies; those of one phase can run in parallel
  released: boolean;
  held: boolean; // requirements approved, and waiting for what it depends on (S49)
  children: { total: number; done: number } | null; // only for a divided intent; canceled ones do not count
  decisions: Decision[];
  created: IntentFile["created"];
  madeBy: string | null; // the agent that created it; null: the user
  last: Stamp;
  invalid: string | null; // the file cannot be read, and why
};

/* C14: an agent at work that has said nothing for a while may have stopped. Computed when shown, never stored. */
export const STALLED_MS = 15 * 60_000;
export const isStalled = (i: IntentView, now: number): boolean =>
  !i.invalid && i.status === "active" && i.stage.state === "running" && now - Date.parse(i.last.at) >= STALLED_MS;

/* its name, on the page and in the terminal: `stage` when it is the usual one */
export const stageKey = (profile: Profile | null, id: StageId): string =>
  id === "spec" && isShort(profile) ? (profile === "bugfix" ? "diagnosis" : "mini") : id;
/* C24: another type fits better, and nothing was built yet */
export const canRetype = (i: { profile: Profile | null; construction?: unknown; split?: boolean }): boolean =>
  !!i.profile && i.profile !== "feature" && !i.construction && !i.split;

/* what an intent still waits for before its Spec, whatever stage it is in */
export const unmet = (i: IntentView): Related[] => (i.released ? [] : i.dependsOn.filter((d) => !d.done));

/* It stops before its Spec until what it depends on is done, or the user lets it go on. One already started goes on. */
export const waitsBeforeSpec = (i: IntentView): boolean =>
  i.held && i.stage.id === "spec" && i.stage.state === "pending" && !i.spec;

/* agents have the document that waits for the user: another one reads it, or the one that wrote it corrects it */
export const inReview = (d: DocView | null) => d?.review.state === "running" || d?.review.state === "answering";
export const reviewing = (i: IntentView): boolean =>
  (i.stage.waitingFor === "prd" && inReview(i.requirements)) || (i.stage.waitingFor === "spec" && inReview(i.spec));

/* where an intent stands for the user, in the lists and on Home */
export type Standing = "done" | "waiting" | "running" | "ready" | "later";
export const standing = (i: IntentView): Standing => {
  if (i.stages.some((s) => s.id === "closing" && s.state === "done")) return "done";
  if (i.needsYou) return "waiting";
  if (i.stage.state === "running" || reviewing(i)) return "running";
  /* changes asked for are work for the agent, as much as a stage not started */
  const ready = i.stage.state === "pending" || i.stage.state === "changes";
  return i.stage.available && ready && !unmet(i).length ? "ready" : "later";
};

/* ---------- an agent working inside Forge (D211) ---------- */

/* user: what the user wrote · text: what the agent said · tool: what it did · note: how a turn ended */
export type LiveItem = {
  id: number;
  at: string;
  kind: "user" | "text" | "tool" | "note";
  text: string;
  tool?: string;
  detail?: string;
};
/* how much of the plan's windows is used, in percent */
export type LiveUsage = { session: number | null; week: number | null };
export type LiveView = {
  agent: string | null; // whose conversation it is
  chosen: string | null; // who goes on with the intent: an agent's id, with ":terminal" when it works there
  /* none: never ran here · interrupted: Forge restarted in the middle of a turn */
  state: "none" | "running" | "stopping" | "idle" | "stopped" | "failed" | "interrupted";
  activity: LiveItem | null;
  queued: string[]; // written while it works
  busyElsewhere: boolean; // another agent, in a terminal, is on it now
  usage: LiveUsage | null;
  terminal: string | null; // the terminal open in the page (terminal.ts)
  canTerminal: boolean; // this system can have one
  /* the agent at work is another one reviewing a document, or the intent's own dealing with what that one found */
  review: { doc: DocKind; agent: string; phase: "running" | "answering" } | null;
  apiKey: boolean; // it answers with an API key, billed by use, and not with the user's plan
};

/* ---------- the terminal in the page (terminal.ts) ---------- */

/* a page gets everything it wrote so far, then each piece, as bytes; "taken": another page shows it now */
export type TerminalEvent =
  /* `first`: no page had it before, so what the agent asked the terminal when it started has no answer yet.
     `size`: what was kept follows, whole, in one piece */
  | { type: "all"; first: boolean; size: number }
  | { type: "end"; code: number | null; stopped: boolean }
  | { type: "taken" };

/** Which intent an action is about. */
export const which = (i: { project: string; ref: string }) => ({ project: i.project, intent: i.ref });
/** What an action calls a document. */
export const named = (kind: DocKind) => (kind === "prd" ? "requirements" : kind);
