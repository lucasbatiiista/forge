# Forge

Forge is an agentic software factory with a Home for resuming projects (software or not): projects, tasks, notes and an AI summary, kept as open files in `~/.forge` and synced between machines through the user's own git repository.

This repository holds the code. Product decisions (D-numbers), flows and contracts live in the separate `forge-docs` repository; code comments cite D-numbers where a behavior comes from a decision.

Three programs, one installation: `forge-core` (the engine, in the background, always there), `forge` (the terminal) and `forge-app` (the window). The agents reach the engine through `forge-core mcp`.

## Layout

| Path | What |
|---|---|
| `ACTIONS.md` | Every action and how each entry reaches it, written from the catalogue |
| `crates/forge-engine/` | Everything Forge does, in Rust: the actions (`actions/`), the data (`projects/`), the software factory (`flow/`), the AI (`llm/`, `prompts/`), sync, installing and updating; its tests and the demo data (`fixtures/home`) |
| `crates/forge-core/` | The engine as a program: `serve`, `mcp`, `setup`, `continue`, `relay`, `hold` |
| `crates/forge-protocol/` | The channel between the entries and the engine |
| `crates/forge/` | The terminal: a screen (`tui/`) and a command per action |
| `packages/app/ui/` | The interface: Next.js 16 static export, React 19, Tailwind v4; its tests in `packages/app/test/`, and those of the window in `packages/app/e2e/` |
| `packages/app/src-tauri/` | The window, in Tauri 2 |
| `scripts/` | `forge-dev`, the build, the Windows installer |
| `install.sh`, `install.ps1`, `.github/workflows/` | Install scripts, CI and release |

## Commands

```sh
bun install                 # dependencies and git hooks
forge-dev app [--demo]      # engine, interface and window from source, with hot reload
forge-dev app --as <name>   # one more window beside it, for another worktree
forge-dev tui|core [--demo] # the terminal's screen, or only the engine
bun run check               # Biome and rustfmt with fixes, clippy, type checks, every test
bun run test:e2e            # the window, driven as a person uses it (Linux and WSL)
bun run build               # the programs for this system, in dist/
bun run install-local       # the same, and installs them
```

## Conventions

- **Everything written in the repository is in English**, in every language and package (D159): names of files and identifiers, comments, tests, log and error messages, prompts, commands and flags, docs, branches and commits (Conventional Commits). This holds even when the conversation with the user is in another language.
- Portuguese appears only as a translation of an interface text, in the translation files (`packages/app/ui/messages.ts`, `crates/forge/src/lang/pt.rs`, `crates/forge-core/src/setup/texts_pt.rs`), never written in the code, and as test data where accents are what is being tested. A new interface text gets both languages.
- No network port: the entries reach the engine through a socket or a named pipe that only the user can open. CLI output follows the D156 envelope.
- User data stays in open formats in `~/.forge`; `local/` never syncs. Secrets (API keys, git credentials) are never written to files.
- **Only the engine reads and writes the data**, and its core functions are the only writers (they validate and log activity).
- **Full parity between the app, the terminal and the agents** (D194, D238): every feature, new or changed, is an action of the catalogue (`crates/forge-engine/src/actions/`), from which each entry gets it. An entry left out says why in the definition, and a test holds it.
- **Prompts are markdown files** in `crates/forge-engine/src/prompts/`, never strings in the code (`.claude/rules/prompts.md`).
- Keep changes small and verify interface changes in the window (`forge-dev app --demo`). Frame times are checked when an animation changes.
- Development and tests never touch the user's real `~/.forge` (`--live` is the only way in, by the user's hand).
- Commit and push only when asked.
- Keep this file general. Specific knowledge lives in `.claude/rules/`, scoped by path; when a behavior changes, update the matching rule in the same change. Work that is known but not done goes to `.claude/rules/backlog.md`.

## Rules

| File | Covers |
|---|---|
| `.claude/rules/architecture.md` | The programs and the channel, the catalogue of actions, the state in `~/.forge`, the core modules, the agents' tools, AI model, sync, installing and updating |
| `.claude/rules/prompts.md` | Where the texts for an AI live, how they are filled in, what stays in the code |
| `.claude/rules/ui.md` | UI stack, routing, components, design system, motion, Home grid |
| `.claude/rules/product.md` | How the product behaves, screen by screen |
| `.claude/rules/development.md` | `forge-dev`, checks, build, release, install scripts |
| `.claude/rules/desktop.md` | The window: how it reaches the engine, files, settings |
| `.claude/rules/backlog.md` | Known work not done yet |
