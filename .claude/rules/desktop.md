---
paths:
  - "packages/desktop/**"
  - "packages/core/src/ui-server/app.ts"
---

# Desktop app (D235)

A Tauri 2 window around `forge ui --app`. It holds no feature of Forge: anything for the user goes in the page or the core. The engine comes in the installer and runs on the system the app is installed on, never inside WSL; only Forge Dev shows a server that may be there.

## Pieces

- `src-tauri/src/main.rs`: the window, links, closing, background (tray). `engine.rs`: starts, finds and ends the engine. `settings.rs`: `engine.json`. `texts.rs`: the app's own texts (en, pt, by the system's language). `page/index.html`: what shows before the engine answers or when it stops.
- **The engine** is the `forge` binary beside the app's (`externalBin`, compiled by `core/scripts/build.ts --only`). On Windows it is started directly, with no console window. On macOS and Linux `launch.sh` starts it through the user's shell (zsh, bash), whose files put the agents, git and gh on the PATH: an app opened from the menu does not have them. Those files read `/dev/null`; the pipe is only the engine's.
- **The engine's life is its stdin** (`packages/core/src/ui-server/app.ts`): the app holds the pipe; when it closes, by closing, a crash or a kill, the engine winds down (agents, then a running sync) and ends. An update keeps `--app`. `GET /api/forge` gives `held` (by an app) and `busy` (an agent, a terminal or a construction going on).
- The app ends only the engine it started. One already on the port that no app holds is shown and left running.
- The page is loaded from the engine's own address, never bundled: `/api` is relative and the server checks the Origin. No capabilities: the page cannot call Tauri.
- Tauri's drag and drop handler is off: on Windows it would take the files dropped on the page.
- Port 5172, always the same (the page's `localStorage` belongs to the address). 5170 is the browser's and `forge-dev`'s.
- **Forge Dev** (`tauri.dev.conf.json`, another identifier, so both can be installed) never starts an engine: it waits for `forge-dev ui`.

## Settings

`%APPDATA%\io.github.lucasbatiiista.forge\engine.json` (`….forge.dev` for Forge Dev), all optional: `command` (another engine), `port`, `home`, `attach`. `FORGE_DESKTOP_CONFIG` names another file, for tests.

## Develop

- Needs Rust and what Tauri asks for on each system. From WSL it builds the Windows app, with the tools of Windows (Rust msvc, the C++ build tools, Node): the code is copied to `%LOCALAPPDATA%\forge-desktop-build` and compiled there; that folder is overwritten on each run, so keep nothing in it.
- `bun packages/desktop/scripts/desktop.ts build [--dev]`: the installer and the `.exe`; `dev`: Forge Dev, rebuilt when the shell changes; `check`: rustfmt and clippy; `icons`: from the two `.svg`.
- Page and engine work needs no build of the app: `forge-dev ui`, and Forge Dev open.
- To drive the real window, start it with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` and connect to that port. Use a copy of the fixtures as `home`.

## Not yet

- Only Windows has run. Linux and macOS are configured, not tried.
- On Windows: no terminal inside the page (Bun has no PTY there; it opens outside), and what a command leaves running in the background outlives it.
- The app's own updates, its build in the release workflow, a signed installer.
- System notifications when an agent needs the user.
