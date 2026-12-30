# Backlog

Known work not done yet. Add items here instead of doing them on the side; remove them when done.

## Entries

- `forge init`: asks the user's name (`[user] name`) and the machine's name (`[machine] name`, default hostname); offers sync at the end (FL-INIT-01).
- `forge doctor`; `forge pulse submit` and the exit ritual (D183).
- The titles and field texts of actions are in English in the terminal's forms, also in Portuguese.
- The folder dialog has run only on Windows and WSL; macOS and Linux (zenity, kdialog) have not.
- The app on Linux and macOS is written and built by CI, never tried by hand; nor are their shortcuts, the window's bar and the update there. No program is signed.
- Removing Forge while the app is in the tray leaves that window running until it is quit; the engine could ask it to end.
- A command that leaves something running on Windows: Forge goes on, but it is not ended (a job object would hold it).
- Codex and Gemini CLI registration follows their documented `mcp add` but has not run on a real install.
- `update_project` lets an agent move an archived project straight to active and does not apply the WIP-limit question; decide whether it follows the app's rules (restore goes to Paused).
- Opening an agent in a window: Claude Code and Antigravity ran the whole triage; macOS and Linux desktops only have tests of the command built.
- The terminal's screen of intents: a review and its findings, a criterion marked wrong, a stuck unit or closing, merging through an MR or PR, starting from an issue, changing the agent and creating a repo have no test; it only says that a project's folder is missing (the app has a form there).
- A document that is refused answers with one message, in English and with codes (`PRD_MISPLACED`): send the kind and the place of each problem, so the app and the terminal say it in the user's language.

## AI model

- The general chat, on the choice in Settings → AI model (`llm/ask.ts`); choosing the agent's model there.
- Codex as the AI model ran only against a fake: it is not installed on this machine. Antigravity keeps the summary's conversation in its own list.
- A summary is written again past its validity even when nothing changed in the project.

## Install and update

- Modules in the setup (D171).
- The release workflow has not run on GitHub yet, and no update from one installed version to another has run on a real release.

## Sync

- A second machine cannot turn sync on when the first has a project at the level "only the summary" or "nothing": both write `.gitignore`, and git finds a conflict.
- Levels are kept in each project's `config.yaml`, which such a project does not send: two machines with different levels write each other's `.gitignore` again.
- "Keep this machine's" and "Keep the other's" do not settle a file changed on one side and deleted on the other.

## Features

- Changing the agent: Codex and Gemini CLI are offered when installed, and their terminals have not run; Antigravity's own terminal was opened on a conversation of the page but not used for a whole stage.
- The agent inside the page: permission buttons, for the stages that change files (`--permission-prompts host` alone did not send a request; try `--permission-prompt-tool stdio`); Codex has run there only against a stub model, never with an account and a real one (does it find Forge's tools through `tool_search`?); OpenCode inside the page (`opencode acp`; it allows everything by default, so a way to deny per run must be proved first), Gemini CLI (`gemini --acp`), Copilot CLI and Cursor; Sign in with ChatGPT, which OpenAI recommends over the app server's own sign-in; a list of what is running, across intents, terminals included (the panel shows one at a time; the others go on and show from their intent's page); the terminal in the page with Codex and Antigravity; macOS has not run. Starting, stopping and writing to it is deliberately not for agents. Ask Anthropic about Claude Code inside another screen before announcing it (`forge-docs` vision §6.4).
- Software factory, the rest of milestone 1: an issue that already is the requirements (`submit_issue_as_prd`, `forge prd from-issue`).
- Spec: technical prototypes to settle a doubt of feasibility.
- Construction, not yet: work units by MR or PR (`mr`); units in parallel; Codex and Antigravity as builders; Exploration (stops after the triage); characterization tests before a Refactor in an area with few tests (D233: the mini-spec says it, and with no test at all the user reads the change); coverage and size limits; copying `.env` to the unit's folder; running the commands in a sandbox (they run with the user's permissions, on code agents wrote); removing the units' branches once merged; locking what runs the tests too (who builds could change the test script in `package.json`, and only the reviewers would see it). It ran for real only with Claude Code on Linux.
- With `~/.forge` behind a link, what an agent reads and writes shows with its whole path, not from the unit's folder.
- An agent that changes nothing the first time spends one of its three attempts, against what `architecture.md` says (`build_unit.rs`): decide which one changes.
- Closing, not yet: an integration environment and e2e; comments on the final MRs; the self-review before an MR; promotion of knowledge and the retro, which will read the log. Repos, PRs and MRs through `gh` and `glab` ran only against stand-ins. The log is on the machine that built and nothing trims it.
- Review by another agent: it ran for real only with Claude Code; Antigravity and Codex as reviewers ran against stand-ins.
- Requirements and Spec in a repo: pushing the branch (with the merge modes); a repo whose remote changed leaves its intents pointing at the old key.
- Requirements and Spec: opening the file in the editor from the terminal; a decision through the chat or the terminal says the version but not the text's hash (the page sends it), so a file changed by hand again, between reading and approving, could be approved unread.
- Areas: migrate the global `[limits]` into each area.
- Files: "keep in the project" on a file of the implementation folder, and searching inside it; recent files on the Home; selecting several at once; emptying `local/trash/files` and what a stopped upload left in `local/uploads`.
- Notes: `[[note]]` links and backlinks; images in task descriptions, comments and the quick note, with the same window as the notes; make a new note in the Notes tab only when something is written, as in Files.
- An agent that uses the `forge` command in a shell, not its tools, signs as the terminal, so what it creates has no AI mark.
- Sync: the cross-machine claim.
- The Anthropic path of the summary tools has not run against the real API yet.
- Fonts: bundle a typeface as woff2 (the tokens name Inter and JetBrains Mono; system fonts are used today).
- Replace `text-white` in `ui/components/ui/button.tsx` with a token.

## Lint

- Review the ~90 `useExhaustiveDependencies` warnings one by one (add the dependency, use a ref, or a `biome-ignore` with the reason), then make the rule an error.
- The interaction a11y warnings: real buttons or keyboard handlers where it matters, `biome-ignore` with the reason for backdrops and drop zones; then make them errors.
- Turn on `useTailwindSortedClasses` (functions `cn`, `clsx`, `cva`) once it leaves nursery, in a formatting commit of its own.

## Tests

- On Windows and macOS the engine's tests run only in CI; some need what Windows does not have by default (links without Developer Mode, `/bin/sh`) and are left out there.
- Sync with two homes and a bare remote: every level, the interval, a failure leaves no `.git`.
- The rich editor's markdown round trip: each fixture text unchanged by `getMarkdown()`, tables and checklists included.
- `describe()` in `packages/app/ui/activity.tsx`; the filters of `task-filter.tsx`; the Home widget derivations in `home-widgets.tsx`.
- The window has automatic tests only on Linux, and only of the Notes page; on Windows it is driven by hand through its debug port.
