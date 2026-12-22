---
paths:
  - "scripts/**"
  - "packages/core/scripts/**"
  - ".github/**"
  - "install.sh"
  - "install.ps1"
  - "package.json"
  - "packages/core/package.json"
  - "biome.json"
  - "lefthook.yml"
  - "packages/core/ui/next.config.mjs"
---

# Development, checks, build and release

## Dev servers

- **`forge-dev ui`** (`scripts/forge-dev`, linked into `~/.local/bin/forge-dev`): from any folder, starts the Bun API (`bun --watch`, restarts on change) and Next dev (hot reload), reuses whatever already listens on those ports, opens the browser, and Ctrl+C stops what it started. Real home: API 5180, UI 5170; `--demo`: fixtures (`packages/core/test/fixtures/home`), API 5181, UI 5171. Any other argument runs the CLI from source.
- An installed `forge ui` on 5170 is reused by `forge-dev ui`, which then shows the installed version: stop it first.
- By hand, from the repo root: `bun --watch packages/core/src/cli.ts ui --port 5180` (add `FORGE_HOME=$PWD/packages/core/test/fixtures/home` and port 5181 for the demo); from `packages/core/ui`: `FORGE_API=http://127.0.0.1:5180 NEXT_DIST_DIR=.next-real bunx next dev -H 127.0.0.1 -p 5170`. Each Next instance needs its own `NEXT_DIST_DIR`.
- Next dev proxies `/api` to `FORGE_API` with a 5-minute `proxyTimeout` (a local model can take minutes) and rewrites deep paths to their view's page.
- Ports are checked with `ss`, never by connecting: under WSL, connecting to a closed localhost port can hang for about two minutes.
- **MCP while developing:** `forge-dev mcp install` registers the server with the local agents as `bun <repo>/packages/core/src/cli.ts mcp`, so every new agent session runs the current source, with no build or release; `/mcp` in Claude Code shows it. Installing a release later (`install.sh`, `forge update`) replaces that registration with the binary.
- **MCP tests:** `test/mcp.test.ts` spawns `forge mcp` on a copy of the fixtures. To try a real agent without touching its config: `claude -p "…" --mcp-config <file> --strict-mcp-config --allowedTools "mcp__forge__*"` with a config whose `env` sets `FORGE_HOME` to a copy of the fixtures. To try `forge mcp install`, set `HOME` (and unset `XDG_CONFIG_HOME`) to a temporary folder: the agents' CLIs then write there.
- The demo home's `config.toml` holds only `[user] name`; restore it after a test writes there. Test on a copy of the fixtures when a test writes data.

## Checks

- Root scripts: `lint`, `format`, `typecheck` (root `tsconfig.json` and `packages/core/ui`), `check` (Biome with fixes, type checks, tests), `ci` (Biome without fixes, type checks, tests).
- **Biome 2** (`biome.json`) lints and formats JS/TS/JSX, JSON, CSS and HTML and organizes imports: 2 spaces, double quotes, semicolons, trailing commas, line width 120. Markdown is excluded (its formatter breaks YAML frontmatter). Rules: `recommended` plus the React, Next and project domains, all errors except: `noNonNullAssertion` off (with `noUncheckedIndexedAccess`, `!` is the deliberate escape), `noAutofocus` off, `noImgElement` off (static export, images from the local API); warnings for `useExhaustiveDependencies` and the interaction a11y rules (see the backlog). A deliberate exception is a `biome-ignore` comment with its reason. Run the type checks after Biome's unsafe or unused-variable fixes.
- **TypeScript 7** is the project's own (`typescript` at the root and in `packages/core`); scripts run it, not a global `tsc`.
- **Lefthook** (`lefthook.yml`, installed by `prepare`): pre-commit runs Biome with fixes on staged files; pre-push runs the type checks and the tests.
- **CI** (`.github/workflows/ci.yml`): on pushes to `main` and pull requests: Bun from `.bun-version`, `bun install --frozen-lockfile`, `biome ci`, type checks, tests.
- `.vscode/`: Biome as formatter, fix and organize imports on save.

## Build

- `bun run build` (`packages/core/scripts/build.ts`):
  1. `next build` writes the UI's static export to `ui/out/` (`NEXT_DIST_DIR=out`). Next rewrites `ui/tsconfig.json` on every build, so the script restores the file.
  2. A generated `dist/entry.gen.ts` imports every exported file `with { type: "file" }`, sets `globalThis.__FORGE_UI__` (URL path → embedded file) and imports `src/cli.ts`.
  3. Bun compiles that entry with `FORGE_COMPILED=1` into `dist/forge` (about 107 MB).
- `bun run install-local` also copies it to `~/.local/bin/forge` (copy then rename, safe over a running `forge ui`).
- `bun run build --all` compiles every release platform into `dist/release/` (`forge-linux-x64`, `forge-linux-arm64`, `forge-darwin-x64`, `forge-darwin-arm64`, `forge-windows-x64.exe`; Bun cross-compiles from one machine) and writes `SHA256SUMS`.
- The UI server serves the embedded map, else `ui/out/` from disk, else a short page pointing to `forge-dev ui` (503).

## Release

1. Merge what goes in the release into `main`.
2. On `main`, set the version in `packages/core/package.json`, commit and push.
3. Tag that commit `core-v<version>` and push the tag (`git tag core-v0.1.0 && git push origin core-v0.1.0`), or create the release on GitHub's page with that new tag.
4. `.github/workflows/release.yml` runs the checks, refuses a tag that does not match the version, builds every platform and publishes the GitHub Release with the binaries and `SHA256SUMS` (a release already created on GitHub's page gets the binaries attached).

Tags are per package (`core-v…`; modules will get `memory-v…`, etc.). `forge update` and the install scripts take the newest `core-v*` release.

## Install scripts

- `install.sh` (Linux, macOS, WSL; POSIX sh): detects the platform, downloads the binary and `SHA256SUMS` from the latest release (or `FORGE_VERSION`), checks the hash, installs into `FORGE_INSTALL_DIR` (default `~/.local/bin`) by copy then rename, and says when the folder is not on `PATH`.
- `install.ps1` (Windows): the same into `%LOCALAPPDATA%\Programs\forge`, adding it to the user `PATH`; a running `forge.exe` is renamed before the new one is moved in.
- Both then run `forge mcp install` (skipped with `FORGE_NO_MCP=1`; a failure only prints how to run it later).
- Both fall back to `gh release download` when the plain download fails (private repository). `FORGE_REPO` and `FORGE_DOWNLOAD_BASE` override the source (tests: serve `dist/release/` locally).
