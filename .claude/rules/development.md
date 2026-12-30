---
paths:
  - "scripts/**"
  - ".github/**"
  - "install.sh"
  - "install.ps1"
  - "package.json"
  - "packages/app/package.json"
  - "Cargo.toml"
  - "biome.json"
  - "lefthook.yml"
  - "packages/app/ui/next.config.mjs"
---

# Development, checks, build and release

## `forge-dev`

`scripts/forge-dev` (linked into `~/.local/bin/forge-dev`; what it does is in `scripts/dev.ts`), from any folder:

| Command | What |
|---|---|
| `forge-dev app` | The engine, the interface (Next on port 5175, hot reload) and the window **Forge Dev** |
| `forge-dev tui` | The engine and the terminal's screen, opened again when it changes |
| `forge-dev core` | Only the engine, with what it says |
| `forge-dev mcp install` | The agents use the engine being edited; `forge-core setup` or the app puts Forge's back |
| `forge-dev <command>` | Any command of `forge` |

- **The data:** `~/.forge-dev` by default; Forge Dev can move it too, always as `.forge-dev` inside the folder chosen, and where it is stays in `~/.forge-dev-folder` (`FORGE_DATA_FILE`), never in the user's own file. With `--demo` and `--live` the folder is fixed. `--demo`: sample data (`crates/forge-engine/fixtures/home`), made again each time. `--live`: the real data, and only when the installed engine is not running. A development build refuses `~/.forge` in any other way.
- **Two worktrees at once:** `forge-dev app --as <name>` opens one more Forge Dev beside the usual one, named `Forge Dev (<name>)`, with a window, a port, an engine and data of its own (`scripts/instance.ts`). Run the script of that worktree (`./scripts/forge-dev`): the link always runs the checkout it points to. One window per worktree (Next refuses a second server in the same folder) and one worktree per name (the window is closed by the name of its program). The data starts as the sample and stays, in `target/as/<name>/home`; with `--demo` it is made again. From WSL its engine is fixed there, as with `--demo`. It leaves `forge-build-<name>` and `Programs/Forge Dev (<name>)` in `%LOCALAPPDATA%`: delete them when the worktree goes.
- **When Rust changes** it is built, and the engine gives its place to the new one between two steps of an agent; `r` does it at once. With a compile error the one that runs goes on. When the catalogue changes, `packages/app/ui/model/actions.ts` is written again and Next shows it. When the window's own code changes, it is built and opened again.
- **From WSL** the window is the Windows one, built with Windows' own tools on a copy of the sources (`%LOCALAPPDATA%\forge-build`: overwritten on each run, keep nothing in it), and it starts on the engine of WSL. As in the installed one, the user goes from WSL to Windows and back: `FORGE_WSL_CORE` tells the window which `forge-core` is used inside WSL (the one being edited), and the engine of the Windows side is built beside the window, with data of its own (`%USERPROFILE%\.forge-dev`). With `--demo` and `--live` the engine is fixed in WSL, by `relay` in `engine.json`. To try another computer, or the first choice, open a window with `FORGE_MACHINES_FILE`, `FORGE_DATA_FILE`, `FORGE_SSH` and `FORGE_WSL` on sample data.
- To drive the real window: `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` (with its name in `WSLENV`) before `forge-dev app --demo`, and connect to that port.
- **To try a real agent** without touching its settings: `claude -p "…" --mcp-config <file> --strict-mcp-config --allowedTools "mcp__forge__*"`, with a config that runs `target/debug/forge-core mcp` and sets `FORGE_HOME` to a copy of the demo data. To try the registration, set `HOME` (and unset `XDG_CONFIG_HOME`) to a temporary folder.
- **`scripts/cargo-fresh`** is cargo for this repository: under WSL a clock that steps back makes cargo miss changes, and it takes care of that. Use it for `build`, `test` and `clippy`.

## Checks

- `bun run check`: Biome with fixes, rustfmt, clippy, the type checks and every test (Rust and the interface's). `bun run ci`: the same without fixing. `bun run lint`, `format`, `typecheck`, `test` for one of them.
- **Clippy has no warnings** (`-D warnings` in CI); an exception is an `#[expect(…, reason = "…")]`.
- Tests that need another program use stand-ins on `PATH` (agents, `gh`, `glab`); none runs a real agent, the network, or the user's own `~/.forge`.
- **The window** (`bun run test:e2e`, or with part of a file's name; `packages/app/e2e/*.e2e.ts`): the window built from the source, with the interface inside it, driven through WebDriver (WebKitWebDriver and `webdriverio`) on the real engine and a copy of the sample data, on a screen nobody sees. Only on Linux, WSL included; it says what to install. It is not part of `bun run test` nor of the hooks; CI runs it.
  - `openForge(files)` (`e2e/forge.ts`) opens a Forge of its own for each test: `files` adds to the sample data, `go` opens a page, `page` is WebdriverIO's browser, `home` is the folder of the data, to check what was written or to make a read fail with `chmod`.
  - A drag and drop goes through `grab`, `over` and `drop`: they move the real pointer of that screen, since WebDriver's own does not carry a native drag. What the page shows in the middle of a drag can be checked between them.
  - The name ends in `.e2e.ts`, never `.test.ts`, which `bun test` would take. Rules that need no screen stay in `packages/app/test`.
  - It proves WebKit on Linux: WebView2 (Windows) and macOS are checked by hand in the window.
- **Recorded scenarios** (`crates/forge-engine/tests/scenarios.rs`): `steps/<name>.jsonl` are calls to the core, run on a copy of the demo data; `expected/<name>.txt` is every answer and every file that changed. A change in a format, a message or a prompt shows there. When it is meant, `FORGE_WRITE=1 cargo test -p forge-engine --test scenarios` records them again: read the diff before keeping it.
- **Biome 2** (`biome.json`) lints and formats JS/TS/JSX, JSON, CSS and HTML and organizes imports: 2 spaces, double quotes, semicolons, trailing commas, line width 120. Markdown is excluded (its formatter breaks YAML frontmatter). Rules: `recommended` plus the React, Next and project domains, all errors except: `noNonNullAssertion` off (with `noUncheckedIndexedAccess`, `!` is the deliberate escape), `noAutofocus` off, `noImgElement` off (images come from the engine); warnings for `useExhaustiveDependencies` and the interaction a11y rules (see the backlog). A deliberate exception is a `biome-ignore` comment with its reason. Run the type checks after Biome's unsafe or unused-variable fixes.
- **Lefthook** (`lefthook.yml`, installed by `prepare`): pre-commit runs Biome with fixes and rustfmt on staged files; pre-push runs the type checks, clippy and the tests.
- **CI** (`.github/workflows/ci.yml`), on pushes to `main` and pull requests: the interface on Linux; the engine, the terminal and the app on Linux, macOS and Windows.

## Build

- `bun run build` (`scripts/build.ts`): the interface (`next build`, static) and the release programs in `dist/<system>/`. In WSL without the app, unless `--app` asks for it (the usual one is Windows'); `--windows` builds all three for Windows from there. `--only core` leaves the app out. `--installer` also makes `dist/Forge-setup.exe` (needs NSIS; `MAKENSIS` says where it is).
- `bun run install-local`: builds and runs `forge-core setup --from dist/<system>`; what comes after goes to the setup (`--yes`, `--app`, `--no-terminal`, `--agents=claude-code`).
- The window's build has a workspace of its own (`packages/app/src-tauri`), so that the engine compiles without what Tauri needs on Linux.

## Release

1. Merge what goes in the release into `main`.
2. On `main`, set the version in `Cargo.toml` (`[workspace.package]`), `packages/app/src-tauri/Cargo.toml` and `tauri.conf.json`, `packages/app/package.json`; commit and push.
3. Tag that commit `v<version>` and push the tag, or create the release on GitHub's page with that new tag.
4. `.github/workflows/release.yml` refuses a tag that does not match, tests and builds on each system, and publishes the programs, `Forge-setup.exe` and `SHA256SUMS`.

## Install scripts

`install.sh` (POSIX sh) and `install.ps1` download `forge-core` and `SHA256SUMS` from the latest release (or `FORGE_VERSION`), check the hash and run its `setup`, which does everything else. Arguments (`$env:FORGE_SETUP` on Windows) go to it. Both fall back to `gh release download` for a private repository. `FORGE_REPO` and `FORGE_DOWNLOAD_BASE` change the source, for tests. `scripts/installer.nsi` is the Windows installer: it asks with windows and runs the same `setup`.
