---
paths:
  - "packages/app/src-tauri/**"
  - "packages/app/ui/lib/**"
  - "scripts/dev.ts"
---

# The app (D235, D237)

A Tauri 2 window with the interface inside it. It holds no feature of Forge: anything for the user goes in the interface or in the engine. It runs on the system it is installed on, and inside WSL only for who asks (`forge setup --app`, D254), as the Linux one, on the data of that side. On Windows its engine may be the one of WSL (D258), and it can show the Forge of another computer (D257).

## Pieces

- `src-tauri/src/main.rs`: the window, files (`forge://`), links, updates. `tray.rs`: closing. `bridge.rs`: the calls between the interface and the engine, passed on as they come. `settings.rs`: `engine.json`.
- **The interface** is a static export embedded in the program; there is no address and no port. In development only it comes from Next (5175).
- **The bridge:** `call` (one answer), `open` (events and bytes until it ends) and `send` (bytes to a call), in `ui/lib/engine.ts`. Everything the interface asks is an action of the catalogue; never add a Tauri command for a feature. `connect` and `update_own` are only about reaching an engine and the programs of this computer.
- **The computer it shows** (`ui/lib/machine.ts`): the page reads which one once, when it loads, and says it in every call and `forge://` address; the bridge keeps a connection for each. Choosing another loads every window again, so nothing of one is on the screen of the other. **What the page remembers goes in `ownStorage`** (or `ownSession`), never in `localStorage`, except the look of the window (theme, language, sidebar, heights). `machine-gate.tsx` lets nothing show before that computer answers with this same version and catalogue. Hide what needs a screen there with `isAway`.
- **Files** are read through `forge://`: the address is the action, its input and the computer, and the engine streams them, with ranges for video. Nothing from a user's file runs as part of the interface.
- **The engine** is reached through `forge-protocol`, which starts it when needed. Closing stops nothing; if the engine stops or is updated, the window says so and connects again by itself.
- **Closing** (`tray.rs`, D242): the last window hides and the app stays in the tray, or ends, as `closeToTray` of `machine.get` says at that moment (`[app] close` in `local/machine.toml`; the tray without an answer in a second). Any other window just closes. In the tray it stays connected, so the engine stays too. A Linux without the tray's library has no icon and closing ends the app. The menu's words come from the interface (`trayWords`), in its language.
- **The bar** (`frame.rs`, D243): the interface draws it and asks the window by two commands, `window` (drag, minimize, maximize, close, look) and `maximize_at`; the app's name, whether it is Forge Dev and the system come in `window.__FORGE_WINDOW__` before the page runs. On Windows an invisible child window over the maximize button answers `HTMAXBUTTON`, the only way to get Windows 11's menu of layouts; the page says where the button is. On macOS the system's three buttons stay, over the sidebar.
- A second start brings the open window to the front, or back from the tray.
- Tauri's drag and drop handler is off: on Windows it would take the files dropped on the page.
- **Forge Dev** (`tauri.dev.conf.json`) has another identifier, so both can be installed. It is told apart by its orange icon (`icons/icon-dev.svg`, made into `icons/dev/` with `tauri icon`) and by **Forge Dev** (`Forge Dev (<name>)` with `--as`) in the window's title, which says the page and then the app's name (`Home - Forge`).

## Settings

`engine.json` in the app's config folder, all optional: `relay` (a program that passes the channel on, for an engine on another system), `home`, `page` (where the interface is served, only for Forge Dev). `forge-dev app` writes the one of Forge Dev. `FORGE_APP_CONFIG` names another file, for tests.

## Not yet

- Only Windows has run. Linux and macOS are written and built by CI, not tried by hand.
- A signed installer, so SmartScreen and Gatekeeper may warn.
- System notifications when an agent needs the user.
