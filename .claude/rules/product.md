---
paths:
  - "packages/core/ui/**"
  - "packages/core/src/projects/**"
---

# Product: how Forge behaves

Forge's workspace (projects, tasks, notes) is part of Forge itself, with no separate product name. It covers project management (software or not), knowledge, and starting the software factory on a project. Change the behavior described here only as a product decision, and update this file in the same change.

## Shell and navigation

- Dashboard layout: a collapsible left sidebar (state in localStorage), content at full width, no page header (each page starts with its own title).
- Sidebar groups: **Workspace** (Home, Projects, Tasks, Notes), **Build** (Intents, in Portuguese Demandas), **Manage** (Memory, Library). Modules not built show greyed with "not installed". The area switcher sits at the top.
- **Sidebar collapse has fixed geometry:** icons, avatar and sync icon stay at x = 32 (the 64 px rail's center) through the animation; texts stay mounted and fade (`railFade`); one vertical rhythm: 12 px header → first group, 8 px group name → items, 2 px between items, 20 px between groups (in the rail a line sits halfway between groups, none above the first).
- **Brand:** the wordmark `forge` with a solid monochrome hammer on its left (`ForgeMark` in `ui/App.tsx`), sized to the cap height on the text baseline; it links to the Home (Ctrl/Cmd-click: new tab; `inert` while collapsed). Favicon: the hammer (`ui/app/icon.svg`, dark/light by the system theme).
- **Tab title:** "{Page} · Forge" in the current language, with the count of projects needing attention first ("(2) Home · Forge"); a project page uses the project's name.
- **Footer:** the user block (photo or initials with a status dot, name, "machine · Connected" with an info tip) is one button to Settings with a quiet gear; collapsed, only the photo. Above it, when sync is on, the Sync button (an `Auto` pill when auto-sync is on; the last sync time, "n pending" in amber, or the failure).
- **Breadcrumbs** always start with a house icon to the Home, then Projects: `🏠 › Projects › <project> › Tasks › <task>`. No back arrows.
- Language (EN/PT, English default) and theme (light/dark) are set in Settings and kept in localStorage.

## Home

- **Greeting:** the date with a time-of-day icon, then "Good morning/afternoon/evening, {name}" and a one-line summary ("All calm" when nothing needs attention). Without `[user] name` the Home asks "What should we call you?"; the pencil next to the name edits it.
- **Widgets in a free 12-column grid**, built from the projects' own data (`ui/home-widgets.tsx`, live with the Home data). Default layout:
  - Row 1 (four cards, number + hint + a scrollable clickable list, aligned on one baseline): **Active projects** (hover icons go straight to Tasks or Notes; with the WIP limit on, the count gets a muted "/4" and a row of capacity segments, amber past the limit, and the hint says "1 beyond your focus" only when over; never the words "WIP limit"), **Tasks in progress**, **Tasks due soon** (tasks and project deadlines by date, late in red), **Notes** (recent notes).
  - Row 2: **Quick note** (pick the project, remembered; one formatted field; its first line becomes the note's name, else the date and time; Ctrl+Enter or "Save note" saves it at the top of the project's notes; the toast offers "Open"), **Where you left off** (per active project one card with the project, its latest activity and its next task), **Projects** (all but archived, active first, with open tasks and notes; hover icons to Tasks or Notes).
  - Row 3: **Project alerts** (cooling, deadline passed, invalid file, late tasks, summary older than the latest task changes; a click goes where to act; when empty, the four monitored checks with green dots) and **Recent activity** (one timeline across projects and loose scopes).
  - Also available in "Add widget": the fuller Tasks in progress, Tasks due soon and Notes panels, Waiting on someone, Planned (with the status menu to start one), Paused, Knowledge, Waiting stat.
- **Edit layout:** the Home is clean by default. "Edit layout" shows a hint bar, dashed outlines, a drag/remove pill on each widget's top border, resize bars on the sides and bottom, L handles on the bottom corners, "Add widget", and "Restore default" (first click arms it, a second within ~3 s restores positions and sizes). "Done" or Esc leaves. Nothing moves outside edit mode. Widgets compact upward, never sideways.
- **Responsive:** one layout that scales with the width; under 640 px it stacks into one column in reading order. The stacked view is never saved, and editing is only available on the grid ("Widen the window to edit the layout").
- Widget content follows the widget's own size (columns, number size, hidden hints), and overflow scrolls inside the widget with a fade while there is more.
- The layout saves itself ~0.4 s after each edit to `[ui.home]` and syncs; a change from outside (another tab, a sync) shows live without a reload.

## Areas

- User-made groups above projects (Personal, Work, Studies…) so different parts of life do not mix. **A filter with settings of its own, not a wall:** project ids stay unique across areas, an area never appears in a path or URL, moving a project changes one field.
- The switcher (top of the sidebar): All areas, each area with its project count and a check, "Manage areas". The chosen area filters the Home, Projects, Tasks, Notes and the Quick note's projects; "All areas" mixes them and names each loose scope "No project · <area>".
- Each area has a name, a color (label hues), an icon and **its own Focus**: the WIP switch and limit, days until a project cools, days ahead for deadlines. Each project's signals use its area's focus; "All areas" shows the sum of the limits that are on.
- **Switching is a content swap:** the page fades out, the choice is saved, the new data is fetched while nothing shows, then it fades in. A page that is not in the new area goes to the Home (one blink, not two); a quick view of another area closes; "All areas" leaves every page where it is.
- A project's area is set in New project (with more than one area) and in its Settings → General, saved at once with Undo. Everything without an area is in the first one.

## Projects

- **Statuses:** Active (working on it), Waiting (on someone else), Planned (not started; no WIP, no cooling, action "Start"), Paused (started, then stopped), Archived (done or dropped; restoring goes to Paused). Nothing is deleted.
- **Status is a menu wherever it shows:** the chip (dot, name, chevron; the same look as the signal badges, 24 px tall) opens all five statuses with a hint and a check on the current one. Waiting asks "Waiting on whom or what?" first; activating past the WIP limit asks which active project to pause, or "Activate anyway" (soft limit, D184; no question when the limit is off). The toast says what happened, with Undo.
- **The list (`/projects`):** tabs by status in that order with counts (Active shows `n/limit` when the limit is on). One project per row on one axis: the image (56 px) top-left, then the name, the status chip and signals; on the right, compact facts (task progress, deadline, repo count, last update · machine); under it the short description (two lines max), and "Waiting on …" when waiting. The AI summary is not in the list. A gear on hover opens the project's Settings.
- **Drag and drop in the list:** drag a row to reorder within its tab (after a 6 px move, so a click still opens; a grip in the left padding on hover; Space from the keyboard); drop it on another status tab to change its status. While dragging, the row stays faded in place and a small tilted chip (image, name, status; "→ <status>" over a tab) follows the cursor; tabs show dashed outlines and the one under the pointer fills in. A tab is a target only while the pointer is on it; its own tab accepts the drop and changes nothing ("↩ <status>"). The order is saved in `[ui.projects] order` (one list across statuses) and syncs.
- **New project:** name, an editable id derived from the name, a required description, "Start now" or "Planned", optional deadline; it opens on its page.
- **Project id:** lowercase letters, numbers and hyphens; editable at creation and in Settings → General (renames the folder and every reference, including localStorage keys and the current URL).
- **Description:** required, one sentence, up to 160 characters in the page (the server takes 500).
- **The summary outside the project page** (Home cards, Due soon, the WIP question) shows in a box with the AI look (primary tint and border, a "Summary" label with the sparkles icon), the headline and a preview of the description. A project has a summary, never a "next step".
- **Project image:** a rounded square (22% radius); without one, the initials on a tint picked from the id. Uploaded from the header or the Settings card (click or drop), cropped first, removable.

## Project page (`/projects/<id>`)

- Header: breadcrumb; the image (top-aligned), then the name, the status chip and the signals on one line, the description under it; "updated … on <machine>" at the right of the name's line.
- Section tabs: Overview, Tasks (with the open count), Notes, Intents, the greyed future ones (Memory, Sessions), and Settings at the right end.
- **Overview** is read, not edit, and derived from the project's data:
  - **Summary:** a "Summary" label with "Generate with AI" / "Update with AI", a "Waiting on …" chip when waiting, a headline and a formatted description (a short paragraph and a 2–4 item list), and "summary updated … on <machine>". **The summary is never typed by hand.**
  - In progress; Late and due soon; **Recent activity** from the activity log: tasks created, edited (which fields), moved, deleted and restored; comments; notes and folders created, edited, renamed, moved (across projects too), deleted and restored; summary, status, name, id, deadline, waiting on, settings, image, area and task statuses. Edits of one item within 10 minutes show as one line with "n changes"; deleted items show without a link. Events older than the log come from file timestamps.
  - Side: Tasks progress (done/total, per-status counts, late and due-this-week chips), Project facts (deadline, sync, folder, repos with clone state; "Edit" goes to Settings), Notes (the five changed last; "See all").
- **Generate with AI:** the configured model writes the headline and description in the page's language from the project, its tasks and an index of what else exists; it reads the activity log, a task with its comments, a note, a note search or a repo's git history (never file contents) only when it needs them. The result is saved at once; the toast names the model, says what it read ("Also read: the activity log, git history" / "From the tasks alone") and offers Undo. Without a model or key, the toast offers to set one up.
- **Settings:** General (image, name, id, description, deadline, area); Folder and repos (the project folder on this machine, typed or chosen in the system's file explorer with "Browse", which also serves the clone paths, with "Detect repos"; repos by remote, each with its clone path on this machine: green when it exists, amber when not, "not cloned here" when unset; add by pasting a remote); Tasks (statuses); Sync (Everything / Only the summary / Nothing, D185).
- A sticky save bar appears only with edits ("Unsaved changes", Discard, Save).

## Tasks (`/projects/<id>/tasks`)

- One set of tasks seen as a **List** (default) or a **Board**; the choice is kept.
- **Statuses are configurable** (Settings → Tasks or the board): add, rename, reorder, pick the category, remove (asks where its tasks go). Each status has a category, **To do, In progress or Done** (grey, blue, green), which decides progress, what counts as in progress and where the checkbox sends a task. Default statuses keep their translated names until renamed.
- **No status:** a task may have none (counts as open, neither to do nor in progress). New tasks from the header, the C key or the List's top "Add task" have none. The List shows a "No status" group first while it has tasks; the Board a dashed lane. Every status picker offers "No status" first.
- **Group order is per project:** drag a status by its header (the target is the group under the pointer); "No status" moves too. Saved in `board.yaml`, shared by both views.
- **Board:** columns side by side; drag cards within and across columns (keyboard too); "Add task" at the bottom of each column; "Add column" at the end (before the Done ones). Column menu: rename (or double-click), category, move, remove.
- **List:** grouped by status (every status shown, each ending with its own "Add task"); drag to reorder or move across groups; a checkbox moves a task to the first Done status (or back to the first To do).
- **Card / row:** labels, title, priority (High/Medium/Low), due date (red when late), checklist progress from `- [ ]` items, comment count; done statuses strike the title. A "⋯" on hover and right click: Open, Move to, Delete (with Undo). Delete/Backspace on a focused card deletes it.
- **Labels:** free words (up to 8 per task, 1–24 characters) as colored chips; the color comes from the label's name, so a label looks the same everywhere.
- **Filter:** a "Filter" button with the active count opens a popover: text, Status, Priority, Due (Late, Next 7 days, With / No due date), Labels. Criteria combine with AND, choices within one with OR. Active ones show as removable chips with "n of total" and "Clear filters".
- **Create** is a dialog with every field (title, rich description, status, priority, due, labels): "New task", the C key or a column's "Add task". Ctrl/Cmd+Enter creates; Esc keeps the draft for the project ("Draft kept"). The toast offers "Open".
- **Viewing a task:** a click anywhere opens a **quick view modal** with everything the page has (top bar: crumbs, open full page, copy link, delete, close; Esc or a click outside closes). It opens with a uniform scale (92% → 100%) from the clicked point with a fade, 0.32 s; "Open full page" grows it over the content area into the page with no visible shift.
- **The task page (`/projects/<id>/tasks/<task>`):** labels, title (edit in place), status picker, "updated …"; the description, formatted and read first (ticking a checklist item saves at once; "Edit" or double-click opens the editor with Save/Discard and Ctrl+Enter); comments, newest first (composer with the user's photo, Ctrl+Enter; edit and delete with Undo; "created the task …" at the end). Side "Details": status, priority, due, labels, created, updated. Fields save as soon as they change.

## Notes (`/projects/<id>/notes/<folder>/<name>`)

- **One framed workspace that fills the window below the tabs:** the tree on the left at full height, the open note on the right; each scrolls on its own and the page never scrolls.
- **Tree:** search (titles and content, accents and case ignored, the matching line with the query marked); "New note" and "New folder" (in the open note's folder); folders first, then notes; folders open and close (kept per project); "⋯" and right click (New note here, New folder here, Rename, Delete with Undo); drag to reorder within a folder, move into another folder (a closed folder opens after a moment) or to the top level.
- **The open note:** a top bar with the path, "Saved / Unsaved / Saving…" and Delete; the formatting toolbar; a full-width sheet with the big title (the file name, edited in place; the rename happens on leaving the field) and the text. A click anywhere on the sheet puts the cursor in the text. **It saves by itself about 1 s after typing stops** and on leaving the note; a save over a file changed elsewhere is refused and the toast offers "Keep mine" or "Load theirs"; a change from outside shows live when nothing is pending.
- **Images:** paste, drop or the toolbar; stored as uploaded and linked relative to the note so any editor shows them.
- A new note is "Untitled" with the title selected. Without a note in the address, the last one opened in that project, else the newest.
- **Note quick view** (`NoteModal`): from the Home or the Overview, a modal with full editing and the TaskModal's motion and top bar.

## Tasks and notes without a project

- Tasks and notes do not require a project. Each area has a loose scope (shown with an Inbox icon as "No project"), stored in the same format and synced. They work everywhere: global Tasks and Notes, Quick note (default target), Home widgets, quick views (crumbs › Tasks|Notes › No project).

## Global Tasks (`/tasks`) and Notes (`/notes`)

- **Tasks:** every task of the loose scope and all non-archived projects, grouped by Project (default, each group ending with "+ Add task"), by Status category (drag to reorder and across categories), or Flat. Toolbar: search, project filter, the filter popover, sort (Manual, Status, Priority, Due date, Updated; kept), active filter chips, "+ New task" (offers "No project" first). In Manual sort rows reorder by drag in every view. Rows have a done checkbox and open the quick view.
- **Notes:** the same framed two-pane workspace as a project's Notes: sections for "No project" and each project (respecting the project filter and search), each with its real tree (drag across folders and projects, context menus, rename, delete with Undo); the right pane edits the selected note in place, with actions to open the quick view or the project.

## Settings (`/settings`)

- Three tabs: **Profile** (photo, name, Preferences: language and theme), **Areas** (per area: Identity and Focus), **General** (This machine, AI model, Sync). The tab is in the address.
- Cards with the title and description on the left (up to 24rem) and the fields on the right, at the content's full width; each card has its own Save and Discard.
- **Photo:** upload by button, click or drop; a crop dialog first (round mask, drag, zoom by slider, buttons or wheel; Enter uses it, Esc cancels).
- **Areas tab:** the list on the left (mark, name, project count; click to pick, drag to reorder, "Add area"), the picked area's Identity (name, color, icon, remove only when empty and not the last) and Focus on the right.
- **This machine:** its name (empty = the computer's hostname), shown in the sidebar, in "updated … on" and in sync commits.
- **AI model** (per machine): provider chips (Local with address and "Detect" for local servers; OpenAI, Anthropic, Gemini, OpenRouter, Other); the model from the provider's list (searchable; a saved model stays even when not listed). The API key is write-only: kept in the OS keychain or read from an environment variable, never written to a file; without a keychain (e.g. WSL) the card names the variable to set. With a hosted provider the card lists what may be sent: name, description, tasks and, only when the model asks, the activity log, comments, notes and git history (never file contents). With Local, nothing leaves the machine.
- **Updates:** the version on this machine ("running from source" when it is), the last check ("Up to date · checked 5 minutes ago", or the failure), "Check now", and when a newer version exists a box with **Update** (installed forge; the git steps from source) and a link to the release notes. "Check automatically" (default on) with the interval (30 minutes, hour, 6 or 12 hours, day (default), week); automatic checks run only in an installed forge.
- **Sync:** off: the repository address and "Turn on sync"; on: the address, Auto-sync (default on) with the check interval (1–120 minutes), "Synced … ago", changes waiting, "Sync now". Forge uses the user's own git credentials. A conflict loses nothing; the toast asks "Keep this machine's" or "Keep the other's".

## Text editing

- Text is edited formatted, never as raw markdown; the file stays plain markdown (`*` lists come back as `-`). Task descriptions, comments, notes and the Quick note share one editor.

## Agents (MCP)

- Any agent with the `forge` MCP server (registered by the installer or `forge mcp install`) can, in a conversation, see the projects, their status and summary, tasks, comments, activity and notes, and create or change tasks, comments, notes and projects. What an agent changes is logged like a change in the UI (on this machine, by the user) and shows live in an open page. **Every feature is reachable through MCP** (D194).

## Updates

- When a newer release exists, the page shows "Forge X is available" with **Update** and **Dismiss**, once per version until dismissed. **Update** shows its progress in the same toast, Forge restarts in place and the page reloads (D206); a failure says why and offers to try again. Forge never updates by itself. The page asks the server every 5 minutes; the server asks GitHub only on its interval.

## Software factory: intents

In Portuguese an intent is a **demanda** and a workflow profile a **perfil**; the profiles' names stay in English. The UI never says "PRD": the stage and its document are **Requirements** (Requisitos).

- **An intent** is a piece of work on its way through the factory: it starts from an idea, a task or a GitHub or GitLab issue and goes through stages (Triage, Interview, Requirements, then Spec, Construction and Closing, shown as "not available yet"). Each stage has one of seven states: pending, running, waiting for you, changes requested, blocked, done, skipped.
- **Where:** the sidebar's Intents (`/intents`) lists the intents of the current area; a project's Intents tab lists its own. Those waiting for the user come first; canceled ones are hidden behind a button.
- **New intent:** in `/intents` the project comes first, and nothing else shows until it is chosen (a project's own tab already knows it). The dialog starts from an idea, the default (only its description; the title comes from its first sentence), from an open task, or from an issue: one of the open issues of the project's repos, with a search, or a pasted link. The issue is copied as it is then, with its comments, and never written to; an issue with an intent in progress opens that one. When `gh` or `glab` is missing, not logged in or has no access, the dialog says which and what to run. A project without a folder on this machine cannot start one: the dialog asks for it right there (typed or chosen with "Browse"), saves it in the project and goes on, keeping what was written. A task's "Start an intent" and the intent's page ask the same way.
- **The agent inside the page:** Claude Code runs in the page, with the user's own plan and no terminal. Creating an intent starts it. In place of the stage's action, the page says what it is doing, with **Stop**; at the side is the conversation, where the user can write at any time (while it works, the message waits for the step to end). After the user decides or answers on the page, it goes on by itself until it needs them again. When it stopped, failed or Forge restarted, a card says so, with **Go on** in the same conversation. The panel shows the plan's usage, warns when it answers with an API key, and has a button to go on in a terminal. If a terminal is already on the intent, it asks before starting.
- **Opening the agent in a terminal** (every agent; for Claude Code, a second option): creating an intent opens a terminal in the project's folder with the chosen agent (the last one used in the project comes selected; "Only create" is an option). If the terminal does not open, the intent stays and its page shows the command to copy. An agent without Forge's MCP server cannot be opened: the page shows the command that registers it.
- **On a task** (page and quick view), the details show **Start intent**, a menu with the agents, or a link to the active intent with its stage. A task without a project says to move it to one.
- **Triage:** the agent reads the starting point and the code and suggests a profile (Bugfix, Express, Refactor, Feature, Exploration), a type of change and a title, with the reason. The user confirms or changes them, on the page or by answering in the chat. Only Feature goes on for now; the others are recorded.
- **Large ideas:** when the idea holds several results that could be used and approved separately, the agent says it is large and the triage puts **Split into several intents** first; the same choice is on every triage, except in an intent that came from a split. The agent then asks questions in rounds (each with a recommended answer, others to choose, a free one, or "leave it out for now"), answered on the page or in the chat, some here and some there. It proposes an overview and a list, which the user edits on the page (title, description, profile, type, dependencies, order, remove and merge with Undo) and confirms with **Create N intents**. A list the agent sends while the user edits does not replace it: the page offers it. "Keep it as one intent" goes back while nothing was created. After an answer on the page, the page says the agent can go on and that an open terminal can be told to continue.
- **A divided intent** shows its overview, how many of its intents are done, and those by phase: which can start, which wait and for what. **Add another** starts a new one under it. In the lists they show right under it. Its intents come with their suggestion, confirmed on the page without opening an agent, and none asks for attention on Home by itself. Canceling the divided one leaves them.
- **Relations:** an intent can depend on others of its project; a circle is refused, naming it. It goes up to its approved requirements and then waits, unless the user chooses "Go on without waiting". When what it depends on is canceled, the page says so and offers both ways out.
- **An intent's page** opens with what it waits for and its action: open the agent, continue in the chat, confirm the profile. After 15 minutes without a sign it says the agent may have stopped. Also there: title, stage, profile, last activity (when, through what, on which machine), where it started from, its history, and the stages at the side with what happens in the current one.
- **Cancel** asks for a second click on the same button and offers Undo; the intent stays readable and can be reopened at the same stage. Its task is not changed.
- **Home:** an intent waiting for the user or blocked shows first in Project alerts, with what it waits for.
