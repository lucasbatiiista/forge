//! Tasks, their comments and the statuses of a board. What takes a project also takes a scope without one.

use serde_json::json;

use super::{
    Action,
    schema::{Field, Kind::*, may, need},
};
use crate::projects::{comments, tasks, trash};

pub(super) const PROJECT: Field = need(
    "project",
    Scope,
    "Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas (\"_general\" for the first area).",
);
pub(super) const TRASH: Field = need("trash", Text, "What the deletion answered, or list_trash shows");
const TASK: Field = need("task", Text, "Task id (from list_tasks)");
const COMMENT: Field = need("comment", Text, "Comment id (from get_task)");
const PRIORITY: Field = may("priority", Choice(&["high", "medium", "low"]), "Priority").or_null();
const DUE: Field = may("due", Text, "Due date, YYYY-MM-DD").or_null();
const LABELS: Field = may("labels", List(&Text), "Up to 8 labels, 1–24 characters each");
const TITLE: Field = may(
    "title",
    Text,
    "Title, up to 200 characters; optional when there is a description",
);
const BODY: Field = may(
    "body",
    Text,
    "Description in markdown; `- [ ]` lines become a checklist",
);
const COLUMN: Field = may("column", Text, "Status id, or \"\" for none");
const ORDER: Field = may(
    "order",
    Number,
    "Its place in the status: a number between the ones of its neighbors",
);

const COLUMNS: &[Field] = &[
    need("id", Text, "Lowercase letters, numbers and hyphens"),
    may("name", Text, "Left out: the default name of its category").or_null(),
    may(
        "category",
        Choice(&["todo", "doing", "done"]),
        "What it counts as in the progress",
    ),
];

pub const ACTIONS: &[Action] = &[
    Action::read(
        "task.list",
        "The board",
        "A project's statuses and tasks",
        &[PROJECT],
        |c| Ok(json!(tasks::board(&c.home, c.project())?)),
    )
    .gives("Board")
    .by_tool("list_tasks"),
    Action::write(
        "task.create",
        "Create a task",
        "Create a task; without a status it lands in the first To do one",
        &[PROJECT, TITLE, BODY, COLUMN, PRIORITY, DUE, LABELS, ORDER],
        |c| Ok(json!(tasks::create(&c.home, c.project(), &c.input)?)),
    )
    .gives("Task")
    .by_tool("create_task"),
    Action::write(
        "task.update",
        "Change a task",
        "Change a task; what is left out stays",
        &[
            PROJECT,
            TASK,
            TITLE,
            BODY,
            COLUMN,
            PRIORITY,
            DUE,
            LABELS,
            ORDER,
            may(
                "baseBody",
                Text,
                "The description this change was written on: refused when it is another by now",
            ),
        ],
        |c| Ok(json!(tasks::update(&c.home, c.project(), c.text("task"), &c.input)?)),
    )
    .gives("Task")
    .by_tool("update_task"),
    Action::delete(
        "task.delete",
        "Delete a task",
        "Delete a task, only when the user asked for it. It goes to the trash of this machine with its comments kept, and restore_task brings it back.",
        &[PROJECT, TASK],
        |c| Ok(json!({ "trash": trash::delete_task(&c.home, c.project(), c.text("task"))? })),
    )
    .gives("{ trash: string }")
    .tool("delete_task"),
    Action::write(
        "task.restore",
        "Restore a task",
        "Bring back a deleted task, with its comments",
        &[PROJECT, TRASH],
        |c| Ok(json!({ "task": trash::restore_task(&c.home, c.project(), c.text("trash"))? })),
    )
    .gives("{ task: string }")
    .tool("restore_task"),
    Action::write(
        "task.statuses",
        "Change the statuses",
        "Save a board's whole list of statuses, in order. One left out is removed: when it has tasks, say in move_to where they go.",
        &[
            PROJECT,
            need("columns", List(&Object(COLUMNS)), "Every status, in order"),
            may("moveTo", Text, "The status that takes the tasks of the ones removed"),
            may("looseAt", Whole, "Where the tasks without a status show, from 0"),
        ],
        |c| Ok(json!(tasks::write_columns(&c.home, c.project(), &c.input)?)),
    )
    .gives("Board")
    .tool("save_task_statuses"),
    Action::read(
        "comment.list",
        "A task's comments",
        "The comments of a task, oldest first",
        &[PROJECT, TASK],
        |c| Ok(json!(comments::list(&c.home, c.project(), c.text("task"))?)),
    )
    .gives("Comment[]")
    .by_tool("get_task"),
    Action::write(
        "comment.add",
        "Comment on a task",
        "Add a comment, signed with the user's name and this machine",
        &[PROJECT, TASK, need("body", Text, "In markdown")],
        |c| Ok(json!(comments::add(&c.home, c.project(), c.text("task"), &c.input)?)),
    )
    .gives("Comment")
    .by_tool("add_comment"),
    Action::write(
        "comment.edit",
        "Edit a comment",
        "Replace the text of a comment",
        &[PROJECT, TASK, COMMENT, need("body", Text, "The whole new text, in markdown")],
        |c| {
            let (task, comment) = (c.text("task"), c.text("comment"));
            Ok(json!(comments::edit(&c.home, c.project(), task, comment, &c.input)?))
        },
    )
    .gives("Comment")
    .tool("edit_comment"),
    Action::delete(
        "comment.delete",
        "Delete a comment",
        "Delete a comment, only when the user asked for it. It goes to the trash of this machine, and restore_comment brings it back.",
        &[PROJECT, TASK, COMMENT],
        |c| {
            let stamp = trash::delete_comment(&c.home, c.project(), c.text("task"), c.text("comment"))?;
            Ok(json!({ "trash": stamp }))
        },
    )
    .gives("{ trash: string }")
    .tool("delete_comment"),
    Action::write(
        "comment.restore",
        "Restore a comment",
        "Bring back a deleted comment",
        &[PROJECT, TRASH],
        |c| {
            let (task, comment) = trash::restore_comment(&c.home, c.project(), c.text("trash"))?;
            Ok(json!({ "task": task, "comment": comment }))
        },
    )
    .gives("{ task: string; comment: string }")
    .tool("restore_comment"),
    Action::read(
        "trash.list",
        "What can be restored",
        "What was deleted from a project on this machine, newest first: tasks, comments, notes, files and intents, each with what brings it back",
        &[PROJECT],
        |c| {
            let all = trash::list(&c.home, c.project())?;
            Ok(all
                .iter()
                .map(|d| {
                    json!({
                        "kind": d.kind, "trash": d.trash, "path": d.path, "title": d.title, "deleted": trash::when(d)
                    })
                })
                .collect())
        },
    )
    .gives("Deleted[]")
    .tool("list_trash"),
];
