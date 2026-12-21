/* Harbor data (D190). The terminal and the UI render this one object. */
export const STATUSES = ["active", "waiting", "paused", "archived"] as const;
export type Status = (typeof STATUSES)[number];

export interface Pulse {
  name: string;
  status: Status;
  next: string;
  deadline: string | null; // ISO date
  waitingOn: string | null;
  updated: string | null; // ISO timestamp of the latest submit
  machine: string | null;
  state: string;
  openQuestions: string[];
}

export type Signal =
  | { kind: "cooling"; days: number }
  | { kind: "overdue"; days: number }
  | { kind: "due-soon"; days: number }
  | { kind: "invalid-pulse"; reason: string };

export interface ProjectView {
  id: string;
  name: string;
  status: Exclude<Status, "archived">;
  next: string;
  deadline: string | null;
  waitingOn: string | null;
  state: string;
  openQuestions: string[];
  lastSession: { at: string; source: "pulse"; days: number } | null;
  signals: Signal[];
  contributions: Record<string, unknown>;
}

export interface Limits {
  coolingDays: number;
  wipLimit: number;
  deadlineHorizonDays: number;
}

export interface HarborData {
  machine: { name: string };
  now: string;
  limits: Limits;
  summary: { active: number; overWip: boolean; dueSoon: number; cooling: number; invalid: number };
  projects: ProjectView[];
  unavailable: string[];
}

/* Forge defaults (D184); their config keys are still to be defined. */
export const DEFAULT_LIMITS: Limits = { coolingDays: 7, wipLimit: 4, deadlineHorizonDays: 14 };
