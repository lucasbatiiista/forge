/* Written from the engine's catalogue (crates/forge-engine/tests/types.rs): change it there. */
import type {
  Activity,
  ActivityEvent,
  AgentChoices,
  AiModel,
  Area,
  Areas,
  Board,
  BuildView,
  ChosenModel,
  ClearDone,
  ClearPreview,
  CodeFolder,
  Comment,
  DataFolder,
  DataTarget,
  Deleted,
  DetectedRepo,
  DocRead,
  FlowEvent,
  HomeData,
  HomeNotes,
  HomeTasks,
  IntentPage,
  IntentView,
  IssueRepo,
  Layout,
  LiveView,
  Machine,
  Machines,
  Note,
  NoteHit,
  NoteList,
  Opened,
  Order,
  Profile,
  Program,
  ProjectFiles,
  ProjectList,
  ProjectSettings,
  Registration,
  RemoteMachine,
  Resume,
  ReviewSettings,
  Served,
  Setup,
  SummaryState,
  SyncStatus,
  Task,
  TaskWidget,
  Trashed,
  UpdateStatus,
  Validity,
  Written,
} from "./answers";

export interface Actions {
  /** What changes */
  "home.watch": { input: Record<string, never>; gives: null };
  /** The Home */
  "home.get": { input: Record<string, never>; gives: HomeData };
  /** Every task */
  "home.tasks": { input: Record<string, never>; gives: HomeTasks };
  /** Recent notes */
  "home.notes": { input: { limit?: number }; gives: HomeNotes };
  /** Activity everywhere */
  "home.activity": { input: { limit?: number }; gives: Activity };
  /** List projects */
  "project.list": { input: Record<string, never>; gives: ProjectList };
  /** Create a project */
  "project.create": { input: { name: string; description: string; status?: "active" | "planned"; deadline?: string; area?: string; id?: string }; gives: { id: string } };
  /** Change a project */
  "project.update": { input: { project: string; name?: string; status?: "active" | "waiting" | "planned" | "paused" | "archived"; waitingOn?: string | null; deadline?: string | null; headline?: string; summary?: string; mtime?: number }; gives: { mtime: number } };
  /** Change a project's id */
  "project.rename-id": { input: { project: string; id: string }; gives: { id: string } };
  /** Move a project to an area */
  "project.set-area": { input: { project: string; area: string }; gives: string };
  /** Order the projects */
  "project.order": { input: { order: string[] }; gives: { order: string[] } };
  /** A project's settings */
  "project.settings": { input: { project: string }; gives: ProjectSettings };
  /** Change a project's settings */
  "project.save-settings": { input: { project: string; description?: string; repos?: ({ name?: string; remote?: string; key?: string; path?: string | null })[]; folder?: string | null; sync?: "full" | "index" | "none"; documents?: { repo: string; path?: string } | null; summaryTtl?: number | null; review?: { spec?: boolean | null; requirements?: boolean | null; code?: boolean | null; agent?: string | null } }; gives: ProjectSettings };
  /** Find the repos of a folder */
  "project.detect-repos": { input: { project: string; folder: string }; gives: { repos: DetectedRepo[] } };
  /** A project's activity */
  "project.activity": { input: { project: string; limit?: number; before?: string }; gives: { events: ActivityEvent[]; since: string | null } };
  /** Change a project's image */
  "project.set-image": { input: { project: string; source?: string }; gives: Record<string, never> };
  /** Remove a project's image */
  "project.remove-image": { input: { project: string }; gives: Record<string, never> };
  /** A project's image */
  "project.image": { input: { project: string }; gives: Served };
  /** List areas */
  "area.list": { input: Record<string, never>; gives: Areas };
  /** Change the areas */
  "area.save": { input: { areas: ({ id?: string; name: string; color?: "blue" | "green" | "amber" | "violet" | "rose" | "teal" | "orange" | "slate"; icon?: "user" | "briefcase" | "graduation-cap" | "heart" | "house" | "rocket" | "book" | "dumbbell" | "palette" | "users"; focus?: { wipEnabled?: boolean; wipLimit?: number; coolingDays?: number; deadlineHorizonDays?: number } })[] }; gives: { areas: Area[] } };
  /** Choose the current area */
  "area.choose": { input: { area: string }; gives: string };
  /** The board */
  "task.list": { input: { project: string }; gives: Board };
  /** Create a task */
  "task.create": { input: { project: string; title?: string; body?: string; column?: string; priority?: "high" | "medium" | "low" | null; due?: string | null; labels?: string[]; order?: number }; gives: Task };
  /** Change a task */
  "task.update": { input: { project: string; task: string; title?: string; body?: string; column?: string; priority?: "high" | "medium" | "low" | null; due?: string | null; labels?: string[]; order?: number; baseBody?: string }; gives: Task };
  /** Delete a task */
  "task.delete": { input: { project: string; task: string }; gives: { trash: string } };
  /** Restore a task */
  "task.restore": { input: { project: string; trash: string }; gives: { task: string } };
  /** Change the statuses */
  "task.statuses": { input: { project: string; columns: ({ id: string; name?: string | null; category?: "todo" | "doing" | "done" })[]; moveTo?: string; looseAt?: number }; gives: Board };
  /** A task's comments */
  "comment.list": { input: { project: string; task: string }; gives: Comment[] };
  /** Comment on a task */
  "comment.add": { input: { project: string; task: string; body: string }; gives: Comment };
  /** Edit a comment */
  "comment.edit": { input: { project: string; task: string; comment: string; body: string }; gives: Comment };
  /** Delete a comment */
  "comment.delete": { input: { project: string; task: string; comment: string }; gives: { trash: string } };
  /** Restore a comment */
  "comment.restore": { input: { project: string; trash: string }; gives: { task: string; comment: string } };
  /** What can be restored */
  "trash.list": { input: { project: string }; gives: Deleted[] };
  /** List notes */
  "note.list": { input: { project: string }; gives: NoteList };
  /** Read a note */
  "note.get": { input: { project: string; path: string }; gives: Note };
  /** Search notes */
  "note.search": { input: { project: string; query: string }; gives: { hits: NoteHit[] } };
  /** Create a note */
  "note.create": { input: { project: string; path: string; body?: string; title?: string }; gives: Note };
  /** Save a note */
  "note.save": { input: { project: string; path: string; body: string; base?: number }; gives: { path: string; mtime: number } };
  /** Create a folder of notes */
  "note.folder": { input: { project: string; path: string }; gives: { path: string } };
  /** Move or rename a note */
  "note.move": { input: { project: string; from: string; to: string; title?: string; order?: string[] }; gives: { path: string } };
  /** Move a note to another project */
  "note.transfer": { input: { fromProject: string; from: string; toProject: string; to: string; order?: string[] }; gives: { path: string } };
  /** Order notes */
  "note.order": { input: { project: string; dir?: string; order: string[] }; gives: { order: Order } };
  /** Delete a note */
  "note.delete": { input: { project: string; path: string }; gives: Trashed };
  /** Restore a note */
  "note.restore": { input: { project: string; trash: string; path: string }; gives: { path: string } };
  /** Put an image with the notes */
  "note.add-image": { input: { project: string; note?: string; source?: string; type?: string }; gives: { name: string; path: string } };
  /** An image of the notes */
  "note.image": { input: { project: string; name: string }; gives: Served };
  /** A project's files */
  "file.list": { input: { project: string }; gives: ProjectFiles };
  /** Every project's files */
  "file.all": { input: Record<string, never>; gives: Record<string, ProjectFiles> };
  /** The implementation folder */
  "file.code": { input: { project: string; dir?: string }; gives: CodeFolder };
  /** Save a file with a project */
  "file.add": { input: { project: string; source?: string; folder?: string; name?: string; size?: number }; gives: { path: string; size: number } };
  /** A file's bytes */
  "file.read": { input: { project: string; path: string; range?: string; download?: boolean; lasting?: boolean }; gives: Served };
  /** Create a folder for files */
  "file.folder": { input: { project: string; path: string }; gives: { path: string } };
  /** Move or rename a file */
  "file.move": { input: { project: string; from: string; to: string; order?: string[] }; gives: { path: string } };
  /** Move a file to another project */
  "file.transfer": { input: { fromProject: string; from: string; toProject: string; to: string; order?: string[] }; gives: { path: string } };
  /** Order files */
  "file.order": { input: { project: string; dir?: string; order: string[] }; gives: { order: Order } };
  /** Delete a saved file */
  "file.delete": { input: { project: string; path: string }; gives: Trashed };
  /** Restore a saved file */
  "file.restore": { input: { project: string; trash: string; path: string }; gives: { path: string } };
  /** Show it on the screen */
  "file.reveal": { input: { project: string; path?: string }; gives: { path: string } };
  /** Where you left off */
  "home.resume": { input: Record<string, never>; gives: Resume };
  /** The intents */
  "intent.list": { input: { project?: string }; gives: IntentView[] };
  /** An intent */
  "intent.get": { input: { intent: string; project?: string }; gives: IntentPage };
  /** Start an intent */
  "intent.create": { input: { project: string; task?: string; title?: string; idea?: string; issue?: string; parent?: string; depends_on?: string[]; profile?: "bugfix" | "express" | "refactor" | "feature" | "exploration"; type?: "feat" | "fix" | "refactor" | "perf" | "docs" | "test" | "build" | "chore" }; gives: { intent: IntentView; existing: boolean } };
  /** Decide */
  "intent.decide": { input: { intent: string; project?: string; what: "triage" | "split" | "prd" | "level" | "spec" | "plan"; verdict?: "approved" | "split" | "one" | "changes"; profile?: "bugfix" | "express" | "refactor" | "feature" | "exploration"; type?: "feat" | "fix" | "refactor" | "perf" | "docs" | "test" | "build" | "chore"; title?: string; version?: number; level?: "all" | "impact" | "auto"; units?: ({ key: string; title: string; description: string; criteria?: string[]; repos?: string[]; depends_on?: string[] })[]; items?: ({ key: string; title: string; description: string; profile: "bugfix" | "express" | "refactor" | "feature" | "exploration"; type: "feat" | "fix" | "refactor" | "perf" | "docs" | "test" | "build" | "chore"; reason: string; depends_on?: string[] })[]; comment?: string; repos?: ({ name: string; folder: string; host?: "github" | "gitlab" | null })[]; hash?: string }; gives: IntentView };
  /** Answer the questions */
  "intent.answer": { input: { intent: string; project?: string; answers?: ({ id: string; answer?: string; recommended?: boolean; out_of_scope?: boolean; unspecified?: boolean })[]; all_recommended?: boolean; comment?: string }; gives: IntentView };
  /** Relate intents */
  "intent.relate": { input: { intent: string; project?: string; depends_on?: string[]; order?: number | null; parent?: string | null; release?: boolean }; gives: IntentView };
  /** Reopen an intent */
  "intent.reopen": { input: { intent: string; project?: string }; gives: IntentView };
  /** Restore an intent */
  "intent.restore": { input: { project: string; trash: string }; gives: { refs: string[] } };
  /** Read a document */
  "intent.document": { input: { intent: string; project?: string; document: "requirements" | "spec"; version?: number; compare?: number }; gives: DocRead };
  /** Send a document */
  "intent.submit": { input: { intent: string; project?: string; document: "requirements" | "spec"; text: string; base: number; note?: string; requirements?: number; repos?: string[] }; gives: IntentView };
  /** Open issues */
  "issue.list": { input: { project: string; query?: string }; gives: IssueRepo[] };
  /** Who reviews */
  "review.settings": { input: Record<string, never>; gives: ReviewSettings };
  /** Change who reviews */
  "review.configure": { input: { spec?: boolean | null; requirements?: boolean | null; code?: boolean | null; agent?: string | null }; gives: ReviewSettings };
  /** Cancel an intent */
  "intent.cancel": { input: { intent: string; project?: string }; gives: IntentView };
  /** Delete an intent */
  "intent.delete": { input: { intent: string; project?: string }; gives: { trash: string; refs: string[] } };
  /** Open the agent in a window */
  "intent.open": { input: { intent: string; project?: string; agent: string }; gives: Opened };
  /** Agents to work with */
  "agent.choices": { input: { project: string }; gives: AgentChoices };
  /** The conversation's state */
  "conversation.get": { input: { intent: string; project?: string }; gives: LiveView };
  /** Follow the conversation */
  "conversation.watch": { input: { intent: string; project?: string }; gives: null };
  /** Start the agent, or write to it */
  "conversation.write": { input: { intent: string; project?: string; agent?: string; message?: string; force?: boolean }; gives: LiveView };
  /** Stop the agent */
  "conversation.stop": { input: { intent: string; project?: string }; gives: LiveView };
  /** Change the agent */
  "conversation.choose": { input: { intent: string; project?: string; agent: string }; gives: LiveView };
  /** Have another agent review */
  "review.run": { input: { intent: string; project?: string; document: "requirements" | "spec" }; gives: LiveView };
  /** Open the agent's terminal */
  "terminal.open": { input: { intent: string; project?: string; agent: string; cols?: number; rows?: number }; gives: { id: string } };
  /** Follow the terminal */
  "terminal.watch": { input: { terminal: string }; gives: null };
  /** Type in the terminal */
  "terminal.type": { input: { terminal: string; data: string }; gives: null };
  /** Size the terminal */
  "terminal.size": { input: { terminal: string; cols: number; rows: number }; gives: null };
  /** End the terminal */
  "terminal.stop": { input: { terminal: string }; gives: null };
  /** The construction */
  "construction.get": { input: { intent: string; project?: string }; gives: BuildView };
  /** Try other repos */
  "construction.look": { input: { intent: string; project?: string; repos?: ({ name: string; folder: string; host?: "github" | "gitlab" | null })[] }; gives: BuildView };
  /** Start the construction */
  "construction.start": { input: { intent: string; project?: string; mode?: "auto" | "review"; commands?: unknown; text?: string; repos?: ({ name: string; folder: string; host?: "github" | "gitlab" | null })[]; files?: boolean; accept?: boolean }; gives: IntentView };
  /** Decide on a work unit */
  "construction.decide": { input: { intent: string; project?: string; unit: string; verdict?: "approved" | "changes"; head?: string | null; comment?: string }; gives: IntentView };
  /** Say how the whole is */
  "construction.evaluate": { input: { intent: string; project?: string; criteria: ({ id: string; ok: boolean; note?: string })[]; head?: string | null }; gives: IntentView };
  /** Merge into the main branch */
  "construction.merge": { input: { intent: string; project?: string; modes?: unknown; push?: boolean; confirm?: unknown }; gives: IntentView };
  /** Look at the merge requests again */
  "construction.refresh": { input: { intent: string; project?: string }; gives: IntentView };
  /** Change how it goes on */
  "construction.mode": { input: { intent: string; project?: string; mode: "auto" | "review" }; gives: IntentView };
  /** Stop the construction */
  "construction.stop": { input: { intent: string; project?: string }; gives: IntentView };
  /** What was built */
  "construction.diff": { input: { intent: string; project?: string; unit?: string }; gives: { head: string; text: string; cut: boolean } };
  /** What happened */
  "construction.log": { input: { intent: string; project?: string; after?: number; unit?: string }; gives: FlowEvent[] };
  /** The log as a file */
  "construction.record": { input: { intent: string; project?: string }; gives: Served };
  /** The user */
  "profile.get": { input: Record<string, never>; gives: Profile };
  /** Change the user's name or limits */
  "profile.save": { input: { name?: string; limits?: { wipEnabled?: boolean; wipLimit?: number; coolingDays?: number; deadlineHorizonDays?: number } }; gives: Profile };
  /** Change the user's photo */
  "profile.set-photo": { input: { source?: string }; gives: Profile };
  /** Remove the user's photo */
  "profile.remove-photo": { input: Record<string, never>; gives: Profile };
  /** The user's photo */
  "profile.photo": { input: Record<string, never>; gives: Served };
  /** This machine */
  "machine.get": { input: Record<string, never>; gives: Machine };
  /** Change this machine */
  "machine.save": { input: { name?: string; closeToTray?: boolean }; gives: Machine };
  /** The folder of the data */
  "data.folder": { input: Record<string, never>; gives: DataFolder };
  /** Open the folder of the data */
  "data.open": { input: Record<string, never>; gives: { path: string } };
  /** What a new folder for the data would be */
  "data.check": { input: { path: string }; gives: DataTarget };
  /** Move the data to another folder */
  "data.move": { input: { path: string; useExisting?: boolean }; gives: DataTarget };
  /** What can be cleared */
  "data.clear-preview": { input: Record<string, never>; gives: ClearPreview };
  /** Clear the user's data or settings */
  "data.clear": { input: { parts: string[]; confirm: string; loseUnsaved?: boolean }; gives: ClearDone };
  /** The Home's layout */
  "home.layout": { input: Record<string, never>; gives: { layout: Layout | null } };
  /** Save the Home's layout */
  "home.save-layout": { input: { layout: unknown }; gives: { layout: Layout } };
  /** The Home's Tasks widget */
  "home.tasks-widget": { input: Record<string, never>; gives: TaskWidget };
  /** Change the Home's Tasks widget */
  "home.save-tasks-widget": { input: { choices: unknown }; gives: TaskWidget };
  /** How long a summary holds */
  "summary.validity": { input: Record<string, never>; gives: Validity };
  /** Set how long a summary holds */
  "summary.set-validity": { input: { minutes: number }; gives: Validity };
  /** Whether there is a folder dialog */
  "folder.can-pick": { input: Record<string, never>; gives: { available: boolean } };
  /** Choose a folder */
  "folder.pick": { input: { title?: string; start?: string }; gives: { path: string | null } };
  /** The AI model */
  "model.get": { input: Record<string, never>; gives: AiModel };
  /** Choose the AI model */
  "model.save": { input: { provider: "agent" | "local" | "openai" | "anthropic" | "gemini" | "openrouter" | "custom"; agent?: string; baseUrl?: string; model?: string; keyEnv?: string; apiKey?: string; clearKey?: boolean }; gives: ChosenModel };
  /** The models of a server */
  "model.list": { input: { provider: "agent" | "local" | "openai" | "anthropic" | "gemini" | "openrouter" | "custom"; baseUrl?: string; keyEnv?: string; apiKey?: string }; gives: { models: string[] } };
  /** Find local models */
  "model.detect": { input: Record<string, never>; gives: { servers: { name: string; baseUrl: string; models: string[] }[] } };
  /** Write a project's summary */
  "summary.write": { input: { project: string; lang?: "en" | "pt" }; gives: Written };
  /** Write a summary past its validity */
  "summary.refresh": { input: { project: string; lang?: "en" | "pt" }; gives: SummaryState };
  /** The programs Forge can use */
  "program.list": { input: { again?: boolean }; gives: Program[] };
  /** The agents and Forge */
  "agent.list": { input: Record<string, never>; gives: Registration[] };
  /** Give Forge to the agents */
  "agent.register": { input: { agents?: string[] }; gives: Registration[] };
  /** Take Forge out of the agents */
  "agent.unregister": { input: { agents?: string[] }; gives: Registration[] };
  /** The computers of the user */
  "machines.list": { input: Record<string, never>; gives: Machines };
  /** Whether the Forge of a computer answers */
  "machines.check": { input: { machine: string }; gives: { version: string; home: string } };
  /** Add a computer */
  "machines.add": { input: { target: string; name?: string; unchecked?: boolean; via?: string[] }; gives: RemoteMachine };
  /** Change what a computer is called */
  "machines.rename": { input: { machine: string; name: string }; gives: RemoteMachine };
  /** Take a computer out of the list */
  "machines.remove": { input: { machine: string }; gives: RemoteMachine };
  /** Choose Windows or WSL */
  "machines.here": { input: { wsl?: string }; gives: Machines };
  /** What of Forge is here */
  "setup.get": { input: Record<string, never>; gives: Setup };
  /** Choose what of Forge is here */
  "setup.save": { input: { app?: boolean; terminal?: boolean }; gives: Setup };
  /** How the sync is */
  "sync.status": { input: Record<string, never>; gives: SyncStatus };
  /** Turn the sync on */
  "sync.enable": { input: { remote: string }; gives: SyncStatus };
  /** Sync now */
  "sync.run": { input: { keep?: "mine" | "theirs" }; gives: SyncStatus & { sent: boolean; received: boolean } };
  /** Change when it syncs */
  "sync.save-preferences": { input: { auto?: boolean; intervalMinutes?: number }; gives: { auto: boolean; intervalMinutes: number } };
  /** Forge's version */
  "update.status": { input: Record<string, never>; gives: UpdateStatus };
  /** Check for a Forge update */
  "update.check": { input: Record<string, never>; gives: UpdateStatus };
  /** Install the newest Forge */
  "update.install": { input: Record<string, never>; gives: { current: string; latest: string; newer: boolean; page: string; updated: boolean } };
  /** Change when it looks for updates */
  "update.save-preferences": { input: { check?: boolean; intervalMinutes?: number }; gives: { check: boolean; intervalMinutes: number } };
}

/** Which catalogue this is: an engine that has another one is of another build. */
export const CATALOGUE = "800937403095a919";
