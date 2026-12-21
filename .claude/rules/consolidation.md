# To consolidate when the exploration settles

Pending work deferred on purpose during the fast UI cycles. Add to this list instead of doing it mid-cycle; remove items as they are done.

- **Docs:** update D188 and `forge-docs/docs/units/0001-phase-0/spec.md` to "Next static export + Motion + react-grid-layout"; record the decisions in `.claude/rules/ui-product.md` as D-numbers; document `[user] name`, `[limits]`, `[ui.home]` and `avatar.webp` in `forge-docs/docs/reference/config.md`.
- **Binary:** `scripts/build.ts` builds the Next export and embeds `ui/out/` in the compiled binary; reinstall `~/.local/bin/forge` (it still serves the pre-Next screen).
- **Static routes:** the export has `settings.html`; the Bun server that serves `ui/out/` must answer `/settings` with it (and any future view).
- **Cleanup:** remove the old Bun entry (`ui/index.html`, `ui/main.tsx`) and the `/` route in `src/ui-server/server.ts` once the binary serves the export.
- **Naming:** drop "Harbor" from the CLI (`forge harbor`, terminal header), types (`HarborData`, `/api/harbor`) and docs; rename to Home.
- **Fonts:** bundle a typeface as woff2 (the tokens name Inter and JetBrains Mono, but system fonts are used today).
- **CLI:** `forge ui` on a busy port must exit 3 (a second instance binds today); `forge init` asks "What should we call you?" and writes `[user] name`.
- **Sync between machines:** the layout and the name live in `config.toml`, which the Forge git sync (D185/D186, not built yet) will carry; until then nothing moves `~/.forge` between machines.
- **Tests:** `src/profile/profile.ts` (name and layout read/write keep the rest of `config.toml`, `cleanLayout` rejects bad cells), `/api/profile` (name, limits), `/api/avatar` (WebP only, size) and `/api/layout` validation, `readLimits` defaults and ranges; update existing tests for the changes; replace `text-white` in `button.tsx` with a token.
