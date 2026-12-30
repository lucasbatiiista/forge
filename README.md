# Forge

Forge is an agentic software factory with a Home for resuming projects, software or not.

- **Your work in one place:** areas, projects, tasks, notes and files, what happened in each, and a summary that an AI keeps up to date.
- **From an idea to merged code:** an intent goes through requirements, spec, work plan, construction and closing, built by your own agents, with your subscription, and approved by you.
- **The same in the app, in the terminal and in a conversation** with your agent.
- **Your data is yours:** open files in `~/.forge`, or in the folder you choose in the settings (markdown, YAML, TOML, JSON Lines), synced between your machines, if you want, through a git repository of yours.

This repository holds the code. Product docs, decisions (D-numbers), flows and contracts live in a separate, private repository (`forge-docs`).

> **Status: in development.** What is known to be missing is in [`.claude/rules/backlog.md`](.claude/rules/backlog.md).

## Install

**Windows:** download `Forge-setup.exe` from the [Releases](https://github.com/lucasbatiiista/forge/releases) and open it, or in PowerShell:

```powershell
irm https://raw.githubusercontent.com/lucasbatiiista/forge/main/install.ps1 | iex
```

**macOS, Linux and WSL:**

```sh
curl -fsSL https://raw.githubusercontent.com/lucasbatiiista/forge/main/install.sh | sh
```

It asks what you want. Only the engine is always there; everything else is your choice, now or later (`forge-core setup`, or Settings → General in the app):

| Part | What it is |
|---|---|
| Engine (`forge-core`) | Does the work, in the background, and only while something needs it. No server, no network port |
| App (`forge-app`) | The window with everything |
| Terminal (`forge`) | A screen in the terminal, and a command for everything the app does |
| Agents | Forge's tools in Claude Code, Codex, Gemini CLI, OpenCode and Antigravity, so that you can use Forge from a conversation |

In WSL the app is off unless you ask for it (`forge setup --app`): the usual one is that of Windows, which can work inside WSL too (Settings → Machines). Each side has its own data. The programs go to `~/.local/bin`, or `%LOCALAPPDATA%\Programs\Forge` on Windows. `FORGE_VERSION=0.2.0` installs a given release; `FORGE_INSTALL_DIR` changes the folder. Each download is checked against `SHA256SUMS`.

The programs are not signed yet: Windows SmartScreen and macOS may warn.

`forge-core setup --remove` takes Forge out of the machine. Your data (`~/.forge`) stays.

## Use

- **App:** open Forge from the menu, or `forge app`. Closing the window leaves it in the system tray; **Quit** is there.
- **Terminal:** `forge` opens the screen; `forge overview` sums everything up; `forge task create`, `forge intent list`, `forge construction start`… do what the app does (`forge --help`, and `--json` for scripts). Every action is in [`ACTIONS.md`](ACTIONS.md).
- **Agents:** ask in a conversation ("what is late in my projects?"). `forge mcp install`, `status` and `uninstall` choose the agents. With Forge in Windows and in WSL, they get both: `forge` is Windows and `forge-wsl` is WSL.
- **Another computer:** Settings → Machines, or `forge machines add you@computer`, uses from here the Forge of another of your computers, over your ssh: its projects, terminals and agents, with everything running there. It needs the same version of Forge and an ssh key. On Windows, the same page makes Forge work inside WSL.

`forge update` installs the newest version; the app also offers it when there is one (Settings → General → Updates).

## Develop

You need [Bun](https://bun.sh) (the version in `.bun-version`), [Rust](https://rustup.rs) and git; for the window, what [Tauri asks for](https://tauri.app/start/prerequisites/) on your system. On macOS and Linux it has not been tried by hand yet. In WSL the window is built with Windows' own tools: Rust and the C++ build tools installed there; `bun run build --app` builds the Linux one instead, with the packages Tauri asks for on Linux.

```sh
git clone git@github.com:lucasbatiiista/forge.git && cd forge
bun install                                              # also the git hooks (Lefthook)
ln -s "$PWD/scripts/forge-dev" ~/.local/bin/forge-dev

forge-dev app --demo      # engine, interface and window from source, with sample data
forge-dev app --as <name> # one more window beside it, for another worktree
forge-dev tui             # the terminal's screen
forge-dev core            # only the engine
forge-dev <command>       # any command of forge
```

Everything reloads as you edit: the interface at once, the engine when it compiles, between two steps of an agent. Development has data of its own in `~/.forge-dev`; `--live` is the only way to your real data.

```sh
bun run check             # formats, lints, checks the types and runs every test
bun run build             # the programs for this system, in dist/
bun run install-local     # builds and installs them
```

To release: set the version, merge into `main`, then push a tag `v<version>`; the Release workflow builds every system and publishes it (`.claude/rules/development.md`).

| Path | What |
|---|---|
| `crates/forge-engine/` | Everything Forge does, in Rust |
| `crates/forge-core/`, `crates/forge/` | The engine's program and the terminal's |
| `crates/forge-protocol/` | The channel between them |
| `packages/app/` | The app: the interface (Next.js, React, Tailwind) and its window (Tauri) |
| `ACTIONS.md` | Every action, and how the app, the terminal and the agents reach it |
| `scripts/` | `forge-dev`, the build and the Windows installer |
| `.claude/rules/` | How everything works, for who changes it |

Everything in the repository is in English: code, names, comments, tests, messages, docs and commits (Conventional Commits). Portuguese appears only in the interface translations.
