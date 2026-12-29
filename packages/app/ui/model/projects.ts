/* The Home data (D190). The terminal and the UI render this one object. */
/* planned: thought of, not started yet (not "paused", which means started and stopped); it does not count for WIP nor cool */
export const STATUSES = ["active", "waiting", "planned", "paused", "archived"] as const;
export type Status = (typeof STATUSES)[number];

export interface Pulse {
  name: string;
  status: Status;
  headline: string;
  deadline: string | null; // ISO date
  waitingOn: string | null;
  updated: string | null; // ISO timestamp of the latest submit
  machine: string | null;
  summary: string;
  summaryAt: string | null; // when and where the summary was written
  summaryMachine: string | null;
  madeBy?: string | null; // the agent that created the project
}

/* where a summary stands against its validity (summary-run.ts) */
export type SummaryState = {
  generating: boolean;
  expired: boolean;
  due: boolean;
  agentMissing: boolean; // the agent chosen to write it is not installed here
  expiresAt: string | null;
  failure: { code: string; message: string } | null;
};

export type Signal =
  | { kind: "cooling"; days: number }
  | { kind: "overdue"; days: number }
  | { kind: "due-soon"; days: number }
  | { kind: "invalid-pulse"; reason: string };

export interface ProjectView {
  id: string;
  name: string;
  status: Status;
  headline: string;
  deadline: string | null;
  waitingOn: string | null;
  summary: string;
  summaryAt: string | null;
  summaryMachine: string | null;
  madeBy: string | null; // the agent that created it; null: the user
  summaryState?: SummaryState; // only from the UI server, which writes it
  lastSession: { at: string; source: "pulse"; days: number } | null;
  signals: Signal[];
  contributions: Record<string, unknown>;
}

export interface Limits {
  coolingDays: number;
  /* the WIP limit is optional: off, nothing counts against it (D184 makes it soft; the user can turn it off) */
  wipEnabled: boolean;
  wipLimit: number;
  deadlineHorizonDays: number;
}

export interface HomeData {
  machine: { name: string };
  now: string;
  limits: Limits;
  summary: { active: number; overWip: boolean; dueSoon: number; cooling: number; invalid: number };
  projects: ProjectView[];
  unavailable: string[];
}

/* Forge defaults (D184); their config keys are still to be defined. */
export const DEFAULT_LIMITS: Limits = { coolingDays: 7, wipEnabled: true, wipLimit: 4, deadlineHorizonDays: 14 };
