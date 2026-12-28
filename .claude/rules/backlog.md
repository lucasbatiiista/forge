# Backlog

Known work not done yet. Add items here instead of doing them on the side; remove them when done.

## Product docs (`forge-docs`)

- Update D188 and the Phase 0 spec to the current UI stack (Next static export, Motion, react-grid-layout).
- Record as decisions, then document in `reference/state.md` and `reference/config.md`: loose tasks and notes (`_general`, `_<area>`); tasks without a status (`column: ""`); the task, comment and board formats; notes (folders, file name as title, `.attachments/`, `.order.json`, trash in `local/`); the activity log (`activity/`, line format, kinds, 10-minute merge, kept forever); areas (`[areas]`, `area:` in `project.yaml`, `areas/<id>/`, the glossary term); `project.yaml` `description` and `repos`, `config.yaml` `sync`, `machine.toml` `[projects.<id>] folder`, `[repos]`, `[llm]`, `[areas] current`; `[user] name`, `[limits]`, `[ui.home]`, `[ui.tasks_widget]`, `[ui.projects] order`, `avatar.webp`; sync (`[sync]`, Forge-owned `.gitignore`, `local/sync.json`).
- Pulse and summary: `headline` and `## Summary` replace `next` and `## State`; no "next step"; open questions removed; the summary written by the AI model and saved with Undo, never typed by hand (amends D181/D189; also for `forge pulse submit`, the check-in flow and `/forge:leave`). The AI model setting (providers, key in the keychain or an env variable, never in a file; amends D13 for the drafting model only) and the summary's on-demand tools (git history only, never file contents).
- Statuses and limits: the `planned` status (D189); the optional WIP limit (`wip_enabled`; D184 says soft but always on); restoring an archived project goes to Paused; a project page instead of a drawer.
- Forge keeps its own open formats (markdown, documented JSON/YAML/TOML) and does not depend on other tools' formats.

## CLI

- `forge init`: asks the user's name (`[user] name`) and the machine's name (`[machine] name`, default hostname); offers sync at the end (FL-INIT-01).
- `forge sync`, `forge project pause|activate|archive`, `forge pulse submit`, `forge home --area`, `forge doctor`, on top of the core write functions.
- The folder dialog (`src/ui-server/pick-folder.ts`) has run only on WSL; macOS, Linux (zenity, kdialog) and native Windows have not.
- `forge ui` when a non-Forge program holds the port.

## Windows

- A command of the construction that leaves something running: Forge goes on, but it is not ended (it is out of the command's tree; a job object would hold it). After Forge is killed outright, an agent left running is not ended by the next turn.
- The suite runs on Windows only by hand, and some tests need what it does not have (links without Developer Mode, `/bin/sh`, a shebang). Add it to CI with those marked.
- The desktop app's engine updating itself in place (`applyUpdate` on the `forge.exe` beside the app).

## MCP (D194: everything through MCP)

- Not exposed yet: deleting and restoring tasks, comments and notes (needs an Undo story for chats); editing and deleting comments; moving, renaming and transferring notes and folders, creating folders; board statuses (add, rename, reorder, remove); a project's id, image, settings (description, repos, folder, sync level) and area; areas (create, edit, focus, remove); profile, machine name, Home layout, the Tasks widget's choices and project order; sync (status, run); the AI summary draft with the configured model; the update preferences. Add each with its tests.
- Codex and Gemini CLI registration follows their documented `mcp add` but has not run on a real install; Windows (agents installed as `.cmd`) has not run.
- `update_project` lets an agent move an archived project straight to active and does not apply the WIP-limit question; decide whether it follows the UI's rules (restore goes to Paused).
- Opening an agent: Claude Code and Antigravity ran the whole triage; OpenCode opened with the message and the server connected, but the local model it used did not answer in time. macOS, Windows and Linux desktops only have tests of the command built.
- Signing what an agent wrote outside intents (comments, activity) with the agent's name from `clientInfo`.

## AI model

- The general chat, on the choice in Settings → AI model (`llm/ask.ts`); choosing the agent's model there.
- Codex as the AI model ran only against a fake: it is not installed on this machine. Antigravity keeps the summary's conversation in its own list.
- A summary is written again past its validity even when nothing changed in the project.

## Install and update

- Windows: restart `forge ui` by itself after an update from the UI (no `execve` there; D206).
- The shortcut question in the install scripts and its check in `forge doctor` (D192); where the choice is stored.
- Modules in the install scripts (D171).
- The Windows binary and `install.ps1` have not run on a real Windows install yet; the release workflow has not run on GitHub yet.

## Features

- Changing the agent: Codex and Gemini CLI are offered when installed, and their terminals have not run; Antigravity's own terminal was opened on a conversation of the page but not used for a whole stage.
- The agent inside the page: permission buttons, for the stages that change files (`--permission-prompts host` alone did not send a request; try `--permission-prompt-tool stdio`); Codex has run there only against a stub model, never with an account and a real one (does it find Forge's tools through `tool_search`?); OpenCode inside the page (`opencode acp`; it allows everything by default, so a way to deny per run must be proved first), Gemini CLI (`gemini --acp`), Copilot CLI and Cursor; Sign in with ChatGPT, which OpenAI recommends over the app server's own sign-in; a list of what is running, across intents, terminals included (the panel shows one at a time; the others go on and show from their intent's page); the terminal in the page on Windows (Bun has no PTY there) and with Codex and Antigravity; Windows and macOS have not run. Starting, stopping and writing to it is deliberately not in MCP. Ask Anthropic about Claude Code inside another screen before announcing it (`forge-docs` vision §6.4).
- Software factory, the rest of milestone 1: an issue that already is the requirements (`submit_issue_as_prd`, `forge prd from-issue`).
- Spec: technical prototypes to settle a doubt of feasibility.
- Construction, not yet: work units by MR or PR (`mr`); units in parallel; Codex and Antigravity as builders; Exploration (stops after the triage); characterization tests before a Refactor in an area with few tests (D233: the mini-spec says it, and with no test at all the user reads the change); coverage and size limits; copying `.env` to the unit's folder; running the commands in a sandbox (they run with the user's permissions, on code agents wrote); removing the units' branches once merged; locking what runs the tests too (who builds could change the test script in `package.json`, and only the reviewers would see it). It ran for real only with Claude Code on Linux.
- Closing, not yet: an integration environment and e2e; comments on the final MRs; the self-review before an MR; promotion of knowledge and the retro, which will read the log. Repos, PRs and MRs through `gh` and `glab` ran only against stand-ins. The log is on the machine that built and nothing trims it.
- Review by another agent: it ran for real only with Claude Code; Antigravity and Codex as reviewers ran against stand-ins.
- Requirements and Spec in a repo: pushing the branch (with the merge modes); a repo whose remote changed leaves its intents pointing at the old key.
- Requirements and Spec: `forge open <i> prd|spec` (opens the file in the editor); a decision through the chat or the terminal says the version but not the text's hash (the page sends it), so a file changed by hand again, between reading and approving, could be approved unread.
- Areas: migrate the global `[limits]` into each area and drop `limits` from `/api/profile`.
- Files: "keep in the project" on a file of the implementation folder, and searching inside it; recent files on the Home; selecting several at once; emptying `local/trash/files` and what a stopped upload left in `local/uploads`; deleting through MCP.
- Notes: `[[note]]` links and backlinks; images in task descriptions, comments and the quick note, with the same window as the notes; make a new note in the Notes tab only when something is written, as in Files.
- An agent that uses the `forge` command in a shell, not MCP, signs as the terminal, so what it creates has no AI mark.
- Sync: the cross-machine claim.
- The Anthropic path of the summary tools has not run against the real API yet.
- Fonts: bundle a typeface as woff2 (the tokens name Inter and JetBrains Mono; system fonts are used today).
- Replace `text-white` in `ui/components/ui/button.tsx` with a token.

## Lint

- Review the ~90 `useExhaustiveDependencies` warnings one by one (add the dependency, use a ref, or a `biome-ignore` with the reason), then make the rule an error.
- The interaction a11y warnings: real buttons or keyboard handlers where it matters, `biome-ignore` with the reason for backdrops and drop zones; then make them errors.
- Turn on `useTailwindSortedClasses` (functions `cn`, `clsx`, `cva`) once it leaves nursery, in a formatting commit of its own.

## Tests

- `src/projects/activity.ts`: merge window and fields union, no merge across items or kinds, a broken line skipped, `readActivity` across machines and days with `before`, `activitySince`, status vs fields vs order-only task changes, a no-op note save not logged, a cross-scope move logged on both sides; `describe()` in `ui/activity.tsx`.
- `src/llm/llm.ts` against stub servers: Bearer key, refused key → `no-key`, Anthropic refusal → `bad-answer`, thinking blocks skipped, fallbacks only on the models that take them, key order (typed > env > keychain), the key never in a response, `chatJson` think blocks, wrapped JSON and timeouts, `cleanBaseUrl`; `chatJsonTools` (OpenAI: tool calls and results, the JSON-mode retry, the no-tools fallback, the call limit; Anthropic: the `tool_use` loop, all results in one message, `tool_choice: none` at the limit).
- `src/projects/summary.ts`: the data sent, empty answers, the tools (unknown task, note path checks, repo not cloned here).
- `src/update/update.ts`: `assetName`, release selection (drafts, prereleases, other packages' tags), the restart (needs a compiled binary), `updateStatus` (interval, forced check, failures cached) and `readUpdatePrefs`/`writeUpdatePrefs`; `src/ui-server/static.ts`: each view path, assets, the 404 page, no build → 503; a build smoke test in CI.
- `src/projects/notes.ts`: images (type and size refused, names checked on read, links rewritten on move at every depth), `reorderNotes` and `.order.json` on move/rename/transfer, `transferNote` across scopes with `.attachments/`, `recentNotes`, path checks, create refusing a taken name, stale save → 409, move/rename incl. case-only and folder into itself, delete and restore, accent-insensitive search, `notesSignature`.
- `src/projects/comments.ts`: add/edit/delete, empty text refused, restore with the same id, the folder removed with its last comment, counts in the board.
- `src/projects/tasks.ts`: create/update/delete, validation, `column: ""` kept and untouched by `writeColumns`, `no_status_at` clamped, column removal with `moveTo`, malformed files skipped, unknown column shown in the first; `applyFilter` in `ui/task-filter.tsx`.
- `src/projects/areas.ts`: defaults, clean list, ids from names and reserved ones, removal refused while it holds something, current falls back, loose scopes map to the right folder, focus fallback and ranges, `computeByArea` sums.
- `src/projects/settings.ts` (`repoKey` for scp/https/ssh remotes, validation before any write, other keys kept, `detectRepos` with the container layout); `src/profile/profile.ts` (sections kept, `cleanLayout`, `cleanProjectOrder`, machine name); `/api/profile`, `/api/avatar`, `/api/layout` validation; `readLimits` defaults and ranges.
- `createProject` / `updateProject` / `renameProject` (custom id and slug fallback, rename updates every reference, invalid or duplicate id refused with nothing left behind, stale, validation); `checkDescription`; `renderPulse` round trip, unknown keys and sections kept, `## Open questions` dropped.
- `src/ui-server/launch.ts`: `openCommand` per platform and the WSL order; `probeUi` (Forge, another app, nothing listening).
- Sync with two homes and a bare remote: levels, auto-sync, interval clamping, enabling on a remote with data, conflict and `keep`, a failure leaves no `.git`.
- The rich editor's markdown round trip (`happy-dom`): each fixture text unchanged by `getMarkdown()`, tables and checklists included.
- The Home widget derivations in `ui/home-widgets.tsx`; `/api/home/tasks`.
