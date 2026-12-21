# Forge (code repo)

Forge is an agentic software factory with a Home for resuming projects (software or not). This repo holds the code; product docs, decisions (D-numbers), flows and specs live in the sibling repo `../forge-docs` (`docs/decisions.md`, `docs/flows/`, `docs/units/`). Read the relevant decision before changing behavior.

## Layout

- Bun workspaces: `shared/` (JSON envelope, i18n) and `packages/core/` (CLI in `src/`, Bun API server in `src/ui-server/`, UI in `ui/`).
- State lives in `~/.forge` (or `$FORGE_HOME`). `config.toml` holds preferences that sync between machines; `local/` never syncs.

## How we work

- **Exploration phase (since 2026-12-20):** the user iterates on product and UI in fast cycles. Make the smallest change that shows on screen, check it in the browser, report. Do not update tests, the Spec or D-numbers on each change; add what is pending to `.claude/rules/consolidation.md` and do it in one pass when the design is stable.
- Nothing is committed without the user asking. Work branch: `feat/0001-phase-0/f1-home`.
- Checks: `bun run check` (Biome fixes, type checks of the root and the UI, tests); `bun run ci` is what GitHub runs. Git hooks (Lefthook) run Biome on staged files before a commit and the type checks and tests before a push.
- Code, comments and docs in English. Servers bind to 127.0.0.1 only. Command output follows the D156 envelope.
- Keep this file general. Record specific decisions in `.claude/rules/` (scoped with `paths:`), updating the rule in the same turn the user decides something.

## Rules

- `.claude/rules/ui-product.md`: what the Home looks like and how it behaves.
- `.claude/rules/ui-stack.md`: UI stack, API routes, persistence, running the dev servers.
- `.claude/rules/consolidation.md`: what to do once the exploration settles.
