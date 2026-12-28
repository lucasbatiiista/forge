# Forge

Forge is an agentic software factory with a Home for resuming projects (software or not): projects, tasks, notes and an AI summary, kept as open files in `~/.forge` and synced between machines through the user's own git repository.

This repository holds the code. Product decisions (D-numbers), flows and contracts live in the separate `forge-docs` repository; code comments cite D-numbers where a behavior comes from a decision.

## Layout

| Path | What |
|---|---|
| `packages/core/src/` | CLI (`cli.ts`), core (`projects/`, `llm/`, `sync/`, `profile/`, `update/`), the Bun API server (`ui-server/`), the MCP server (`mcp/`), AI prompts (`prompts/`) |
| `packages/core/ui/` | The UI: Next.js 16 static export, React 19, Tailwind v4 |
| `packages/core/scripts/build.ts` | Build, local install, release binaries |
| `packages/core/test/` | Tests and the demo home (`fixtures/home`) |
| `packages/desktop/` | The desktop app: a Tauri window around `forge ui --app` |
| `shared/` | Code shared by every binary: the JSON envelope, i18n |
| `scripts/forge-dev` | Development shortcut (not shipped) |
| `install.sh`, `install.ps1`, `.github/workflows/` | Install scripts, CI and release |

## Commands

```sh
bun install                 # dependencies and git hooks
forge-dev ui [--demo]       # run from source: Bun API + Next dev, opens the browser
bun run check               # Biome with fixes, type checks, tests
bun run build               # UI export + compiled binary (packages/core/dist/forge)
bun run install-local       # the same, installed as ~/.local/bin/forge
bun run build --all         # release binaries for every platform + SHA256SUMS
```

## Conventions

- **Everything written in the repository is in English**, in every language and package (D159): names of files and identifiers, comments, tests, log and error messages, prompts, commands and flags, docs, branches and commits (Conventional Commits). This holds even when the conversation with the user is in another language.
- Portuguese appears only as a translation of an interface text, in the translation files (`ui/messages.ts`, the desktop app's `texts.rs`), never written in the code, and as test data where accents are what is being tested. A new interface text gets both languages.
- Servers bind to `127.0.0.1` only. CLI output follows the D156 envelope.
- User data stays in open formats in `~/.forge`; `local/` never syncs. Secrets (API keys, git credentials) are never written to files.
- The core write functions are the only writers of their data (they validate and log activity); the API, the CLI and the MCP server call them.
- **Everything is reachable through MCP** (D194): every feature, existing or new, is built on the core functions and exposed through the UI/API, the CLI and the `forge` MCP server (`src/mcp/tools.ts`). A feature is not done until its MCP tools exist and are tested (`test/mcp.test.ts`); what is not exposed yet is listed in the backlog.
- **Prompts are markdown files** in `packages/core/src/prompts/`, never strings in the code (`.claude/rules/prompts.md`).
- Keep changes small and verify UI changes in a browser (`forge-dev ui`, or `--demo` on the fixtures). Frame times are checked when an animation changes.
- Commit and push only when asked.
- Keep this file general. Specific knowledge lives in `.claude/rules/`, scoped by path; when a behavior changes, update the matching rule in the same change. Work that is known but not done goes to `.claude/rules/backlog.md`.

## Rules

| File | Covers |
|---|---|
| `.claude/rules/architecture.md` | Processes, the state in `~/.forge`, core modules, API, MCP server, AI model, sync, updates |
| `.claude/rules/prompts.md` | Where the texts for an AI live, how they are filled in, what stays in the code |
| `.claude/rules/ui.md` | UI stack, routing, components, design system, motion, Home grid |
| `.claude/rules/product.md` | How the product behaves, screen by screen |
| `.claude/rules/development.md` | Dev servers, checks, build, release, install scripts |
| `.claude/rules/desktop.md` | The desktop app: how it starts and ends the engine, building it |
| `.claude/rules/backlog.md` | Known work not done yet |
