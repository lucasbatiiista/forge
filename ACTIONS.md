# Actions

Everything Forge does, for the app, the terminal and the agents. Written from the engine's catalogue (`crates/forge-engine/src/actions/`) by `tests/types.rs`: change it there.

## home

### What changes

Told as it happens, from whichever entry.

- App: `call("home.watch", …)`
- Terminal: no: forge, the terminal's own screen, shows what changes; a command answers once
- Agents: no: an agent reads what it needs when it needs it; nothing can be told to it between two of its calls

### The Home

The projects of the current area, with what needs attention.

- App: `call("home.get", …)`
- Terminal: `forge home get`
- Agents: `overview`, which takes nothing

### Every task

The board of every project and of the tasks without one, and the latest comments.

- App: `call("home.tasks", …)`
- Terminal: `forge home tasks`
- Agents: `list_tasks`, which takes `project`, `category`, `status`, `label`, `query`, `made_by`, `include_done`, `limit`

### Recent notes

The notes changed last, from every project, and how many each has.

- App: `call("home.notes", …)`
- Terminal: `forge home notes`
- Agents: no: it is how the app draws its Home; list_tasks, list_notes and get_activity give the same
- Takes `limit`: At most this many (default 40, max 500)

### Activity everywhere

What changed in every project, newest first.

- App: `call("home.activity", …)`
- Terminal: `forge home activity`
- Agents: `get_activity`, which takes `project`, `limit`, `before`
- Takes `limit`: At most this many (default 60, max 500)

## project

### List projects

Every project, the archived ones too, with what needs attention.

- App: `call("project.list", …)`
- Terminal: `forge project list`
- Agents: `list_projects`, which takes `status`, `area`

### Create a project

Create a project with a name and a one-sentence description.

- App: `call("project.create", …)`
- Terminal: `forge project create`
- Agents: `create_project`, which takes `name`, `description`, `status`, `deadline`, `area`, `id`
- Takes `name`, needed: Up to 80 characters
- Takes `description`, needed: One sentence
- Takes `status`: How it starts
- Takes `deadline`: YYYY-MM-DD
- Takes `area`: Area id
- Takes `id`: Lowercase letters, numbers and hyphens; left out, made from the name

### Change a project

Change its name, status, deadline or who it waits on; what is left out stays.

- App: `call("project.update", …)`
- Terminal: `forge project update`
- Agents: `update_project`, which takes `project`, `status`, `waiting_on`, `deadline`, `name`
- Takes `project`, needed: Project id or name
- Takes `name`: Up to 80 characters
- Takes `status`: Waiting needs waitingOn
- Takes `waitingOn`: Who or what it waits on
- Takes `deadline`: YYYY-MM-DD
- Takes `headline`: The summary's one line
- Takes `summary`: The summary's text, in markdown
- Takes `mtime`: When it was read: refused when it changed since

### Change a project's id

Change the id of a project: its folder and everything that points to it follow. Only when the user asked for it; to change the name, use update_project.

- App: `call("project.rename-id", …)`
- Terminal: `forge project rename-id`
- Agents: `rename_project_id`
- Takes `project`, needed: Project id or name
- Takes `id`, needed: Lowercase letters, numbers and hyphens

### Move a project to an area

Move a project to another area.

- App: `call("project.set-area", …)`
- Terminal: `forge project set-area`
- Agents: `set_project_area`
- Takes `project`, needed: Project id or name
- Takes `area`, needed: Area id (see list_areas)

### Order the projects

Set the order in which projects show, by id, across every status.

- App: `call("project.order", …)`
- Terminal: `forge project order`
- Agents: `order_projects`
- Takes `order`, needed: Project ids, in order

### A project's settings

Its description, repos, implementation folder, what syncs, and where its intents' requirements go.

- App: `call("project.settings", …)`
- Terminal: `forge project settings`
- Agents: `get_project_settings`
- Takes `project`, needed: Project id or name

### Change a project's settings

Change the settings of a project; what is left out stays. Lists replace the whole one: read get_project_settings first.

- App: `call("project.save-settings", …)`
- Terminal: `forge project save-settings`
- Agents: `save_project_settings`
- Takes `project`, needed: Project id or name
- Takes `description`: One sentence, up to 500 characters
- Takes `repos`: The whole list: one left out is taken from the project (its folder stays)
- Takes `folder`: The implementation folder on this machine; null: none
- Takes `sync`: What goes to the user's other machines: everything, only the summary, or nothing
- Takes `documents`: Where the next intents keep their requirements; null: in Forge
- Takes `summaryTtl`: Minutes a summary holds; null: as the general setting says
- Takes `review`: Null in one of them: as the general setting says

### Find the repos of a folder

The git repositories in a folder of this machine, up to two levels deep, with their remotes; it changes nothing.

- App: `call("project.detect-repos", …)`
- Terminal: `forge project detect-repos`
- Agents: `detect_project_repos`
- Takes `project`, needed: Project id or name
- Takes `folder`, needed: Path of the folder on this machine

### A project's activity

What changed in it, newest first.

- App: `call("project.activity", …)`
- Terminal: `forge project activity`
- Agents: `get_activity`, which takes `project`, `limit`, `before`
- Takes `project`, needed: Project id or name
- Takes `limit`: At most this many (default 50, max 500)
- Takes `before`: Only before this ISO time, to page back

### Change a project's image

Use an image of this machine as the project's, only when the user asked for it.

- App: `call("project.set-image", …)`
- Terminal: `forge project set-image`
- Agents: `set_project_image`
- Takes `project`, needed: Project id or name
- Takes `source`: Path of a PNG, JPEG, WebP or GIF on this machine; its middle is used

### Remove a project's image

Go back to the project's initials.

- App: `call("project.remove-image", …)`
- Terminal: `forge project remove-image`
- Agents: `remove_project_image`
- Takes `project`, needed: Project id or name

### A project's image

The image itself.

- App: `call("project.image", …)`
- Terminal: `forge project image`
- Agents: no: it is the file image.webp of the project's folder, which an agent opens by itself
- Takes `project`, needed: Project id or name

## area

### List areas

The areas, what each holds, and the one chosen on this machine.

- App: `call("area.list", …)`
- Terminal: `forge area list`
- Agents: `list_areas`, which takes nothing

### Change the areas

Save the whole list of areas, in its order, as it should be: one without an id is new, and one left out is removed, which is refused while it holds something. Read list_areas first and send back every area to keep.

- App: `call("area.save", …)`
- Terminal: `forge area save`
- Agents: `save_areas`
- Takes `areas`, needed: Every area, in order

### Choose the current area

The area the app and the terminal show on this machine, or "all".

- App: `call("area.choose", …)`
- Terminal: `forge area choose`
- Agents: `choose_area`
- Takes `area`, needed: Area id, or "all"

## task

### The board

A project's statuses and tasks.

- App: `call("task.list", …)`
- Terminal: `forge task list`
- Agents: `list_tasks`, which takes `project`, `category`, `status`, `label`, `query`, `made_by`, `include_done`, `limit`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).

### Create a task

Create a task; without a status it lands in the first To do one.

- App: `call("task.create", …)`
- Terminal: `forge task create`
- Agents: `create_task`, which takes `project`, `title`, `description`, `status`, `priority`, `due`, `labels`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `title`: Title, up to 200 characters; optional when there is a description
- Takes `body`: Description in markdown; `- [ ]` lines become a checklist
- Takes `column`: Status id, or "" for none
- Takes `priority`: Priority
- Takes `due`: Due date, YYYY-MM-DD
- Takes `labels`: Up to 8 labels, 1–24 characters each
- Takes `order`: Its place in the status: a number between the ones of its neighbors

### Change a task

Change a task; what is left out stays.

- App: `call("task.update", …)`
- Terminal: `forge task update`
- Agents: `update_task`, which takes `project`, `task`, `title`, `description`, `status`, `priority`, `due`, `labels`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `task`, needed: Task id (from list_tasks)
- Takes `title`: Title, up to 200 characters; optional when there is a description
- Takes `body`: Description in markdown; `- [ ]` lines become a checklist
- Takes `column`: Status id, or "" for none
- Takes `priority`: Priority
- Takes `due`: Due date, YYYY-MM-DD
- Takes `labels`: Up to 8 labels, 1–24 characters each
- Takes `order`: Its place in the status: a number between the ones of its neighbors
- Takes `baseBody`: The description this change was written on: refused when it is another by now

### Delete a task

Delete a task, only when the user asked for it. It goes to the trash of this machine with its comments kept, and restore_task brings it back.

- App: `call("task.delete", …)`
- Terminal: `forge task delete`
- Agents: `delete_task`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `task`, needed: Task id (from list_tasks)

### Restore a task

Bring back a deleted task, with its comments.

- App: `call("task.restore", …)`
- Terminal: `forge task restore`
- Agents: `restore_task`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `trash`, needed: What the deletion answered, or list_trash shows

### Change the statuses

Save a board's whole list of statuses, in order. One left out is removed: when it has tasks, say in move_to where they go.

- App: `call("task.statuses", …)`
- Terminal: `forge task statuses`
- Agents: `save_task_statuses`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `columns`, needed: Every status, in order
- Takes `moveTo`: The status that takes the tasks of the ones removed
- Takes `looseAt`: Where the tasks without a status show, from 0

## comment

### A task's comments

The comments of a task, oldest first.

- App: `call("comment.list", …)`
- Terminal: `forge comment list`
- Agents: `get_task`, which takes `project`, `task`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `task`, needed: Task id (from list_tasks)

### Comment on a task

Add a comment, signed with the user's name and this machine.

- App: `call("comment.add", …)`
- Terminal: `forge comment add`
- Agents: `add_comment`, which takes `project`, `task`, `text`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `task`, needed: Task id (from list_tasks)
- Takes `body`, needed: In markdown

### Edit a comment

Replace the text of a comment.

- App: `call("comment.edit", …)`
- Terminal: `forge comment edit`
- Agents: `edit_comment`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `task`, needed: Task id (from list_tasks)
- Takes `comment`, needed: Comment id (from get_task)
- Takes `body`, needed: The whole new text, in markdown

### Delete a comment

Delete a comment, only when the user asked for it. It goes to the trash of this machine, and restore_comment brings it back.

- App: `call("comment.delete", …)`
- Terminal: `forge comment delete`
- Agents: `delete_comment`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `task`, needed: Task id (from list_tasks)
- Takes `comment`, needed: Comment id (from get_task)

### Restore a comment

Bring back a deleted comment.

- App: `call("comment.restore", …)`
- Terminal: `forge comment restore`
- Agents: `restore_comment`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `trash`, needed: What the deletion answered, or list_trash shows

## trash

### What can be restored

What was deleted from a project on this machine, newest first: tasks, comments, notes, files and intents, each with what brings it back.

- App: `call("trash.list", …)`
- Terminal: `forge trash list`
- Agents: `list_trash`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).

## note

### List notes

The notes and folders of a project, their order, and the paths that could not be read.

- App: `call("note.list", …)`
- Terminal: `forge note list`
- Agents: `list_notes`, which takes `project`, `made_by`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).

### Read a note

The text of a note.

- App: `call("note.get", …)`
- Terminal: `forge note get`
- Agents: `read_note`, which takes `project`, `path`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`, needed: Path from list_notes, e.g. "ideas/roadmap.md"; a folder has no ".md"

### Search notes

Title and text, accents and case ignored.

- App: `call("note.search", …)`
- Terminal: `forge note search`
- Agents: `search_notes`, which takes `query`, `project`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `query`, needed: Text to look for

### Create a note

Create a note; its file is named after its title.

- App: `call("note.create", …)`
- Terminal: `forge note create`
- Agents: `create_note`, which takes `project`, `path`, `text`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`, needed: Its folder and title
- Takes `body`: The note in markdown
- Takes `title`: Its title, when it is not the end of the path

### Save a note

Replace the text of a note; refused when it changed since the version given.

- App: `call("note.save", …)`
- Terminal: `forge note save`
- Agents: `save_note`, which takes `project`, `path`, `text`, `version`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`, needed: Path from list_notes, e.g. "ideas/roadmap.md"; a folder has no ".md"
- Takes `body`, needed: The whole text, in markdown
- Takes `base`: The version it was written on (mtime)

### Create a folder of notes

Create a folder among a project's notes.

- App: `call("note.folder", …)`
- Terminal: `forge note folder`
- Agents: `create_note_folder`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`, needed: The folder, e.g. "ideas" or "ideas/2027"

### Move or rename a note

Rename or move a note or a folder of notes inside a project. A title renames the note and its file; the answer has the path it ends with.

- App: `call("note.move", …)`
- Terminal: `forge note move`
- Agents: `move_note`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `from`, needed: Path it has now, from list_notes
- Takes `to`, needed: The new path, with its folder
- Takes `title`: The note's new title
- Takes `order`: The names in the folder it goes to, in order, with it

### Move a note to another project

Move a note or a folder of notes to another project, or out of any, with the images it has.

- App: `call("note.transfer", …)`
- Terminal: `forge note transfer`
- Agents: `transfer_note`
- Takes `fromProject`, needed: Where it is: a project or a loose scope
- Takes `from`, needed: Path it has now, from list_notes
- Takes `toProject`, needed: Where it goes: a project or a loose scope
- Takes `to`, needed: The new path, with its folder
- Takes `order`: The names in the folder it goes to, in order, with it

### Order notes

Set the order in which the notes and folders of one folder show; an empty list drops it.

- App: `call("note.order", …)`
- Terminal: `forge note order`
- Agents: `order_notes`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `dir`: The folder; left out, the top
- Takes `order`, needed: Names in that folder, without its path

### Delete a note

Delete a note, or a folder of notes with everything in it, only when the user asked for it. It goes to the trash of this machine, and restore_note brings it back.

- App: `call("note.delete", …)`
- Terminal: `forge note delete`
- Agents: `delete_note`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`, needed: Path from list_notes, e.g. "ideas/roadmap.md"; a folder has no ".md"

### Restore a note

Bring back a deleted note or folder of notes.

- App: `call("note.restore", …)`
- Terminal: `forge note restore`
- Agents: `restore_note`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `trash`, needed: What the deletion answered, or list_trash shows
- Takes `path`, needed: The path the deletion answered, or list_trash shows

### Put an image with the notes

Keep an image among a project's notes: a PNG, JPEG, WebP or GIF of this machine, under 10 MB. The answer has the path to link it by, relative to the notes' folder; a note in a folder needs "../" for each level.

- App: `call("note.add-image", …)`
- Terminal: `forge note add-image`
- Agents: `add_note_image`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `note`: The note it is for, which names it
- Takes `source`: Full path of the image on this machine
- Takes `type`: For one that is sent: image/png…

### An image of the notes

The image itself, by its name.

- App: `call("note.image", …)`
- Terminal: `forge note image`
- Agents: no: list_saved_files says where each image is, and the agent opens it by itself
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `name`, needed: Its name

## file

### A project's files

The files kept with a project, the rest of its folder, and where both are.

- App: `call("file.list", …)`
- Terminal: `forge file list`
- Agents: `list_saved_files`, which takes `project`, `query`, `made_by`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).

### Every project's files

The same, for every project and for none.

- App: `call("file.all", …)`
- Terminal: `forge file all`
- Agents: `list_saved_files`, which takes `project`, `query`, `made_by`

### The implementation folder

One folder of where a project's code is, without .git and node_modules.

- App: `call("file.code", …)`
- Terminal: `forge file code`
- Agents: no: an agent reads the code with its own tools; get_project says where it is
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `dir`: A folder inside it; left out, its top

### Save a file with a project

Copy a file of this machine into the files a project keeps in Forge; the original stays.

- App: `call("file.add", …)`
- Terminal: `forge file add`
- Agents: `save_file`, which takes `project`, `source`, `folder`, `name`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `source`: Path of the file on this machine
- Takes `folder`: One of the project's folders; left out, the top
- Takes `name`: Name to give it, with its extension; left out, the file's own
- Takes `size`: For one that is sent: how many bytes it has

### A file's bytes

The file itself, or a part of it, for the app to show or download.

- App: `call("file.read", …)`
- Terminal: `forge file read`
- Agents: no: list_saved_files says where each file is, and the agent opens it by itself
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`, needed: Path from list_saved_files
- Takes `range`: bytes=from-to
- Takes `download`
- Takes `lasting`: Its address says which version it is

### Create a folder for files

Create a folder among a project's files; the one it goes in must exist.

- App: `call("file.folder", …)`
- Terminal: `forge file folder`
- Agents: `create_file_folder`, which takes `project`, `path`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`, needed: The folder, e.g. "references/city"

### Move or rename a file

Rename or move a file or folder kept with a project; refused when the new name is taken.

- App: `call("file.move", …)`
- Terminal: `forge file move`
- Agents: `move_saved_file`, which takes `project`, `from`, `to`, `to_project`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `from`, needed: Path it has now, from list_saved_files
- Takes `to`, needed: The new path, with its folder (which must exist) and extension
- Takes `order`: The names in the folder it goes to, in order, with it

### Move a file to another project

Move a file or folder to another project, or out of any.

- App: `call("file.transfer", …)`
- Terminal: `forge file transfer`
- Agents: `move_saved_file`, which takes `project`, `from`, `to`, `to_project`
- Takes `fromProject`, needed: Where it is: a project or a loose scope
- Takes `from`, needed: Path it has now, from list_saved_files
- Takes `toProject`, needed: Where it goes: a project or a loose scope
- Takes `to`, needed: The new path, with its folder (which must exist) and extension
- Takes `order`: The names in the folder it goes to, in order, with it

### Order files

Set the order in which the files and folders of one folder show; an empty list drops it.

- App: `call("file.order", …)`
- Terminal: `forge file order`
- Agents: `order_saved_files`, which takes `project`, `folder`, `names`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `dir`: The folder; left out, the top
- Takes `order`, needed: Names in that folder, without its path

### Delete a saved file

Delete a file, or a folder with everything in it, from those a project keeps in Forge, only when the user asked for it. It goes to the trash of this machine, and restore_saved_file brings it back.

- App: `call("file.delete", …)`
- Terminal: `forge file delete`
- Agents: `delete_saved_file`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`, needed: Path from list_saved_files

### Restore a saved file

Bring back a deleted file or folder.

- App: `call("file.restore", …)`
- Terminal: `forge file restore`
- Agents: `restore_saved_file`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `trash`, needed: What the deletion answered, or list_trash shows
- Takes `path`, needed: The path the deletion answered, or list_trash shows

### Show it on the screen

Open the system's file manager at a file or folder of a project; the file itself is never opened.

- App: `call("file.reveal", …)`
- Terminal: `forge file reveal`
- Agents: `reveal_file`, which takes `project`, `path`
- Takes `project`, needed: Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas ("_general" for the first area).
- Takes `path`: Left out: the project's folder in Forge

## home

### Where you left off

The unfinished things last worked on in the current area, and what to start when there are few.

- App: `call("home.resume", …)`
- Terminal: `forge home resume`
- Agents: `overview`, which takes nothing

## intent

### The intents

The intents of a project, or of the current area's projects.

- App: `call("intent.list", …)`
- Terminal: `forge intent list`
- Agents: `list_intents`, which takes `project`, `include_canceled`, `made_by`
- Takes `project`: Left out: every project of the current area

### An intent

One intent with its history, answers, facts and, when divided, its own intents.

- App: `call("intent.get", …)`
- Terminal: `forge intent get`
- Agents: `get_intent`, which takes `intent`, `project`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Start an intent

From an idea, a task or an issue; the one already in progress for it comes back instead.

- App: `call("intent.create", …)`
- Terminal: `forge intent create`
- Agents: `create_intent`, which takes `project`, `task`, `title`, `idea`, `issue`, `parent`, `depends_on`, `profile`, `type`
- Takes `project`, needed: Project id or name
- Takes `task`: Task id the intent starts from (from list_tasks)
- Takes `title`: Short title. Optional: without it, the task's title or the start of the idea is used
- Takes `idea`: What the user wants to solve, in their words (markdown); only without a task or an issue
- Takes `issue`: Link of the GitHub or GitLab issue the intent starts from (from list_issues, or given by the user)
- Takes `parent`: A split intent this one is another delivery of
- Takes `depends_on`: Intents that have to be ready before this one is built, by number or name
- Takes `profile`: Workflow profile the user confirmed
- Takes `type`: Kind of change the user confirmed

### Decide

The user's answer to what an intent waits for: the triage, a split, the requirements, the Spec, how much they take part, the work plan.

- App: `call("intent.decide", …)`
- Terminal: `forge intent decide`
- Agents: `record_decision`, which takes `intent`, `project`, `what`, `verdict`, `profile`, `type`, `title`, `version`, `level`, `units`, `items`, `comment`, `repos`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `what`, needed: What the decision is about
- Takes `verdict`: approved (the default), split (triage only), one (split only) or changes (prd, spec and plan)
- Takes `profile`: Workflow profile the user confirmed
- Takes `type`: Kind of change the user confirmed
- Takes `title`: Title the user confirmed; leave out to keep the current one
- Takes `version`: For a split, the requirements, the Spec or the work plan: the version the user saw
- Takes `level`: For what: level. all: every technical choice goes through the user; impact: only those with impact; auto: none
- Takes `units`: For a work plan the user adjusted here: the full list as they want it
- Takes `items`: For a split: the full list the user confirmed
- Takes `comment`: For changes: what to change, in the user's words
- Takes `repos`: For a work plan: the repos to create, when the user changed them here
- Takes `hash`: The text that was read: refused when it is another by now

### Answer the questions

The user's answers to what the agent asked: some or all, and they can change until the stage ends.

- App: `call("intent.answer", …)`
- Terminal: `forge intent answer`
- Agents: `answer_questions`, which takes `intent`, `project`, `answers`, `all_recommended`, `comment`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `answers`: One per question answered: id with answer, recommended, out_of_scope or unspecified
- Takes `all_recommended`: The user accepted the recommended answer of every question still open
- Takes `comment`: Anything else the user said that should be taken into account, in their words

### Relate intents

What an intent depends on, its order, the divided one it belongs to, or going on without waiting; what is left out stays.

- App: `call("intent.relate", …)`
- Terminal: `forge intent relate`
- Agents: `set_intent_relations`, which takes `intent`, `project`, `depends_on`, `order`, `parent`, `release`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `depends_on`: The full list of intents it depends on, by number or name; [] for none
- Takes `order`: Place among the others, from 1; null for none
- Takes `parent`: The split intent it is a delivery of; null for none
- Takes `release`: true: go on without waiting for its dependencies; false: wait again

### Reopen an intent

Bring a canceled intent back to the stage it was in.

- App: `call("intent.reopen", …)`
- Terminal: `forge intent reopen`
- Agents: `reopen_intent`, which takes `intent`, `project`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Restore an intent

Bring back a deleted intent, with the canceled ones that came from it.

- App: `call("intent.restore", …)`
- Terminal: `forge intent restore`
- Agents: `restore_intent`
- Takes `project`, needed: Project id or name
- Takes `trash`, needed: What the deletion answered, or list_trash shows

### Read a document

The requirements or the Spec of an intent: a version, and what changed since another.

- App: `call("intent.document", …)`
- Terminal: `forge intent document`
- Agents: `read_spec`, which takes `intent`, `project`, `version`, `compare`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `document`, needed: Which document
- Takes `version`: Leave out for the latest
- Takes `compare`: An earlier version: adds the lines gone and new since it

### Send a document

A new version of the requirements or the Spec, whole, for the user to approve.

- App: `call("intent.submit", …)`
- Terminal: `forge intent submit`
- Agents: `submit_spec`, which takes `intent`, `project`, `text`, `base`, `requirements`, `repos`, `note`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `document`, needed: Which document
- Takes `text`, needed: The whole document in markdown, in the user's language, with the sections next_step describes
- Takes `base`, needed: The version it was made from; 0 for the first
- Takes `note`: What changed from that version, in one or two sentences for the user
- Takes `requirements`: The version of the approved requirements it answers to; not for a diagnosis or a mini-spec
- Takes `repos`: For a diagnosis or a mini-spec, in a project with more than one repo: the names of those it touches

### Suggest the type

The workflow profile, the type of change and a title, for the user to confirm.

- App: no: it is what an agent delivers at a stage; the user answers it in the app
- Terminal: `forge intent propose`
- Agents: `propose_profile`, which takes `intent`, `project`, `profile`, `type`, `title`, `reason`, `large`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `profile`, needed: Workflow profile
- Takes `type`, needed: Kind of change
- Takes `title`, needed: 3 to 8 words, up to 60 characters, in the user's language: what will exist when it is done, not their sentence
- Takes `reason`, needed: Why, in one or two sentences on one line, in the user's language
- Takes `large`: True when it holds several results that could be used and approved separately: the user is then offered to split it

### Suggest how to divide it

The overview and the list of intents a large one becomes, for the user to confirm.

- App: no: it is what an agent delivers at a stage; the user answers it in the app
- Terminal: `forge intent divide`
- Agents: `propose_split`, which takes `intent`, `project`, `overview`, `items`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `overview`, needed: What every delivery needs to know: the whole, who it is for, the decisions taken, what stays out
- Takes `items`, needed: From 2 to 20 deliveries, in the suggested order

### Suggest the work plan

The work units of an approved Spec, for the user to adjust and approve.

- App: no: it is what an agent delivers at a stage; the user answers it in the app
- Terminal: `forge intent plan`
- Agents: `propose_plan`, which takes `intent`, `project`, `units`, `repos`, `base`, `spec`, `note`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `units`, needed: Every work unit, in the suggested order
- Takes `repos`: Repos the plan needs and the project does not have: Forge creates them when the construction starts. Leave out when there is none
- Takes `base`, needed: The version of the plan it replaces; 0 for the first
- Takes `spec`, needed: The version of the approved Spec it was made from
- Takes `note`: What changed from that version, in one or two sentences for the user

## interview

### Ask the user

A round of questions, each with a recommended answer; the intent then waits.

- App: no: it is what an agent delivers at a stage; the user answers it in the app
- Terminal: `forge interview ask`
- Agents: `ask_questions`, which takes `intent`, `project`, `questions`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `questions`, needed: From 1 to 12, in the user's language

### Record what was found

What an agent found out by itself, each with where it saw it.

- App: no: it is what an agent delivers at a stage; the user answers it in the app
- Terminal: `forge interview fact`
- Agents: `record_fact`, which takes `intent`, `project`, `facts`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `facts`, needed: From 1 to 20, in the user's language

### End the interview

When nothing else is needed for the requirements; refused with a question open.

- App: no: it is what an agent delivers at a stage; the user answers it in the app
- Terminal: `forge interview close`
- Agents: `close_interview`, which takes `intent`, `project`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

## review

### Answer a review

What became of each point another agent found: corrected, or why it stays.

- App: no: it is what an agent delivers at a stage; the user answers it in the app
- Terminal: `forge review answer`
- Agents: `answer_findings`, which takes `intent`, `project`, `findings`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `findings`, needed: What became of each

## issue

### Open issues

The open issues of the project's repos, read with the user's gh or glab, each with the intent that started from it.

- App: `call("issue.list", …)`
- Terminal: `forge issue list`
- Agents: `list_issues`, which takes `project`, `query`
- Takes `project`, needed: Project id or name
- Takes `query`: Only issues that match this text

## review

### Who reviews

Whether another agent reads the documents and the code before the user, and which one, for every project.

- App: `call("review.settings", …)`
- Terminal: `forge review settings`
- Agents: `get_intent_settings`, which takes `project`

### Change who reviews

For every project; what is left out stays. One project's own is in its settings.

- App: `call("review.configure", …)`
- Terminal: `forge review configure`
- Agents: `set_intent_settings`, which takes `project`, `review_spec`, `review_requirements`, `review_code`, `review_agent`, `repo`, `path`
- Takes `spec`: Another agent reads the Spec before the user
- Takes `requirements`: The same, for the requirements
- Takes `code`: Others review each work unit built
- Takes `agent`: Who reviews: "intent", the agent of the intent, or the id of an installed one

## intent

### The next step

What to do now on an intent: the instructions of its stage, what to read and what to deliver. It marks the stage as running.

- App: no: the app starts the agent, which asks for it
- Terminal: `forge intent next`
- Agents: `next_step`, which takes `intent`, `project`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Cancel an intent

Out of the active list, and who was working on it stops; it stays readable and can be reopened.

- App: `call("intent.cancel", …)`
- Terminal: `forge intent cancel`
- Agents: `cancel_intent`, which takes `intent`, `project`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Delete an intent

Only a canceled or a done one, with the canceled ones that came from it. It goes to the trash, and restore_intent brings it back. Only when the user asked for it.

- App: `call("intent.delete", …)`
- Terminal: `forge intent delete`
- Agents: `delete_intent`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Open the agent in a window

A terminal of the system with the agent on the intent; the answer has the command, for when it does not open.

- App: `call("intent.open", …)`
- Terminal: no: the user is in a terminal already: forge continue opens the agent there
- Agents: no: opening a window is the user's act
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `agent`, needed: Which agent, by its id: claude-code, codex, antigravity…

### Run the agent in a terminal

What to run to have the agent on the intent in the terminal one is in, which it takes over.

- App: no: the app has the agent in its page, or opens it with intent.open
- Terminal: `forge continue`
- Agents: no: the terminal belongs to the user, who opens the agent in it
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `agent`: Which agent, by its id: claude-code, codex, antigravity…

## agent

### Agents to work with

Those Forge knows, whether each is installed and has Forge's tools, and the last one used in the project.

- App: `call("agent.choices", …)`
- Terminal: `forge agent choices`
- Agents: no: the user chooses who works with them; list_agents says which are installed
- Takes `project`, needed: Project id or name

## conversation

### The conversation's state

Who works on the intent inside Forge, and what it is doing.

- App: `call("conversation.get", …)`
- Terminal: `forge conversation get`
- Agents: no: it is the user's conversation with an agent inside Forge; another agent does not take part in it
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Follow the conversation

Everything said so far, then each change.

- App: `call("conversation.watch", …)`
- Terminal: no: forge, the terminal's own screen, shows it as it happens; a command answers once
- Agents: no: it is the user's conversation with an agent inside Forge; another agent does not take part in it
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Start the agent, or write to it

It starts, goes on, or gets the message when its step ends.

- App: `call("conversation.write", …)`
- Terminal: `forge conversation write`
- Agents: no: it is the user's conversation with an agent inside Forge; another agent does not take part in it
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `agent`: Which agent, by its id: claude-code, codex, antigravity…
- Takes `message`: What the user says to it
- Takes `force`: Even with a terminal already on the intent

### Stop the agent

It ends what it is doing and stops; what was recorded stays.

- App: `call("conversation.stop", …)`
- Terminal: `forge conversation stop`
- Agents: no: it is the user's conversation with an agent inside Forge; another agent does not take part in it
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Change the agent

The next one goes on from what is recorded, and gets this conversation.

- App: `call("conversation.choose", …)`
- Terminal: `forge conversation choose`
- Agents: no: it is the user's conversation with an agent inside Forge; another agent does not take part in it
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `agent`, needed: Which agent, by its id: claude-code, codex, antigravity…

## review

### Have another agent review

Another agent reads the document that waits for the user, against the project and their answers.

- App: `call("review.run", …)`
- Terminal: `forge review run`
- Agents: `review_document`, which takes `intent`, `project`, `document`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `document`, needed: Which document

## terminal

### Open the agent's terminal

The agent's own program on the intent, inside the app; or the one already open.

- App: `call("terminal.open", …)`
- Terminal: no: the user is in a terminal already: forge continue opens the agent there
- Agents: no: it is the terminal of the agent the user opened in the app; no agent types in it
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `agent`, needed: Which agent, by its id: claude-code, codex, antigravity…
- Takes `cols`
- Takes `rows`

### Follow the terminal

What it wrote so far, then each piece, as bytes.

- App: `call("terminal.watch", …)`
- Terminal: no: the user is in a terminal already: forge continue opens the agent there
- Agents: no: it is the terminal of the agent the user opened in the app; no agent types in it
- Takes `terminal`, needed: The terminal's own id, from terminal.open

### Type in the terminal

What the user typed.

- App: `call("terminal.type", …)`
- Terminal: no: the user is in a terminal already: forge continue opens the agent there
- Agents: no: it is the terminal of the agent the user opened in the app; no agent types in it
- Takes `terminal`, needed: The terminal's own id, from terminal.open
- Takes `data`, needed

### Size the terminal

How many columns and rows it shows.

- App: `call("terminal.size", …)`
- Terminal: no: the user is in a terminal already: forge continue opens the agent there
- Agents: no: it is the terminal of the agent the user opened in the app; no agent types in it
- Takes `terminal`, needed: The terminal's own id, from terminal.open
- Takes `cols`, needed
- Takes `rows`, needed

### End the terminal

The agent in it ends too.

- App: `call("terminal.stop", …)`
- Terminal: no: the user is in a terminal already: forge continue opens the agent there
- Agents: no: it is the terminal of the agent the user opened in the app; no agent types in it
- Takes `terminal`, needed: The terminal's own id, from terminal.open

## construction

### The construction

Where each work unit and the closing stand, who is at work and what stopped them.

- App: `call("construction.get", …)`
- Terminal: `forge construction get`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Try other repos

How the construction would be with these repos to create; nothing is made.

- App: `call("construction.look", …)`
- Terminal: `forge construction look`
- Agents: no: where a repo goes is the user's choice, never an agent's
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `repos`: The repos to create, when the user changed them

### Start the construction

Or go on after a stop. It answers at once, and Forge goes on by itself.

- App: `call("construction.start", …)`
- Terminal: `forge construction start`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `mode`: auto: each unit goes in by itself; review: each one waits for the user
- Takes `commands`: What prepares and checks the work, { prepare, test, checks }: of the only repo, or of each by its name
- Takes `text`: What the user says to who builds
- Takes `repos`: The repos to create, when the user changed them
- Takes `files`: The user saw what goes in the first commit of a folder that has files
- Takes `accept`: The closing goes on with what was found

### Decide on a work unit

The change that was read goes in, or back to who builds with what to change.

- App: `call("construction.decide", …)`
- Terminal: `forge construction decide`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `unit`, needed: The key of the work unit
- Takes `verdict`: approved is the default
- Takes `head`: The commits that were read: refused when they are others by now
- Takes `comment`: For changes: what to change

### Say how the whole is

The user tried it, criterion by criterion; what is wrong is corrected.

- App: `call("construction.evaluate", …)`
- Terminal: `forge construction evaluate`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `criteria`, needed: Every criterion
- Takes `head`: The commits that were tried

### Merge into the main branch

Each repo here or by a merge request; doing it again merges the open ones.

- App: `call("construction.merge", …)`
- Terminal: `forge construction merge`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `modes`: By repo: local or mr; left out, the way Forge suggests
- Takes `push`: After a merge here, also push the main branch
- Takes `confirm`: What the user confirmed to go on

### Look at the merge requests again

Whether someone merged them there.

- App: `call("construction.refresh", …)`
- Terminal: `forge construction refresh`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### Change how it goes on

auto: each unit goes in by itself; review: each one waits for the user.

- App: `call("construction.mode", …)`
- Terminal: `forge construction mode`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `mode`, needed

### Stop the construction

What was done stays, and it goes on from there.

- App: `call("construction.stop", …)`
- Terminal: `forge construction stop`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

### What was built

The change of a work unit, or of everything so far.

- App: `call("construction.diff", …)`
- Terminal: `forge construction diff`
- Agents: no: the change is in the branch build_intent names, and the agent reads it with git
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `unit`: The key of a work unit

### What happened

The log of the construction, line by line.

- App: `call("construction.log", …)`
- Terminal: `forge construction log`
- Agents: `build_intent`, which takes `intent`, `project`, `action`, `mode`, `unit`, `head`, `comment`, `criteria`, `merge_mode`, `push`, `after`
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.
- Takes `after`: From this line on
- Takes `unit`: Only of one work unit

### The log as a file

Everything that happened, to keep or to study.

- App: `call("construction.record", …)`
- Terminal: `forge construction record`
- Agents: no: build_intent gives the log
- Takes `intent`, needed: Intent number or full name, e.g. "0012" or "0012-monthly-transactions" (from list_intents)
- Takes `project`: Project id or name. Leave out when only one project has that intent.

## profile

### The user

The user's name, photo and general limits.

- App: `call("profile.get", …)`
- Terminal: `forge profile get`
- Agents: `get_profile`

### Change the user's name or limits

Change the user's name, or the limits of the areas without their own.

- App: `call("profile.save", …)`
- Terminal: `forge profile save`
- Agents: `save_profile`
- Takes `name`: Up to 40 characters
- Takes `limits`: What is left out stays

### Change the user's photo

Use an image of this machine as the user's photo, only when the user asked for it.

- App: `call("profile.set-photo", …)`
- Terminal: `forge profile set-photo`
- Agents: `set_profile_photo`
- Takes `source`: Path of a PNG, JPEG, WebP or GIF on this machine; its middle is used

### Remove the user's photo

Go back to the user's initials.

- App: `call("profile.remove-photo", …)`
- Terminal: `forge profile remove-photo`
- Agents: `remove_profile_photo`

### The user's photo

The image itself.

- App: `call("profile.photo", …)`
- Terminal: `forge profile photo`
- Agents: no: it is the file avatar.webp of the home, which an agent opens by itself

## machine

### This machine

Its name in Forge, and what closing the window does.

- App: `call("machine.get", …)`
- Terminal: `forge machine get`
- Agents: `get_machine`

### Change this machine

Change this machine's name, shown in what is done on it, or what closing the window does.

- App: `call("machine.save", …)`
- Terminal: `forge machine save`
- Agents: `save_machine`
- Takes `name`: Up to 40 characters; empty: the system's own
- Takes `closeToTray`: Whether closing the window leaves the app in the system's tray (the default) instead of ending it

## data

### The folder of the data

Where Forge keeps the user's data on this machine, and whether it can change.

- App: `call("data.folder", …)`
- Terminal: `forge data folder`
- Agents: `get_data_folder`

### Open the folder of the data

Open the folder with the user's data in the system's file manager.

- App: `call("data.open", …)`
- Terminal: `forge data open`
- Agents: `open_data_folder`

### What a new folder for the data would be

The whole path the data would go to, and whether data of Forge is already there; nothing changes.

- App: `call("data.check", …)`
- Terminal: `forge data check`
- Agents: `check_data_folder`
- Takes `path`, needed: Full path of the folder that will hold .forge, or of one that is Forge's already

### Move the data to another folder

Take all of the user's data to another folder of this machine and use it from there, only when the user asked for it. The old folder goes away once everything arrived.

- App: `call("data.move", …)`
- Terminal: `forge data move`
- Agents: `move_data_folder`
- Takes `path`, needed: Full path of the folder that will hold .forge, or of one that is Forge's already
- Takes `useExisting`: When data of Forge is already there: use it as it is, and leave the current data where it is

### What can be cleared

Each part of the user's data that can be cleared, how much there is of it and what must go along, and whether the data is also in a repository of the sync; nothing changes.

- App: `call("data.clear-preview", …)`
- Terminal: `forge data clear-preview`
- Agents: `preview_clear_data`

### Clear the user's data or settings

Delete for good the parts of the user's data that they chose: there is no trash and no way back. Only when the user asked to clear their data: show them what preview_clear_data says first, and let them say which parts go and type the confirmation themselves. With sync on and kept, what is deleted also goes from their other machines.

- App: `call("data.clear", …)`
- Terminal: `forge data clear`
- Agents: `clear_data`
- Takes `parts`, needed: What goes, by the ids of the preview; "all" for everything
- Takes `confirm`, needed: What the user typed: clear data
- Takes `loseUnsaved`: Also delete the folders of intents with changes in no commit; without it they are refused

## home

### The Home's layout

Where each widget is.

- App: `call("home.layout", …)`
- Terminal: no: the places of the widgets are only seen in the app
- Agents: no: the places of the widgets are only seen in the app

### Save the Home's layout

Where each widget is.

- App: `call("home.save-layout", …)`
- Terminal: no: the places of the widgets are only changed by dragging them in the app
- Agents: no: the places of the widgets are only changed by dragging them in the app
- Takes `layout`, needed: The widgets of each width

### The Home's Tasks widget

How it groups, sorts and filters.

- App: `call("home.tasks-widget", …)`
- Terminal: no: it is how one widget of the app shows its tasks
- Agents: no: it is how one widget of the app shows its tasks

### Change the Home's Tasks widget

How it groups, sorts and filters.

- App: `call("home.save-tasks-widget", …)`
- Terminal: no: it is how one widget of the app shows its tasks
- Agents: no: it is how one widget of the app shows its tasks
- Takes `choices`, needed: What changes

## summary

### How long a summary holds

For the projects without their own, in minutes; 0: only when asked.

- App: `call("summary.validity", …)`
- Terminal: `forge summary validity`
- Agents: `set_summary_validity`, which takes `minutes`, `project`

### Set how long a summary holds

For the projects without their own.

- App: `call("summary.set-validity", …)`
- Terminal: `forge summary set-validity`
- Agents: `set_summary_validity`, which takes `minutes`, `project`
- Takes `minutes`, needed: 5 to 43200, or 0 for only when asked

## folder

### Whether there is a folder dialog

Whether this system has one.

- App: `call("folder.can-pick", …)`
- Terminal: no: a path is typed in the terminal
- Agents: no: an agent gives the path of a folder

### Choose a folder

The system's folder dialog; null when it was closed without choosing.

- App: `call("folder.pick", …)`
- Terminal: no: a path is typed in the terminal
- Agents: no: an agent gives the path of a folder
- Takes `title`: What it is for
- Takes `start`: Where it opens

## model

### The AI model

What Forge asks on this machine when it needs an AI, where its key is (never the key), and what can be chosen.

- App: `call("model.get", …)`
- Terminal: `forge model get`
- Agents: `get_ai_model`, which takes nothing

### Choose the AI model

The user's own agent, with their subscription, or a model by API or on this machine. With an empty address, none.

- App: `call("model.save", …)`
- Terminal: `forge model save`
- Agents: `set_ai_model`, which takes `provider`, `agent`, `base_url`, `model`
- Takes `provider`, needed: What answers
- Takes `agent`: With provider "agent": its id
- Takes `baseUrl`: The server's address; left out, the provider's own
- Takes `model`: The model's name, when it is not an agent
- Takes `keyEnv`: The environment variable that has the key
- Takes `apiKey`: The key, for the system's keychain. In a terminal give it as -, to be read from the input
- Takes `clearKey`: Take the key out of the keychain

### The models of a server

What a provider or a local server offers.

- App: `call("model.list", …)`
- Terminal: `forge model list`
- Agents: no: it takes the user's key; the name of a model is given to set_ai_model
- Takes `provider`, needed: What answers
- Takes `baseUrl`: The server's address; left out, the provider's own
- Takes `keyEnv`: The environment variable that has the key
- Takes `apiKey`: The key, for the system's keychain. In a terminal give it as -, to be read from the input

### Find local models

The servers of models running on this machine.

- App: `call("model.detect", …)`
- Terminal: `forge model detect`
- Agents: `find_local_models`

## summary

### Write a project's summary

The chosen AI writes it now, from the project's data: up to a few minutes.

- App: `call("summary.write", …)`
- Terminal: `forge summary write`
- Agents: `refresh_project_summary`, which takes `project`, `language`
- Takes `project`, needed: Project id or name
- Takes `lang`: Language of the text; English if left out

### Write a summary past its validity

Starts only when it is due, and does not wait; how it stands.

- App: `call("summary.refresh", …)`
- Terminal: no: it is for whoever looks at a project's page; the terminal has summary write
- Agents: no: it is for whoever looks at a project's page; an agent asks for it with refresh_project_summary
- Takes `project`, needed: Project id or name
- Takes `lang`: Language of the text; English if left out

## program

### The programs Forge can use

Git, the agents, and the GitHub and GitLab programs: which are here, and where to read how to install the others.

- App: `call("program.list", …)`
- Terminal: `forge program list`
- Agents: `list_tools_installed`, which takes nothing
- Takes `again`: Look for what was installed after Forge started

## agent

### The agents and Forge

Which agents are on this machine and which have Forge's tools.

- App: `call("agent.list", …)`
- Terminal: `forge agent list`
- Agents: `list_agents`

### Give Forge to the agents

Register Forge's tools in the agents of this machine, in place of an older registration.

- App: `call("agent.register", …)`
- Terminal: `forge agent register`
- Agents: no: the user chooses which agents reach Forge, in the app or the terminal
- Takes `agents`: Their ids; left out, all of them

### Take Forge out of the agents

Remove Forge's tools from the agents of this machine.

- App: `call("agent.unregister", …)`
- Terminal: `forge agent unregister`
- Agents: no: the user chooses which agents reach Forge, in the app or the terminal
- Takes `agents`: Their ids; left out, all of them

## machines

### The computers of the user

This computer, and the others whose Forge can be used from it.

- App: `call("machines.list", …)`
- Terminal: `forge forge machines`
- Agents: `list_machines`

### Whether the Forge of a computer answers

Connect to the Forge of one of the user's computers; it answers its version, or why it cannot be used.

- App: `call("machines.check", …)`
- Terminal: `forge forge machines check`
- Agents: `check_machine`
- Takes `machine`, needed: Its name or its id; "here" is the computer the user is at

### Add a computer

Use the Forge of another computer from this one, over ssh. It has to have Forge, and ssh has to enter with a key.

- App: `call("machines.add", …)`
- Terminal: `forge forge machines add`
- Agents: no: which computers Forge may reach is for the user to choose, in the app or with `forge machines`
- Takes `target`, needed: How ssh reaches it: user@computer, user@computer:port, or a Host of ~/.ssh/config
- Takes `name`: What to call it here; left out, the computer's address
- Takes `unchecked`: Keep it even when its Forge does not answer yet
- Takes `via`: Another program in place of ssh, with its arguments, ending in the forge-core of the other side

### Change what a computer is called

Only here: nothing changes on that computer.

- App: `call("machines.rename", …)`
- Terminal: `forge forge machines rename`
- Agents: no: which computers Forge may reach is for the user to choose, in the app or with `forge machines`
- Takes `machine`, needed: Its name or its id; "here" is the computer the user is at
- Takes `name`, needed: Up to 40 characters

### Take a computer out of the list

Its Forge and its data stay there, and what is running goes on.

- App: `call("machines.remove", …)`
- Terminal: `forge forge machines remove`
- Agents: no: which computers Forge may reach is for the user to choose, in the app or with `forge machines`
- Takes `machine`, needed: Its name or its id; "here" is the computer the user is at

### Choose Windows or WSL

Where Forge works on this computer with Windows: in Windows itself, or inside a distro of WSL. Each has data of its own, and nothing moves from one to the other.

- App: `call("machines.here", …)`
- Terminal: `forge forge machines here`
- Agents: no: which computers Forge may reach is for the user to choose, in the app or with `forge machines`
- Takes `wsl`: The distro's name; left out, Windows

## setup

### What of Forge is here

The app, the terminal's command and the agents that have Forge, on this machine.

- App: `call("setup.get", …)`
- Terminal: no: the terminal has forge setup
- Agents: no: what is installed is the user's choice, in the app or in a terminal

### Choose what of Forge is here

Install or remove the app and the terminal's command; what is left out stays as it is.

- App: `call("setup.save", …)`
- Terminal: no: the terminal has forge setup
- Agents: no: what is installed is the user's choice, in the app or in a terminal
- Takes `app`: The app and its shortcut
- Takes `terminal`: The forge command

## sync

### How the sync is

Whether the home goes to a git repository of the user's, the last sync, and what waits to be sent.

- App: `call("sync.status", …)`
- Terminal: `forge sync status`
- Agents: `sync_status`

### Turn the sync on

Keep this machine's Forge in a git repository of the user's own, which must be private. What another machine sent there is brought here. Only when the user asks, with the address they give.

- App: `call("sync.enable", …)`
- Terminal: `forge sync enable`
- Agents: `enable_sync`
- Takes `remote`, needed: The repository's SSH or HTTPS address

### Sync now

Send what changed here and bring what changed on the other machines. When both changed the same files, nothing is lost and they are named: ask the user which side to keep.

- App: `call("sync.run", …)`
- Terminal: `forge sync run`
- Agents: `sync_now`
- Takes `keep`: After a conflict, the side the user chose: this machine's or the other's

### Change when it syncs

Whether Forge syncs by itself, and how often it looks for what other machines sent.

- App: `call("sync.save-preferences", …)`
- Terminal: `forge sync save-preferences`
- Agents: `save_sync_preferences`
- Takes `auto`: By itself, after each change and now and then
- Takes `intervalMinutes`: 1 to 120

## update

### Forge's version

The version here and the newest one, as of the last check.

- App: `call("update.status", …)`
- Terminal: `forge update status`
- Agents: `check_update`, which takes nothing

### Check for a Forge update

Ask GitHub now whether there is a newer Forge.

- App: `call("update.check", …)`
- Terminal: `forge update check`
- Agents: `check_update`, which takes nothing

### Install the newest Forge

Replace the programs installed here by the newest ones. The engine at work goes on until nothing runs.

- App: `call("update.install", …)`
- Terminal: `forge update install`
- Agents: `install_update`, which takes nothing

### Change when it looks for updates

Whether Forge looks for a newer version by itself, and how often. It never installs one by itself.

- App: `call("update.save-preferences", …)`
- Terminal: `forge update save-preferences`
- Agents: `save_update_preferences`
- Takes `check`: By itself
- Takes `intervalMinutes`: 30, 60, 360, 720, 1440 or 10080
