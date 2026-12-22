/* The factory's vocabulary, shared with the page (types and constants only, no node imports). */

export const PROFILES = ["bugfix", "express", "refactor", "feature", "exploration"] as const;
export type Profile = (typeof PROFILES)[number];

export const TYPES = ["feat", "fix", "refactor", "perf", "docs", "test", "build", "chore"] as const;
export type WorkType = (typeof TYPES)[number];

export const STATES = ["pending", "running", "waiting", "changes", "blocked", "done", "skipped"] as const; // D200
export type State = (typeof STATES)[number];

export const STAGES = ["triage", "interview", "prd", "spec", "construction", "closing"] as const;
export type StageId = (typeof STAGES)[number];
/* what this version can run; the rest shows as "not available yet" */
export const AVAILABLE: readonly StageId[] = ["triage"];

export type WaitingFor = "profile" | "answers" | "issue" | "prd";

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
  what: "triage" | "issue" | "prd";
  verdict: "approved" | "changes" | "refused";
  who: string;
  version?: number;
  comment?: string;
};

/* what the agent suggested in the triage, until and after the dev decides (C23) */
export type Proposal = Stamp & { profile: Profile; type: WorkType; title: string; reason: string };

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
  decisions: Decision[];
  created: IntentFile["created"];
  last: Stamp;
  invalid: string | null; // the file cannot be read, and why
};

/* C14: an agent at work that has said nothing for a while may have stopped. Computed when shown, never stored. */
export const STALLED_MS = 15 * 60_000;
export const isStalled = (i: IntentView, now: number): boolean =>
  !i.invalid && i.status === "active" && i.stage.state === "running" && now - Date.parse(i.last.at) >= STALLED_MS;
