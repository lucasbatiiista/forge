# Forge

Forge is an agentic software factory with a Home for resuming projects (software or not): projects, tasks, notes and an AI summary, synced between your machines through a git repository of yours.

This repository holds the code. Product docs, decisions (D-numbers), flows and contracts live in a separate, private repository (`forge-docs`).

> **Status: Phase 0, in development.**

## Install

Linux, macOS and WSL:

```sh
curl -fsSL https://raw.githubusercontent.com/lucasbatiiista/forge/main/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/lucasbatiiista/forge/main/install.ps1 | iex
```

The scripts download the newest release for your platform from GitHub Releases, check it against `SHA256SUMS` and install `forge` (`~/.local/bin`, or `%LOCALAPPDATA%\Programs\forge` on Windows). `FORGE_VERSION=0.1.0` installs a given release; `FORGE_INSTALL_DIR` changes the folder. You can also download a binary from the Releases page, or build from source (below).

The binaries are not signed: macOS may block a binary downloaded with a browser (the script avoids that) and Windows SmartScreen may warn.

## Update

```sh
forge update            # installs the newest release (or the Update button in the UI)
forge update --check    # only tells whether there is one
```

`forge ui` also checks GitHub on an interval (once a day by default) and shows when a new version is available. Settings → General → Updates shows the version, has **Check now**, and sets the automatic check and its interval (30 minutes to a week).

A forge built from source updates with git instead: `git pull && bun install && bun run install-local`.

## Agents (MCP)

Forge runs an MCP server, `forge mcp`, so a conversation with your coding agent can read and change Forge: which projects exist and their status, tasks and comments, the activity log, notes; and create tasks, comment, write notes, update a project. Everything Forge does is reachable through MCP.

The install script (and `forge update`) registers it with the agents it finds (Claude Code, Codex, Gemini CLI, OpenCode, Antigravity CLI). To do it yourself:

```sh
forge mcp install      # register with every agent found (idempotent)
forge mcp status       # where it is registered
forge mcp uninstall    # remove it
```

`FORGE_NO_MCP=1` makes the install script skip it.

## Use

```sh
forge                  # the Home in the terminal
forge ui               # the Home in the browser (http://127.0.0.1:5170); reuses a UI already open
forge ui --no-open     # without opening the browser
forge --help
```

Servers bind to `127.0.0.1` only.

## Develop

### Requirements

- [Bun](https://bun.sh) — the version in `.bun-version` (Bun runs the code, the tests and the build; the compiled `forge` binary does not need it).
- git.
- Linux, macOS or WSL. Under WSL the browser opens on the Windows side.
- Optional, for the AI summary: a local model server (Ollama, LM Studio, llama.cpp) or an API key for a hosted provider, set in Settings → General → AI model.

### Set up

```sh
git clone git@github.com:lucasbatiiista/forge.git
cd forge
bun install          # also installs the git hooks (Lefthook)
```

Forge keeps its state in `~/.forge` (or `$FORGE_HOME`). `local/` inside it never leaves the machine.

### Run from source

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

To try the MCP server from source with your agents, run `forge-dev mcp install`: they start `bun packages/core/src/cli.ts mcp`, so each new agent session uses your current code, no build needed.

### Build and install locally

```sh
bun run build          # builds the UI (Next static export) and compiles one binary: packages/core/dist/forge
bun run install-local  # the same, then installs it as ~/.local/bin/forge
bun run build --all    # release binaries for every platform in packages/core/dist/release, with SHA256SUMS
```

The binary carries the UI inside it, so it runs anywhere without Bun or the repository. Make sure `~/.local/bin` is on your `PATH`. Installing over a running `forge ui` is safe (the new binary replaces the file; restart `forge ui` to use it).

### Release

1. Merge the work into `main`.
2. On `main`, set the version in `packages/core/package.json`, commit and push.
3. Tag and push: `git tag core-v0.1.0 && git push origin core-v0.1.0` (or create the release on GitHub's page with the new tag `core-v0.1.0`).
4. The Release workflow runs the checks, builds every platform and publishes the GitHub Release with the binaries and `SHA256SUMS`.

### Checks

```sh
bun run check          # Biome with fixes, type checks (root and UI), tests
bun run ci             # what GitHub runs: Biome without fixes, type checks, tests
```

The git hooks run Biome on staged files before a commit, and the type checks and tests before a push.

### Layout

| Path | What |
|---|---|
| `packages/core/src/` | The CLI (`cli.ts`), the core (`projects/`, `llm/`, `sync/`, `profile/`), the Bun API server (`ui-server/`), the AI prompts (`prompts/`) |
| `packages/core/ui/` | The UI: Next.js 16 static export, React 19, Tailwind v4 |
| `packages/core/scripts/build.ts` | The build (Next export → embedded files → `bun build --compile`) and local install |
| `packages/core/test/` | Tests and the demo data (`fixtures/home`) |
| `shared/` | Shared code: the JSON envelope, i18n |
| `scripts/forge-dev` | The development shortcut (not shipped) |
| `install.sh`, `install.ps1` | Install scripts |
| `.github/workflows/` | CI and release |
| `.claude/rules/` | Working rules and decisions for coding agents |

Everything in the repository is in English: code, names, comments, tests, messages, docs and commits (Conventional Commits). Portuguese appears only in the interface translations.
