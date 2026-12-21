# Forge

Forge is an agentic software factory with a Home for resuming projects (software or not): projects, tasks, notes and an AI summary, synced between your machines through a git repository of yours.

This repository holds the code. Product docs, decisions (D-numbers), flows and contracts live in the sibling repository `forge-docs`.

> **Status: Phase 0, in development.** There is no installer, no release and no update command yet. Forge is built from source and installed locally (D175). The installer is planned after Phase 0 (D171, FL-SETUP-01 in `forge-docs`).

## Requirements

- [Bun](https://bun.sh) — the version in `.bun-version` (Bun runs the code, the tests and the build; the compiled `forge` binary does not need it).
- git.
- Linux, macOS or WSL. Under WSL the browser opens on the Windows side.
- Optional, for the AI summary: a local model server (Ollama, LM Studio, llama.cpp) or an API key for a hosted provider, set in Settings → General → AI model.

## Set up

```sh
git clone git@github.com:lucasbatiiista/forge.git
cd forge
bun install          # also installs the git hooks (Lefthook)
```

Forge keeps its state in `~/.forge` (or `$FORGE_HOME`). `local/` inside it never leaves the machine.

## Run from source (development)

The quickest way is `scripts/forge-dev`. Link it once:

```sh
ln -s "$PWD/scripts/forge-dev" ~/.local/bin/forge-dev
```

Then, from any folder:

```sh
forge-dev ui           # your real ~/.forge: API on 5180, UI on http://127.0.0.1:5170
forge-dev ui --demo    # the demo data in packages/core/test/fixtures/home: 5181 and 5171
forge-dev <command>    # any other command runs the CLI from source
```

It starts the Bun API (restarts on change) and the Next dev server (hot reload), opens the browser, reuses whatever is already running on those ports, and Ctrl+C stops what it started.

> If an installed `forge ui` is already on port 5170, `forge-dev ui` reuses it and you see the installed version, not your changes. Stop it first.

## Build and install locally

```sh
bun run build          # builds the UI (Next static export) and compiles one binary: packages/core/dist/forge
bun run install-local  # the same, then installs it as ~/.local/bin/forge
```

The binary carries the UI inside it, so it runs anywhere without Bun or the repository. Make sure `~/.local/bin` is on your `PATH`. Installing over a running `forge ui` is safe (the new binary replaces the file; restart `forge ui` to use it).

## Use

```sh
forge                  # the Home in the terminal
forge ui               # the Home in the browser (http://127.0.0.1:5170); reuses a UI already open
forge ui --no-open     # without opening the browser
forge --help
```

Servers bind to `127.0.0.1` only.

## Update

There is no update command yet. To update a local install:

```sh
git pull
bun install
bun run install-local
```

## Checks

```sh
bun run check          # Biome with fixes, type checks (root and UI), tests
bun run ci             # what GitHub runs: Biome without fixes, type checks, tests
```

The git hooks run Biome on staged files before a commit, and the type checks and tests before a push.

## Layout

| Path | What |
|---|---|
| `packages/core/src/` | The CLI (`cli.ts`), the core (`projects/`, `llm/`, `sync/`, `profile/`), the Bun API server (`ui-server/`), the AI prompts (`prompts/`) |
| `packages/core/ui/` | The UI: Next.js 16 static export, React 19, Tailwind v4 |
| `packages/core/scripts/build.ts` | The build (Next export → embedded files → `bun build --compile`) and local install |
| `packages/core/test/` | Tests and the demo data (`fixtures/home`) |
| `shared/` | Shared code: the JSON envelope, i18n |
| `scripts/forge-dev` | The development shortcut (not shipped) |
| `.claude/rules/` | Working rules and decisions for coding agents |

Code, comments and docs are in English. Commit messages follow Conventional Commits.
