/* What the engine's actions answer, by the names the catalogue gives them (actions.ts). */
import type { ActivityEvent } from "../activity";
import type { Area } from "../areas";
import type { Listing } from "../files";
import type { NoteEntry, NoteHit, NoteOrder } from "../notes";
import type { Profile } from "../profile";
import type { Project } from "../projects";
import type { Board, Column, Task } from "../tasks";
import type { Documents } from "./documents";
import type {
  BuildView,
  Criterion,
  DocRead,
  Fact,
  FlowEvent,
  IntentView,
  IssueRepo,
  LiveView,
  ReviewOwn,
  ReviewPrefs,
  Round,
  Standing,
} from "./intents";
import type { HomeData, Limits, SummaryState } from "./projects";
import type { TaskWidget } from "./task-groups";
import type { Tool as Program } from "./tool-types";

export type {
  ActivityEvent,
  Area,
  Board,
  BuildView,
  Column,
  DocRead,
  FlowEvent,
  HomeData,
  IntentView,
  IssueRepo,
  LiveView,
  NoteHit,
  Profile,
  Program,
  SummaryState,
  Task,
  TaskWidget,
};

export type Areas = {
  areas: Area[];
  current: string;
  counts: Record<string, { projects: number; tasks: number; notes: number; files: number }>;
  colors: string[];
  icons: string[];
};
export type Activity = { events: ActivityEvent[]; since: Record<string, string> };
export type Comment = {
  id: string;
  author: string;
  machine: string;
  created: string;
  edited: string | null;
  body: string;
  madeBy?: string | null;
};
export type HomeTasks = {
  boards: Record<string, Board>;
  comments: { project: string; task: string; author: string; machine: string; created: string }[];
};
export type HomeNotes = {
  notes: { project: string; path: string; title: string; mtime: number; snippet: string }[];
  counts: Record<string, number>;
};
/** What `home.watch` tells: the Home again, or that the preferences or the sync changed. */
export type HomeEvent = { kind: "home"; home: HomeData } | { kind: "config" } | { kind: "sync" };
export type Layout = { lg?: { i: string; x: number; y: number; w: number; h: number }[] };
export type Machine = { name: string; hostname: string; max: number; closeToTray: boolean };
/** A computer reached over ssh. `login`: what the user types once in a terminal when ssh has to ask something. */
export type RemoteMachine = { id: string; name: string; target: string; system: string; login: string | null };
/** This computer (`wsl`: the distribution its Forge works in) and the others whose Forge is used from it. */
export type Machines = {
  here: { name: string; system: string; wsl: string | null; distros: string[]; chosen: boolean; fixed?: boolean };
  machines: RemoteMachine[];
};
/** `fixed`: set from outside, it does not change here. */
export type DataFolder = {
  path: string;
  usual: string;
  fixed: boolean;
  manager: "explorer" | "finder" | "files" | null;
};
/** `existing`: data of Forge is already there. */
export type DataTarget = { path: string; existing: boolean };
/** `needs`: what must go along. `count`: null for what is not counted, like the settings. */
export type ClearPart = { id: string; needs: string[]; count: number | null };
/** `unsaved`: intents whose folder here has changes in no commit. */
export type ClearPreview = {
  parts: ClearPart[];
  sync: boolean;
  remote: string | null;
  busy: boolean;
  unsaved: string[];
};
export type ClearDone = { parts: string[]; left: string[] };
export type Validity = { ttlMinutes: number };
export type ProjectList = { projects: Project[]; limits: Limits; now: string; order: string[] };
export type Repo = { name: string; remote: string; key: string; path: string | null; found: boolean };
export type DetectedRepo = { name: string; remote: string; key: string; path: string };
export type ProjectSettings = {
  description: string;
  repos: Repo[];
  folder: { path: string; exists: boolean } | null;
  sync: "full" | "index" | "none";
  documents: Documents | null;
  summaryTtl: number | null;
  review: ReviewOwn;
};

export type Order = NoteOrder;
/** `unread`: the paths that could not be read; an empty one is the whole folder of notes. */
export type NoteList = { entries: NoteEntry[]; order: Order; unread: string[] };
export type Note = { path: string; title: string; body: string; mtime: number };
export type ProjectFiles = Listing;
export type CodeFolder = { entries: Listing["entries"] };
/** How a file comes: this first, then its bytes. */
export type Served = null;

/** What went to the trash of this machine; `trash` brings it back. */
/** `path`: only of a note or a file. */
export type Trashed = { trash: string; path: string };
export type Deleted = {
  kind: "tasks" | "comments" | "notes" | "files" | "intents";
  trash: string;
  deleted: string;
  title?: string;
  path?: string;
};

export type SyncStatus = {
  enabled: boolean;
  auto: boolean;
  intervalMinutes: number;
  intervalRange: [number, number];
  running: boolean;
  remote: string | null;
  changes: number;
  ahead: number;
  last: { at: string; ok: boolean; message?: string; conflict?: string[] } | null;
};
export type UpdateStatus = {
  current: string;
  /** false: it runs from source, and git updates it */
  compiled: boolean;
  latest: string | null;
  newer: boolean;
  page: string | null;
  checkedAt: string | null;
  error: string | null;
  check: boolean;
  intervalMinutes: number;
};

/** The model Forge asks: the user's agent, or one by API or on this machine. */
export type ModelProvider = "local" | "openai" | "anthropic" | "gemini" | "openrouter" | "custom";
export type AiModel = {
  config:
    | { provider: ModelProvider; baseUrl: string; model: string; keyEnv: string | null }
    | { provider: "agent"; agent: string }
    | null;
  key: { kind: "env"; name: string } | { kind: "keychain" } | null;
  keychain: boolean;
  providers: Record<ModelProvider, { name: string; baseUrl: string; keyEnv: string | null; needsKey: boolean }>;
  /** those that can answer without a terminal */
  agents: { id: string; name: string; installed: boolean }[];
};
export type ChosenModel = Pick<AiModel, "config" | "key">;
export type Written = {
  headline: string;
  summary: string;
  model: string;
  used: string[];
  before: { headline: string; summary: string };
};
/** What of Forge is on this machine. */
export type Setup = {
  version: string;
  folder: string;
  /** false: it runs from source, and the choice cannot change here */
  installed: boolean;
  app: boolean;
  wsl: boolean;
  terminal: boolean;
  inPath: boolean;
  agents: Registration[];
};
/** An agent of this machine, and whether it has Forge's tools (null: its settings could not be read). */
export type Registration = {
  agent: string;
  name: string;
  found: boolean;
  registered: boolean | null;
  /** The names of its servers of Forge: two with Forge in Windows and in WSL. */
  servers: string[];
  ok: boolean;
  message?: string;
  manual?: string;
};

/** What was left halfway, the last worked on first, and what to start when that is little. */
export type Resume = {
  items: (
    | {
        kind: "task";
        project: string;
        at: number;
        task: Task;
        category: string;
        step: { done: number; total: number; next: string | null } | null;
      }
    | {
        kind: "note";
        project: string;
        at: number;
        note: { project: string; path: string; title: string; mtime: number; snippet: string };
      }
    | { kind: "intent"; project: string; at: number; intent: IntentView; standing: Standing }
  )[];
  next: { project: string; task: Task }[];
};
export type IntentPage = {
  intent: IntentView;
  history: ActivityEvent[];
  issue: string | null;
  rounds: Round[];
  criteria: Criterion[];
  facts: Fact[];
  children: IntentView[];
};
export type ReviewSettings = { review: ReviewPrefs; agents: { id: string; name: string; installed: boolean }[] };
/** The agents Forge can open, and the last one used in the project. */
export type AgentChoices = {
  agents: {
    id: string;
    name: string;
    /** it works inside the app, without a terminal */
    inside: boolean;
    installed: boolean;
    registered: boolean | null;
  }[];
  last: string | null;
};
/** A window of the system: whether it opened, and what to run by hand. */
export type Opened = { opened: boolean; command: string; agent: string };
