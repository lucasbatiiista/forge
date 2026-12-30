//! Notes, their folders and the images pasted in them.

use serde_json::json;

use super::{
    Action, Context,
    schema::{Field, Kind::*, may, need},
    tasks::{PROJECT, TRASH},
};
use crate::{
    error::{Result, invalid},
    projects::{files, notes},
};

const PATH: Field = need(
    "path",
    Text,
    "Path from list_notes, e.g. \"ideas/roadmap.md\"; a folder has no \".md\"",
);
const FROM: Field = need("from", Text, "Path it has now, from list_notes");
const TO: Field = need("to", Text, "The new path, with its folder");
const ORDER: Field = may(
    "order",
    List(&Text),
    "The names in the folder it goes to, in order, with it",
);
pub(super) const FROM_PROJECT: Field = need("fromProject", Scope, "Where it is: a project or a loose scope");
pub(super) const TO_PROJECT: Field = need("toProject", Scope, "Where it goes: a project or a loose scope");

/// What the entry sends, whole. Refused when it left in the middle, or sends more than an image may have.
pub(super) fn whole(c: &Context, max: usize) -> Result<Vec<u8>> {
    let mut all = Vec::new();
    while let Some(piece) = c.link.receive() {
        all.extend(piece);
        if all.len() > max {
            return invalid("the image is too big");
        }
    }
    if c.link.is_canceled() {
        return invalid("the file did not arrive whole");
    }
    Ok(all)
}

pub const ACTIONS: &[Action] = &[
    Action::read(
        "note.list",
        "List notes",
        "The notes and folders of a project, their order, and the paths that could not be read",
        &[PROJECT],
        |c| Ok(json!(notes::list(&c.home, c.project())?)),
    )
    .gives("NoteList")
    .by_tool("list_notes"),
    Action::read(
        "note.get",
        "Read a note",
        "The text of a note",
        &[PROJECT, PATH],
        |c| Ok(json!(notes::read(&c.home, c.project(), &c.input["path"])?)),
    )
    .gives("Note")
    .by_tool("read_note"),
    Action::read(
        "note.search",
        "Search notes",
        "Title and text, accents and case ignored",
        &[PROJECT, need("query", Text, "Text to look for")],
        |c| Ok(json!({ "hits": notes::search(&c.home, c.project(), c.text("query"))? })),
    )
    .gives("{ hits: NoteHit[] }")
    .by_tool("search_notes"),
    Action::write(
        "note.create",
        "Create a note",
        "Create a note; its file is named after its title",
        &[
            PROJECT,
            need("path", Text, "Its folder and title"),
            may("body", Text, "The note in markdown"),
            may("title", Text, "Its title, when it is not the end of the path"),
        ],
        |c| Ok(json!(notes::create(&c.home, c.project(), &c.input)?)),
    )
    .gives("Note")
    .by_tool("create_note"),
    Action::write(
        "note.save",
        "Save a note",
        "Replace the text of a note; refused when it changed since the version given",
        &[
            PROJECT,
            PATH,
            need("body", Text, "The whole text, in markdown"),
            may("base", Number, "The version it was written on (mtime)"),
        ],
        |c| Ok(json!(notes::save(&c.home, c.project(), &c.input)?)),
    )
    .gives("{ path: string; mtime: number }")
    .by_tool("save_note"),
    Action::write(
        "note.folder",
        "Create a folder of notes",
        "Create a folder among a project's notes",
        &[PROJECT, need("path", Text, "The folder, e.g. \"ideas\" or \"ideas/2027\"")],
        |c| Ok(json!({ "path": notes::create_folder(&c.home, c.project(), &c.input["path"])? })),
    )
    .gives("{ path: string }")
    .tool("create_note_folder"),
    Action::write(
        "note.move",
        "Move or rename a note",
        "Rename or move a note or a folder of notes inside a project. A title renames the note and its file; the answer has the path it ends with.",
        &[PROJECT, FROM, TO, may("title", Text, "The note's new title"), ORDER],
        |c| Ok(json!({ "path": notes::rename(&c.home, c.project(), &c.input)? })),
    )
    .gives("{ path: string }")
    .tool("move_note"),
    Action::write(
        "note.transfer",
        "Move a note to another project",
        "Move a note or a folder of notes to another project, or out of any, with the images it has",
        &[FROM_PROJECT, FROM, TO_PROJECT, TO, ORDER],
        |c| Ok(json!({ "path": notes::transfer(&c.home, &c.input)? })),
    )
    .gives("{ path: string }")
    .tool("transfer_note"),
    Action::write(
        "note.order",
        "Order notes",
        "Set the order in which the notes and folders of one folder show; an empty list drops it",
        &[
            PROJECT,
            may("dir", Text, "The folder; left out, the top"),
            need("order", List(&Text), "Names in that folder, without its path"),
        ],
        |c| {
            let order = notes::reorder(&c.home, c.project(), &c.input["dir"], &c.input["order"])?;
            Ok(json!({ "order": order }))
        },
    )
    .gives("{ order: Order }")
    .tool("order_notes"),
    Action::delete(
        "note.delete",
        "Delete a note",
        "Delete a note, or a folder of notes with everything in it, only when the user asked for it. It goes to the trash of this machine, and restore_note brings it back.",
        &[PROJECT, PATH],
        |c| notes::delete(&c.home, c.project(), &c.input["path"]),
    )
    .gives("Trashed")
    .tool("delete_note"),
    Action::write(
        "note.restore",
        "Restore a note",
        "Bring back a deleted note or folder of notes",
        &[PROJECT, TRASH, need("path", Text, "The path the deletion answered, or list_trash shows")],
        |c| Ok(json!({ "path": notes::restore(&c.home, c.project(), &c.input)? })),
    )
    .gives("{ path: string }")
    .tool("restore_note"),
    // the bytes come after the call; without them, from a file of this machine
    Action::work(
        "note.add-image",
        "Put an image with the notes",
        "Keep an image among a project's notes: a PNG, JPEG, WebP or GIF of this machine, under 10 MB. The answer has the path to link it by, relative to the notes' folder; a note in a folder needs \"../\" for each level.",
        &[
            PROJECT,
            may("note", Text, "The note it is for, which names it"),
            may("source", Text, "Full path of the image on this machine"),
            may("type", Text, "For one that is sent: image/png…"),
        ],
        |c| {
            let (kind, bytes) = if c.has("source") {
                let file = super::files::source(c)?;
                let ext = file.extension().unwrap_or_default().to_string_lossy().to_lowercase();
                let kind = format!("image/{}", if ext == "jpg" { "jpeg" } else { &ext });
                let bytes = std::fs::read(&file).or_else(|_| {
                    crate::error::not_found(format!("no file at \"{}\"", file.display()))
                })?;
                (kind, bytes)
            } else {
                (c.text("type").to_string(), whole(c, 10 * 1024 * 1024)?)
            };
            let _turn = super::writing();
            notes::save_image(&c.home, c.project(), &kind, &bytes, c.text("note"))
        },
    )
    .gives("{ name: string; path: string }")
    .tool("add_note_image"),
    Action::work(
        "note.image",
        "An image of the notes",
        "The image itself, by its name",
        &[PROJECT, need("name", Text, "Its name")],
        |c| {
            let file = notes::image_file(&c.home, c.project(), c.text("name"))?;
            // not kept for good: a deleted image's name can be another's
            super::files::send(c, &file, &files::serve(&file, None, false, false)?)
        },
    )
    .gives("Served")
    .no_tool("list_saved_files says where each image is, and the agent opens it by itself"),
];
