---
paths:
  - "packages/core/src/**"
  - "shared/**"
---

# Architecture

## Processes

- **CLI** (`packages/core/src/cli.ts`): `forge`, `forge home [--json]`, `forge ui [--port n] [--no-open]`, `forge update [--check] [--json]`, `forge status`, `forge issues --project p [--search q]`, `forge start`, `forge continue`, `forge approve <i> triage|split`, `forge interview ask|answer`, `forge intent create|show|next|propose|split|relate|cancel|reopen` (`src/flow/cli.ts`). Output follows the D156 envelope (`schema`, `ok`, `data`, `error { code, message, hint }`); exit codes `0` ok, `1` validation, `2` usage, `3` environment.
- **MCP server** (`src/mcp/`): `forge mcp`, started by an agent over stdio for its session (see MCP below); `forge mcp install|uninstall|status [--json]` registers it with the agents found.
- **UI server** (`src/ui-server/server.ts`): `Bun.serve` on `127.0.0.1` while `forge ui` runs (no daemon). It serves `/api/*` and, from its `fetch` fallback, the page (`src/ui-server/static.ts`).
- `forge ui` first asks the port who is there (`GET /api/forge` → `{ app: "forge-ui", home, version }`, `src/ui-server/launch.ts`): a UI of the same Forge home is reused and opened; one of another home answers `PORT_IN_USE` (exit 3). The browser opens with `open` (macOS), `start` (Windows), `wslview` → `explorer.exe` → `cmd.exe` (WSL), `xdg-open` (Linux).
- **One write path per kind of data.** The core write functions (below) validate, write and log activity themselves; the API, the future CLI verbs and the MCP server call them, never write files directly.

## State

Everything lives in `~/.forge` (or `$FORGE_HOME`), in open formats (markdown with YAML frontmatter, YAML, TOML, JSONL), so any editor can read it and git can sync it. `local/` never leaves the machine.

| Path | Content |
|---|---|
| `config.toml` | Synced preferences: `[user] name`; `[ui.home] lg` (Home layout); `[ui.projects] order`; `[areas] list`; `[sync] auto`, `interval_minutes`; `[updates] check`, `interval_minutes`; `[limits]` (fallback for areas without their own focus) |
| `avatar.webp` | The user's photo |
| `projects/<id>/pulse.md` | The project's pulse: frontmatter (`name`, `status`, `headline`, `deadline`, `waiting_on`, `updated`, `machine`, unknown keys kept) and `## Summary` (markdown) |
| `projects/<id>/project.yaml` | `description` (required), `repos: [{ name, remote }]`, `area` |
| `projects/<id>/config.yaml` | `sync: full \| index \| none` (written only when not `full`) |
| `projects/<id>/image.webp` | The project image |
| `projects/<id>/tasks/` | One `<t…>.md` per task; `board.yaml`; `comments/<task>/<c…>.md` |
| `projects/<id>/notes/` | Notes as plain markdown in folders; `.attachments/` (images), `.order.json` (sibling order per folder) |
| `projects/<id>/work/<number>-<slug>/intent.yaml` | One intent of the software factory: origin, workflow profile, the state of each stage, decisions, last activity |
| `projects/<id>/work/<number>-<slug>/interview.yaml` | The rounds of questions asked in the intent, with their answers |
| `projects/<id>/activity/` | The activity log, one `<YYYY-MM-DD>-<machine slug>.jsonl` per day per machine |
| `tasks/`, `notes/`, `activity/` | Loose items (no project) of the first area (`_general`) |
| `areas/<id>/tasks\|notes\|activity/` | Loose items of other areas (`_<area>`) |
| `local/machine.toml` | This machine: `[machine] name`, `[llm]`, `[projects.<id>] folder`, `[repos] "<host/owner/repo>" = "<path>"`, `[areas] current` |
| `local/locks/` | Locks between processes while an intent is written |
| `local/trash/notes/<scope>/<stamp>/` | Deleted notes and folders (restorable) |
| `local/sync.json`, `local/update.json` | Last sync result; last update check |

Paths written to `machine.toml` use `~`. Files are written whole (YAML comments are not preserved); `profile.ts` replaces one TOML `[section]` and keeps the rest of the file as written.

## Core modules (`packages/core/src/`)

- **`projects/projects.ts`**: `createProject`, `updateProject`, `renameProject`. Ids match `ID_RE` (`^[a-z0-9][a-z0-9-]{0,63}$`), derived with `slugify(name)` when omitted. A patch carries the `mtime` read (409 `stale` when the file changed since), is validated with `parsePulse` before writing, and `updated`/`machine` are set by the core. Renaming moves the folder and updates `config.toml` order, `local/machine.toml`, the trash and sync's `.gitignore`.
- **`projects/pulse.ts`**: `parsePulse`, `renderPulse`. Rendering patches the file instead of regenerating it (unknown keys and `##` sections kept, strings double-quoted). Older files with `next` / `## State` are read as headline / summary and converted on their next save; `## Open questions` is dropped then. An active project needs only a name; waiting needs `waiting_on`. Statuses: `active`, `waiting`, `planned`, `paused`, `archived`.
- **`projects/tasks.ts`**: one file per task (frontmatter `title`, `column`, `order`, `priority`, `due`, `labels`, `created`, `updated`; the body is the description), so machines editing different tasks never conflict. `column: ""` is a task without a status (counts as open, never moved by column changes). `order` is fractional: a move rewrites only the moved task. `board.yaml`: `columns: [{ id, name?, category: todo | doing | done }]` and `no_status_at` (position of the No status group). A missing column name means the default name in the page's language. Removing a column with tasks needs `moveTo`.
- **`projects/comments.ts`**: one file per comment (`author` from `[user] name`, `machine`, `created`, `edited`; markdown body). Deleting a task keeps its comments, so Undo restores it whole.
- **`projects/notes.ts`**: the file name is the title; nothing else is stored. Paths are checked part by part (no `..`, no hidden names, none of `< > : " | ? * \`, no trailing dot, up to 8 levels). Save carries `base` (mtime read; 409 `stale`). Images (PNG, JPEG, WebP, GIF, up to 10 MB) go to `notes/.attachments/` and are linked relative to the note (`../.attachments/x.png`); moving a note rewrites its links. `transferNote` moves across scopes, copying referenced images and migrating `.order.json`. Delete goes to `local/trash`; restore brings it back. Search ignores accents and case.
- **`projects/settings.ts`**: description, repos (keyed `host/owner/repo` by `repoKey`), sync level, this machine's project folder and clone paths. Everything is validated before any write. `detectRepos` scans the folder two levels deep for `.git` and reads `origin`.
- **`projects/areas.ts`**: areas in `config.toml` (`{ id, name, color, icon, wip_enabled, wip, cooling_days, deadline_horizon_days }`); absent = one area `personal` with an empty name ("Personal"). Ids never change; an area that holds projects or loose items cannot be removed. A project's area is `area:` in `project.yaml` (missing or unknown = the first area). Loose scopes: `_general` (first area, stored at the home's root) and `_<area>` (`areas/<id>/`); `isLoose`/`looseRoot` resolve them. The current area is per machine.
- **`projects/index.ts`**: `loadHome` (the current area's projects), `computeByArea` (each area's projects with its own focus; "all" sums the WIP limits that are on). Signals: cooling, deadline passed, due soon, invalid pulse.
- **`projects/home.ts`**: `homeSignature` (pulses, tasks, notes, images, activity of every scope: what the SSE watches), the machine name (`[machine] name`, empty = hostname).
- **`projects/activity.ts`**: the activity log. Each event is one JSON line `{ at, machine, kind, ref?: { task, title, path, project, way }, from?, to?, fields?, n? }`; a machine writes only its own files, so sync never conflicts on them. Written by the core write functions (tasks, comments, notes, projects, settings, areas, the image route); `logActivity` never throws. `task.edited`, `note.edited` and `comment.edited` on the same item within 10 minutes rewrite the last line (`fields` united, `n` counts). Reordering alone and saves that change nothing are not logged. Kept forever.
- **`flow/`** (the software factory, D208; it imports from `projects/`, which only imports `flow/signature.ts` for the live updates):
  - `types.ts`: profiles, stages, the seven states (D200), `IntentFile`, `IntentView`; no node imports, so the page uses it too. `AVAILABLE` lists the stages this version runs.
  - `intents.ts`: `createIntent`, `cancelIntent`, `reopenIntent`, `startStage`, `proposeProfile`, `decide` (the only writers), `listIntents`, `listIntentsAcross`, `getIntent`, `findIntent` (without a project), `intentOfTask`, `intentHistory`. Every write takes an `Actor` (`{ via }`: `ui`, `cli` or the agent's name), re-reads the file under the lock, and replaces it by rename. Numbers are never reused (canceled intents stay). An intent needs the project's folder on this machine. A task has at most one active intent; the link is derived from the intent's `origin`, the task file knows nothing. A file that cannot be read becomes a view with `invalid`, never an error for the others. A reference is the number or `<number>-<slug>`; a number two machines used offline must be given in full.
  - `next.ts`: `nextStep` answers an agent with one action (`work`, `ask_the_user`, `stop`), its instructions, what to read and how to deliver. It marks a pending stage as running; a stage that waits for the user, a canceled intent and a stage this version does not run change nothing. Asking again is always safe.
  - `graph.ts` (no node imports, the page uses it too): phases, cycles, creation order, removing and merging the items of a list.
  - `rounds.ts`: `askQuestions`, `answerQuestions`, `readRounds`: rounds of questions in the intent's `interview.yaml`, each with the stage that asked. An answer through an agent leaves the stage running; one from the page or the CLI leaves it pending.
  - `split.ts`: large ideas (D210): `proposeSplit`, `decideOn` (every decision enters here), `setRelations`. A confirmation carries the list's `version` and all its items; the confirmed list is saved first and each child recorded as it is created, so confirming again after a crash creates only what is missing (a child is known by `parent` + `key`). `parent` and `depends_on` hold full folder names. A parent's children, phases, progress and "held" are computed when read (`withRelations` in `intents.ts`).
  - Titles (D213): `proposeProfile` replaces the automatic title (`isAutoTitle`: still what `titleFrom` makes of the idea); any other changes only with the user's decision.
  - A proposal never decides: `decide` takes the profile, the type and the title the user saw, from the page, the CLI or an agent that has the user's answer.
  - `agents.ts`: opening an agent. **One path**: a terminal only ever runs `forge continue <intent> --project p --agent a`, which starts the agent in the project's folder with a one-line message pointing to `next_step`. The terminal gets the path of a script in a private temp folder (it carries `PATH` and `FORGE_HOME`, and deletes itself), so no user text goes through a terminal's quoting. Agents: Claude Code, Codex, OpenCode, Antigravity; one without the `forge` MCP server is refused, one whose config cannot be read only warns. The last one per project is in `local/machine.toml` `[intents.agents]`; `[launcher] default = "custom"` with `command` replaces the system's terminal, and falls back to it when it fails. `openAgent` always returns the command to copy.
  - `live.ts`: the agent inside the page (D211), only in the UI server's process. One `claude -p` per turn with stream-json in and out, resuming the session saved in `local/agents/<project>/<ref>.json` (the conversation is the `.jsonl` beside it). Read-only tools, `--restricted`, and the `forge` server on the command line, so no registration is needed. `startLive` starts, goes on or queues a message; `stopLive` interrupts, then kills after a moment; `andGoOn` wraps **every** decision or answer route and lets the agent go on by itself (one turn per act, without the tools that decide). A route that lets the user decide something must go through it. `elsewhere` knows that a terminal took over by agent acts that were not there when our last turn ended (`seen`), never by comparing times: a machine's clock can step back. Agents end with the server (signals included) and the turn stays `running` in the file, shown as interrupted; what a killed or reloaded server left is ended when one starts (`endLeftovers`) or by the next turn, by pid and command line. `chooseFor` changes the intent's agent (D212, kept in `<ref>.agent`; `:terminal` when Claude Code works there): it stops one at work and, for the one inside, marks what others did as seen. `talkBefore` is what `next_step` hands to an agent that was not in the page's conversation. Tests use a fake `claude` on `PATH` (`test/live.test.ts`).
  - `terminal.ts`: the agent's own terminal inside the page (D215), only in the UI server's process: `forge continue …` (`continueCommand`) on Bun's pseudo-terminal (`Bun.spawn` with `terminal`), one per intent, four at most, never a free shell. It outlives the page: the last 512 KB are kept and a page that connects gets them first (`all`, with `first` when no page had it: only then the answers to what the agent asked the terminal are sent), then each piece (`data`, base64, since a piece can cut a character); the newest page to connect shows it and the older gets `taken`. Every call needs the terminal's random id. **Mutual exclusion:** opening it refuses while a turn runs, `startLive` refuses while it is open, and `chooseFor`, `openAgent` (a window) and canceling end it; when it ends by itself or by the user the choice goes back to the page's agent. Ending sends SIGHUP to its whole group, then SIGKILL; it ends with the server through `stopAllLive`. No pseudo-terminal on Windows (`canTerminal`, `ProjectError` `unsupported`): the page opens a window instead. Not in MCP on purpose. Tests: `test/terminal.test.ts`.
  - "May have stopped" (`isStalled`, 15 minutes running without a sign) is computed when read, never stored.
  - `issues.ts`: GitHub and GitLab issues, read with the user's `gh` and `glab` (`Bun.spawn` with a list of arguments, in a neutral folder, 25 s). Only `issue view`, `issue list` and `auth status` are ever run. `issue-link.ts` (no node imports, the page uses it too) tells the tool by the link's format; `fetchIssue` writes nothing: `startIntent` (what the API, the CLI and MCP call to create) reads the issue first and then creates, so a failure leaves no intent. The copy is `issue.md` next to `intent.yaml` (up to 100,000 characters). Failures are `ProjectError`s `tool-missing`, `not-logged-in`, `no-access` and `unavailable`, with `hint` = what to run (HTTP 424 and 502, CLI exit 3). Token variables of the environment are not passed for a server that is neither public nor one of the project's repos. Issue text is other people's: `next_step` marks it as material, and the page shows its images as links (`imagesAsLinks` in `RichEditor`), so nothing it names is loaded.
  - `lock.ts`: `withLock`, a file created exclusively with the pid; one of a dead process is taken over.
- **`projects/summary.ts`**: the AI summary (see AI model).
- **`profile/profile.ts`**: name, layout (`cleanLayout` accepts only `{ i, x, y, w, h }`), project order (ids, deduplicated, up to 1000), limits (`LIMIT_RANGE`, D184 defaults).
- **`llm/llm.ts`**, **`sync/sync.ts`**, **`update/update.ts`**: below.

## API

All under `/api`, JSON in the envelope. Project routes accept the loose scope ids (`_general`, `_<area>`) for tasks and notes.

| Route | Purpose |
|---|---|
| `GET /api/forge` | Identity: `{ app, home, version }` |
| `GET /api/home` | Home data (D190) |
| `GET /api/events` | SSE: Home data when anything changes; `event: config` when `config.toml`, the photo, `local/machine.toml` or `local/sync.json` change; `event: sync` while a sync runs |
| `GET\|POST /api/profile`, `GET\|PUT\|DELETE /api/avatar` | Name and limits; the photo (WebP under 512 KB; the page crops to a 256 px square) |
| `GET\|PUT /api/layout`, `GET\|PUT /api/project-order` | Home layout; project order |
| `GET\|PUT /api/machine` | Machine name (0–40 characters) |
| `GET\|POST /api/projects`, `PATCH /api/projects/:id`, `POST /api/projects/:id/rename` | List (archived included), create (`{ id?, name, status, deadline, description, area? }`), patch the pulse (`{ patch, mtime }`), rename the id |
| `GET\|PUT /api/projects/:id/settings`, `POST …/detect` | Description, repos, sync, folder |
| `GET\|POST /api/pick-folder` | Whether this system has a folder dialog; opens it and answers with the chosen path, or null (`src/ui-server/pick-folder.ts`: Explorer on Windows and WSL, Finder, zenity or kdialog; one at a time) |
| `GET\|PUT\|DELETE /api/projects/:id/image` | Project image (WebP under 512 KB) |
| `PUT /api/projects/:id/area` | Move a project to an area |
| `GET\|POST …/tasks`, `PATCH\|DELETE …/tasks/:task`, `PUT …/board` | Tasks and board (`looseAt` = `no_status_at`); POST takes an `id` only to restore (Undo) |
| `GET\|POST …/tasks/:task/comments`, `PATCH\|DELETE …/comments/:comment` | Comments; POST takes `id`/`created`/`author`/`machine` only to restore |
| `GET …/notes`, `GET\|POST\|PUT …/notes/file`, `POST …/notes/folder\|move\|delete\|restore`, `PUT …/notes/order`, `GET …/notes/search?q=`, `POST\|GET …/notes/image` | Notes |
| `POST /api/notes/transfer` | Move a note or folder across scopes |
| `GET …/activity?limit&before`, `GET /api/home/activity?limit` | Activity, newest first, with `since` (first logged event per scope) |
| `GET /api/home/tasks`, `GET /api/home/notes?limit` | Every board and the latest comments; recent notes across scopes |
| `GET\|POST …/intents`, `GET …/intents/:intent`, `POST …/intents/:intent/cancel\|reopen`, `GET /api/home/intents` | Intents of a project; one with its history; those of the current area's projects |
| `GET /api/projects/:id/issues?q=` | Open issues of the project's repos, 50 per repo, each with the intent that started from it; a repo that cannot be read has an `error`. Refused from another origin |
| `POST …/intents/:intent/decisions` | The user's answer (`{ what: "triage", profile, type, title }` or `{ what: "triage", verdict: "split" }`; `{ what: "split", version, items }` or `{ what: "split", verdict: "one" }`) |
| `POST …/intents/:intent/answers`, `PUT …/intents/:intent/relations` | Answers to the agent's questions; dependencies, order, parent, going on without waiting |
| `GET /api/projects/:id/agents`, `POST …/intents/:intent/open` | The agents Forge can open, whether each is installed (`installed`) and has the MCP server, the last used; opens one (`{ agent }`) in a terminal and returns the command. Refused from another origin |
| `GET\|POST\|PUT …/intents/:intent/agent` (`PUT` changes the agent), `POST …/agent/stop`, `GET …/agent/events` | The agent inside the page: its state, start or write to it, stop it, and an event stream (`all` first, then `change`). Refused from another origin or host; so are creating, deciding and answering, which may start one |
| `POST …/intents/:intent/terminal` (`{ agent, cols, rows }` → `{ id }`), `GET …/terminal/:id/events`, `POST …/terminal/:id/input\|size\|stop` | The terminal inside the page: open (or the one already open), its event stream (`all`, `data`, `taken`, `end`), typing, resizing, ending. Refused from another origin or host; an unknown id is a 404 |
| `GET\|PUT /api/areas`, `PUT /api/areas/current` | Areas (`{ areas, current, counts, colors, icons }`) |
| `POST /api/projects/:id/summary/draft` | AI summary draft |
| `GET\|PUT /api/llm`, `POST /api/llm/models`, `POST /api/llm/detect` | AI model setting |
| `GET /api/sync`, `POST /api/sync/enable\|run`, `PUT /api/sync/prefs` | Sync |
| `GET /api/update`, `POST /api/update/check\|install`, `PUT /api/update/prefs` | Update state (version, latest, last check, error, preferences); check now; install and restart (403 for another origin, 409 from source, 502 on failure); `{ check?, intervalMinutes? }` |

Errors map to status codes: `not-found` 404, `invalid` 400, `stale`/`exists`/`no-key`/`conflict` 409.

**SSE** polls `homeSignature` every second. The response must not be compressed or buffered (`Cache-Control: no-cache, no-transform`; Next dev has `compress: false`); a plain `curl` hides buffering, so test with a browser or `curl -H 'Accept-Encoding: gzip'`.

## MCP server (`mcp/`)

- **Everything is reachable through MCP** (D194): a feature adds its tools in `tools.ts` and its cases in `test/mcp.test.ts`, in the same change.
- `server.ts`: newline-delimited JSON-RPC 2.0 on stdin/stdout, no SDK. Methods: `initialize` (echoes a supported `protocolVersion` from `PROTOCOL_VERSIONS`, else the newest; `instructions` tell the agent where to start), `ping`, `tools/list`, `tools/call`; notifications get no reply; batches are answered as arrays. A tool's failure is a result with `isError` and `"<code>: <message>"`; an unknown method or tool is a JSON-RPC error. **stdout carries protocol messages only**: nothing on the `forge mcp` path may print to it.
- `tools.ts`: each tool calls the core functions directly (no `forge ui` needed), so writes are validated, logged in the activity log and shown in the UI through SSE. Results are one JSON text block. Tools see every area (`computeByArea(…, "all")`), never only the UI's current area, and accept the loose scopes. A project is given by id or name (ignoring case); an unknown one lists the known ids. A task status is a column id, a column name, a category or `""` (no status). `save_note` requires the `version` (mtime) `read_note` returned and maps `stale` to "read it again and merge", like the page's autosave. Schemas use plain types (no `["string", "null"]` unions, which some function-calling backends reject): an empty string clears. Annotations: `readOnlyHint` on reads, `destructiveHint` on whole replacements (`save_note`, `set_project_summary`). No deletions: a chat has no Undo.
- Tools: `overview`, `list_projects`, `get_project`, `list_areas`, `list_tasks`, `get_task`, `get_activity`, `list_notes`, `read_note`, `search_notes`; `create_task`, `update_task`, `add_comment`, `create_note`, `save_note`, `create_project`, `update_project`, `set_project_summary`; `list_intents`, `get_intent`, `list_issues`, `create_intent`, `next_step`, `ask_questions`, `answer_questions`, `propose_split`, `set_intent_relations`, `propose_profile`, `record_decision`, `cancel_intent`, `reopen_intent`; `check_update`, `install_update`. Comments are signed with `[user] name` and the machine. What an agent does to an intent is signed with its name from `initialize`'s `clientInfo` (`Session` in `server.ts`, passed to every tool's `run`); no tool takes it as an argument.
- `install.ts`: each agent's own CLI registers the server at user scope with `serverCommand()` (the compiled binary's absolute path + `mcp`; from source, bun + `cli.ts`) and `FORGE_HOME` when set; an existing registration is removed first, so `install` is idempotent. Claude Code `claude mcp add -s user` (`~/.claude.json`), Codex `codex mcp add` (`~/.codex/config.toml`), Gemini CLI `gemini mcp add -s user` (`~/.gemini/settings.json`), OpenCode `opencode mcp add --global` (`~/.config/opencode/opencode.json`, `mcp.servers`; removal edits the file, OpenCode has no remove command), Antigravity `agy mcp add` (flags before the name; `~/.gemini/config/mcp_config.json`). Status reads those files. A failed agent gets its manual step; the others still register. `forge update` runs the new binary's `mcp install` after replacing itself (`FORGE_NO_MCP=1` skips it).

## AI model (`llm/llm.ts`)

- Setting per machine in `local/machine.toml` `[llm] provider, base_url, model, api_key_env` (no provider = local). Presets in `PROVIDERS`: Local, OpenAI, Anthropic, Gemini, OpenRouter, Other (OpenAI-compatible).
- Two adapters: the OpenAI chat API (`/models`, `/chat/completions`, Bearer key; temperature only for local servers) and the Anthropic Messages API through `@anthropic-ai/sdk` (`beta.messages.create`, `output_config.effort: "low"`, server-side `fallbacks: "default"` on the models that take it; a refusal is `bad-answer`).
- **The API key is never written to a file and never returned.** It goes to the OS keychain (`Bun.secrets`, service `forge`, name `llm-<provider>`) or is read from an environment variable; a key typed in the page is used for that request only. Order: typed > env > keychain. Anthropic also accepts an `ant auth login` profile.
- `chatJson` returns one JSON object (`<think>` stripped, outer `{…}` taken). `chatJsonTools` adds read-only tools, both adapters: at most 6 calls, each result cut at 6000 characters; Anthropic answers with `tool_choice: none` once the calls run out; on the OpenAI API JSON mode is off while tools are offered, so a prose answer gets one more request in JSON mode; a 400 mentioning tools on the first request falls back to `chatJson`. Timeout 4 minutes.
- **Summary** (`projects/summary.ts`, prompt in `src/prompts/summary.md`, imported as text so the binary embeds it, `{{language}}` filled in): sends the project (name, description, status, waiting on, deadline), open and recently done tasks (status and category, priority, due, labels, checklist, first 300 characters of the description, comment count) and an index (activity counts, note paths with dates, repos with clone state and last commit). The previous summary is not sent. Tools: `read_activity`, `read_task` (description and comments), `read_note`, `search_notes`, `repo_log` (`git log --name-status` on this machine's clone, 10 s timeout, never file contents). Returns `{ headline, summary, model, openTasks, used }`. Qwen 3 models get `/no_think`.

## Sync (`sync/sync.ts`)

- `~/.forge` becomes a git repository (branch `main`, remote `origin`). Run: commit "forge sync (<machine>)" → `pull --rebase` → push. A conflict aborts the rebase (the local commit stays) and answers 409 `conflict` with `files`; `keep: "mine" | "theirs"` retries with `-X theirs` / `-X ours`.
- Forge writes `.gitignore` on every sync: `local/` never goes; `none` projects are ignored whole; `index` projects send only `pulse.md`; the index is rebuilt so a lowered level stops tracking.
- Enabling on a remote with data merges with `--allow-unrelated-histories`; any failure removes the new `.git`.
- git runs with `GIT_TERMINAL_PROMPT=0` and SSH `BatchMode`; credentials are the user's own git setup, never asked for or stored; https credentials are masked in results.
- Auto-sync (`startAutoSync`, in the UI server): ~10 s after local changes and every `interval_minutes` (1–120, default 10); one lock shared with manual runs; pauses on a conflict until it is resolved.

## Updates (`update/update.ts`)

- Releases are GitHub Releases of the code repository tagged `core-v<version>`, with `forge-linux-x64`, `forge-linux-arm64`, `forge-darwin-x64`, `forge-darwin-arm64`, `forge-windows-x64.exe` and `SHA256SUMS` (`assetName` maps the platform).
- `forge update` takes the newest non-draft, non-prerelease `core-v*` release, downloads this platform's binary, checks the SHA-256, and replaces `process.execPath` by writing a temporary file next to it and renaming it (on Windows the running `.exe` is renamed to `.old` first). `--check` only reports. From source (`FORGE_COMPILED` unset) it answers `FROM_SOURCE` with the git steps.
- `applyUpdate()` is the whole update (newest release, binary, `mcp install`), one at a time, shared by the CLI, the API and MCP. `POST /api/update/install` answers `restarting`, then stops auto-sync, waits for a running sync, closes the server and `execve`s the new binary with `ui --port <port> --no-open` (`restartUi`: same pid, terminal and port). Windows has no exec: `restarting: false`, the dev restarts it (D206).
- A private repository is reached with `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`; the signed-storage redirect is followed without the token.
- `updateStatus(home, force)` (for the API): asks GitHub when forced ("Check now", also from source), or when `[updates] check` is on, the binary is compiled and the last check is older than `interval_minutes` (one of 30, 60, 360, 720, 1440 (default), 10080). The result, failures included, is kept in `local/update.json`. Never throws.
- `FORGE_RELEASE_REPO` and `FORGE_RELEASE_API` override the repository and the API base (tests).
