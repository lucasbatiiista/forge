/* The factory's vocabulary, shared with the page (types and constants only, no node imports). */

import type { DiffLine, PrdProblem } from "./prd-text.ts";

export const PROFILES = ["bugfix", "express", "refactor", "feature", "exploration"] as const;
export type Profile = (typeof PROFILES)[number];

export const TYPES = ["feat", "fix", "refactor", "perf", "docs", "test", "build", "chore"] as const;
export type WorkType = (typeof TYPES)[number];

export const STATES = ["pending", "running", "waiting", "changes", "blocked", "done", "skipped"] as const; // D200
export type State = (typeof STATES)[number];

/* `split` takes the place of every stage after the triage in an intent divided into others (D210) */
export const STAGES = ["triage", "split", "interview", "prd", "spec", "construction", "closing"] as const;
export type StageId = (typeof STAGES)[number];
/* what this version can run; the rest shows as "not available yet" */
export const AVAILABLE: readonly StageId[] = ["triage", "split", "interview", "prd"];

export type WaitingFor = "profile" | "answers" | "split" | "issue" | "prd";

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
  what: "triage" | "split" | "issue" | "prd";
  verdict: "approved" | "changes" | "refused" | "split" | "one";
  who: string;
  version?: number;
  comment?: string;
  commit?: string; // the text it was about, when the requirements are in a repo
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
  created: string | null;
};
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
   project, from its folder, with the line when there is one ("src/a.ts:42") */
export type Fact = { id: string; text: string; source: string; at: string; via: string };

/* who made a version of the requirements when their file was changed by hand */
export const OUTSIDE = "outside";
/* `note`: what changed, in the words of whoever submitted it */
/* `commit`: where its text is, when the requirements are in a repo */
export type PrdVersion = Stamp & { version: number; hash: string; note?: string; commit?: string };

/* why their text is not here: the repo has no folder on this machine (or left the project), or it has, without the
   commit yet. `machine` wrote it. */
export type Missing = { why: "repo" | "commit"; machine: string };
/* the requirements in one of the project's repos: its key (host/owner/name), the intent's branch and the folder */
export type DocLocation = { repo: string; branch: string; path: string };

export type PrdRead = {
  version: number;
  latest: number;
  hash: string; // of the text, for a decision to say exactly what was read
  text: string;
  versions: PrdVersion[]; // the first to the latest; one changed outside Forge is the last, still not recorded
  problems: PrdProblem[]; // only what was changed outside Forge can have them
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
  documents?: { prd?: PrdVersion[] }; // every version, the latest last
  location?: DocLocation; // set with the first version; without it they are in ~/.forge
  /* other intents of the project, by folder name: a number alone can repeat between offline machines */
  parent?: string;
  key?: string; // the item of the parent's split it came from
  order?: number; // only a suggestion
  depends_on?: string[];
  released?: Stamp & { who: string }; // goes on without waiting for what it depends on
  decisions: Decision[];
  created: Stamp & { who: string };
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
  requirements: {
    version: number; // the latest
    versions: PrdVersion[];
    outside: boolean; // the latest was changed outside Forge, and nobody decided on it yet
    approved: Decision | null; // of the latest, while it holds
    request: Decision | null; // the changes asked for on the latest, until a new version comes
    location: (DocLocation & { name: string }) | null; // in a repo; null in ~/.forge
    missing: Missing | null; // their text cannot be read on this machine
  } | null;
  parent: Related | null;
  key: string | null; // the item of the parent's split it came from
  order: number | null;
  dependsOn: Related[];
  phase: number; // from the dependencies; those of one phase can run in parallel
  released: boolean;
  held: boolean; // approved, and waiting for what it depends on (S49)
  children: { total: number; done: number } | null; // only for a divided intent; canceled ones do not count
  decisions: Decision[];
  created: IntentFile["created"];
  last: Stamp;
  invalid: string | null; // the file cannot be read, and why
};

/* C14: an agent at work that has said nothing for a while may have stopped. Computed when shown, never stored. */
export const STALLED_MS = 15 * 60_000;
export const isStalled = (i: IntentView, now: number): boolean =>
  !i.invalid && i.status === "active" && i.stage.state === "running" && now - Date.parse(i.last.at) >= STALLED_MS;

/* what an intent still waits for before its Spec, whatever stage it is in */
export const unmet = (i: IntentView): Related[] => (i.released ? [] : i.dependsOn.filter((d) => !d.done));

/* where an intent stands for the user, in the lists and on Home */
export type Standing = "done" | "waiting" | "running" | "ready" | "later";
export const standing = (i: IntentView): Standing => {
  if (i.stages.some((s) => s.id === "closing" && s.state === "done")) return "done";
  if (i.needsYou) return "waiting";
  if (i.stage.state === "running") return "running";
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
  apiKey: boolean; // it answers with an API key, billed by use, and not with the user's plan
};

/* ---------- the terminal in the page (terminal.ts) ---------- */

/* a page gets everything it wrote so far (each time it connects), then each piece; "taken": another page shows it now */
export type TerminalEvent =
  /* `first`: no page had it before, so what the agent asked the terminal when it started has no answer yet */
  | { type: "all"; data: string; first: boolean }
  | { type: "data"; data: string } // base64: a piece can cut a character in half
  | { type: "end"; code: number | null; stopped: boolean }
  | { type: "taken" };
