---
paths:
  - "packages/core/ui/**"
---

# Forge Home: product decisions (UI)

Agreed with the user during the exploration (2026-12-20). Change them only when the user does.

- **The start screen is the Forge Home**, not "Harbor" (name and separation dropped). It covers project management (software or not), knowledge management, and starting the software factory on a project.
- **Shell:** dashboard style. Collapsible left sidebar (state in localStorage), content uses the full width. Sidebar groups: Workspace (Home, Projects, Knowledge), Build (Software factory), Manage (Library, Settings). Items not built yet show greyed with "soon" / "not installed".
- **Brand mark:** wordmark `forge` with a solid monochrome hammer on its left (striking face down), inline SVG (`ForgeMark` in `ui/App.tsx`), sized to the cap height and sitting on the text baseline. No other logo.
- **Greeting:** by time of day ("Good morning/afternoon/evening, {name}") with a one-line summary, or "All calm" when nothing needs attention. The name comes from `~/.forge/config.toml` `[user] name`. When missing, the Home asks "What should we call you?" (the `forge init` setup will ask the same). Editable from the pencil next to the name.
- **Widgets in a free grid:** each stat is its own widget (Active projects count, Need attention, Due soon, Waiting), plus Active projects, Due soon, Waiting on someone, Knowledge, Paused. Each has a position and a size in a 12-column grid and can go anywhere, including a new row alone. Vertical compaction: widgets rise to fill gaps above, they do not shift sideways.
- **Edit layout:** the Home is clean by default. "Edit layout" turns on editing: a hint bar, dashed outlines, a drag/remove pill centered on each widget's top border, resize bars centered on the left, right and bottom borders plus an L on both bottom corners, "Add widget", and "Restore default" as its own button (it also resets positions and sizes, so it is not inside Add widget; the first click arms it, a second click within ~3 s restores). "Done" or Esc leaves it. Nothing can be dragged or resized outside edit mode.
- **Responsive behavior follows the industry pattern (Grafana, Datadog):** one layout, the 12-column grid, which scales in proportion with the width (narrower columns, same arrangement). When the grid area is under 640 px it stacks into one column in reading order (top to bottom, left to right). The stacked view is never saved, and editing is only available on the grid: "Edit layout" is disabled there with "Widen the window to edit the layout", and edit mode closes if the window narrows.
- **Widget content follows the widget's own size**, not the screen: lists change columns by width, stat numbers scale, hints and icons hide when small, overflow scrolls inside the widget and fades at the bottom while there is more.
- **The layout saves itself on every edit** (move, resize, add, remove; ~0.4 s after the change) to `~/.forge/config.toml` `[ui.home]`, and syncs with the other preferences. When `config.toml` changes from outside (another tab, or the sync bringing the other machine's version), an open page picks up the new name and layout live, without a reload.
- **Tab:** hammer favicon (same mark, dark/light by the system theme, `ui/app/icon.svg`); title "{Page} · Forge" (capitalized; the sidebar wordmark stays lowercase) in the current language, with the count of projects needing attention first, like an inbox: "(2) Home · Forge".
- **Project cards:** next step, where you stopped / open questions (expandable), signals (cooling, overdue, due soon, invalid pulse), and two actions: Continue (chat) and Software factory (disabled until `forge continue` and the Flow module exist).
- **Who you are, in the sidebar footer:** photo (or initials), name, and "machine · live" under it, with the live dot on the photo. Collapsed, only the photo with the dot. Clicking it opens Settings.
- **Settings (`/settings`):** everything about the user, in cards with the title and description on the left and the fields on the right (the Linear/Vercel pattern), each card with its own Save and Discard and a "Saved" confirmation:
  - Profile: photo (upload with a button, a click on the photo or by dropping an image; Change and Remove) and name. Picking a photo opens a crop dialog first (the GitHub/Slack pattern): round mask, drag to position, zoom by slider, buttons or wheel, reset; "Use photo" or Enter uploads only the chosen square, Cancel or Esc drops it.
  - Focus: work in progress limit, days until a project cools, days ahead for deadlines (steppers with ranges).
  - Preferences: language and theme (these stay in the browser).
- **Navigation:** the Home and Settings are views of one client with real URLs (`/`, `/settings`), so reload and back work; the switch fades. Leaving the Home closes edit mode.
- **Header:** only the page title and the date. Language (EN/PT, English default, D159) and theme (light/dark) are set in Settings → Preferences, both in localStorage.
- **Every clickable element has `cursor: pointer`**; disabled ones show `not-allowed`.
- **Scrollbars:** thin, rounded, no arrows, token colors; inside widgets the thumb shows only on hover.
- **Everything moves fluidly** (Motion), respecting reduced motion.
