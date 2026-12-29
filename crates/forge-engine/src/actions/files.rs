//! The files kept with a project, and the rest of its folder as the app shows it.

use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

use serde_json::{Map, Value, json};

use super::{
    Action, Context,
    notes::{FROM_PROJECT, TO_PROJECT},
    schema::{Field, Kind::*, may, need},
    tasks::{PROJECT, TRASH},
};
use crate::{
    error::{Result, invalid},
    places,
    projects::{explorer, files, notes, settings},
};

const PATH: Field = need("path", Text, "Path from list_saved_files");
const FROM: Field = need("from", Text, "Path it has now, from list_saved_files");
const TO: Field = need(
    "to",
    Text,
    "The new path, with its folder (which must exist) and extension",
);
const FOLDER: Field = may("folder", Text, "One of the project's folders; left out, the top");
const ORDER: Field = may(
    "order",
    List(&Text),
    "The names in the folder it goes to, in order, with it",
);

/// A file of this machine the entry names: a path from its own folder is fine in a terminal.
pub(super) fn source(c: &Context) -> Result<PathBuf> {
    let path = settings::expand(c.text("source"));
    match &c.cwd {
        _ if path.is_absolute() => Ok(path),
        Some(cwd) if c.agent.is_none() && !path.as_os_str().is_empty() => Ok(cwd.join(path)),
        _ => invalid("source is a full path"),
    }
}

/// A folder of this machine an entry names: in a terminal, from its own.
pub(super) fn folder(c: &Context, name: &str) -> Value {
    let given = &c.input[name];
    match (&c.cwd, given.as_str().map(str::trim).filter(|g| !g.is_empty())) {
        (Some(cwd), Some(g)) if c.agent.is_none() && settings::expand(g).is_relative() => json!(cwd.join(g)),
        _ => given.clone(),
    }
}

/// What an entry sends, piece by piece.
struct Coming<'a> {
    context: &'a Context,
    left: Vec<u8>,
}
impl Read for Coming<'_> {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        if self.left.is_empty() {
            match self.context.link.receive() {
                Some(piece) => self.left = piece,
                None if self.context.link.is_canceled() => return Err(io::ErrorKind::ConnectionAborted.into()),
                None => return Ok(0),
            }
        }
        let n = to.len().min(self.left.len());
        to[..n].copy_from_slice(&self.left[..n]);
        self.left.drain(..n);
        Ok(n)
    }
}

/// Gives a file, or the part asked for, after what the app needs to know of it. It stops when nobody waits any more.
pub(super) fn send(c: &Context, file: &Path, served: &files::Served) -> Result<Value> {
    c.link.event(json!(served));
    let mut from = File::open(file)?;
    from.seek(SeekFrom::Start(served.from))?;
    let mut left = served.size;
    while left > 0 && !c.link.is_canceled() {
        let mut piece = vec![0; left.min(256 * 1024) as usize];
        let n = from.read(&mut piece)?;
        if n == 0 {
            break; // it got shorter meanwhile
        }
        piece.truncate(n);
        left -= n as u64;
        c.link.bytes(piece);
    }
    Ok(Value::Null)
}

/// A project's files, the rest of its folder, and where both are on this machine.
fn page(home: &Path, id: &str) -> Result<Value> {
    let kept = files::list(home, id)?;
    let shown = notes::files_shown(home, id)?;
    let mut out = json!(kept);
    for e in out["entries"].as_array_mut().into_iter().flatten() {
        if let Some(note) = shown.get(e["path"].as_str().unwrap_or_default()) {
            e["shownIn"] = json!(note);
        }
    }
    out["places"] = json!(explorer::list(home, id)?);
    out["roots"] = json!(explorer::paths(home, id)?);
    out["manager"] = json!(places::manager());
    Ok(out)
}

pub const ACTIONS: &[Action] = &[
    Action::read(
        "file.list",
        "A project's files",
        "The files kept with a project, the rest of its folder, and where both are",
        &[PROJECT],
        |c| page(&c.home, c.project()),
    )
    .gives("ProjectFiles")
    .by_tool("list_saved_files"),
    Action::read(
        "file.all",
        "Every project's files",
        "The same, for every project and for none",
        &[],
        |c| {
            let mut out = Map::new();
            for id in super::home::scopes(&c.home)? {
                let files = page(&c.home, &id)?;
                out.insert(id, files);
            }
            Ok(Value::Object(out))
        },
    )
    .gives("Record<string, ProjectFiles>")
    .by_tool("list_saved_files"),
    Action::read(
        "file.code",
        "The implementation folder",
        "One folder of where a project's code is, without .git and node_modules",
        &[PROJECT, may("dir", Text, "A folder inside it; left out, its top")],
        |c| Ok(json!({ "entries": explorer::code(&c.home, c.project(), &c.input["dir"])? })),
    )
    .gives("CodeFolder")
    .no_tool("an agent reads the code with its own tools; get_project says where it is"),
    // the bytes come after the call; without them, from a file of this machine
    Action::work(
        "file.add",
        "Save a file with a project",
        "Copy a file of this machine into the files a project keeps in Forge; the original stays",
        &[
            PROJECT,
            may("source", Text, "Path of the file on this machine"),
            FOLDER,
            may("name", Text, "Name to give it, with its extension; left out, the file's own"),
            may("size", Whole, "For one that is sent: how many bytes it has"),
        ],
        |c| {
            let (home, id, folder) = (&c.home, c.project(), &c.input["folder"]);
            let mut name = c.input["name"].clone();
            let arrived = if c.has("source") {
                let source = source(c)?;
                if name.is_null() {
                    name = json!(source.file_name().unwrap_or_default().to_string_lossy());
                }
                files::check_place(home, id, folder, &name)?;
                files::copy_in(home, &source)?
            } else {
                files::check_place(home, id, folder, &name)?;
                let mut coming = Coming { context: c, left: Vec::new() };
                files::receive(home, &mut coming, c.input["size"].as_u64())?
            };
            let _turn = super::writing();
            files::add(home, id, folder, &name, arrived)
        },
    )
    .gives("{ path: string; size: number }")
    .by_tool("save_file"),
    Action::work(
        "file.read",
        "A file's bytes",
        "The file itself, or a part of it, for the app to show or download",
        &[
            PROJECT,
            PATH,
            may("range", Text, "bytes=from-to"),
            may("download", Flag, ""),
            may("lasting", Flag, "Its address says which version it is"),
        ],
        |c| {
            let path = c.text("path");
            let file = if path.starts_with(':') {
                explorer::file_at(&c.home, c.project(), path)?
            } else {
                files::file_at(&c.home, c.project(), &c.input["path"])?.0
            };
            let served = files::serve(&file, c.input["range"].as_str(), c.flag("download"), c.flag("lasting"))?;
            send(c, &file, &served)
        },
    )
    .gives("Served")
    .no_tool("list_saved_files says where each file is, and the agent opens it by itself"),
    Action::write(
        "file.folder",
        "Create a folder for files",
        "Create a folder among a project's files; the one it goes in must exist",
        &[PROJECT, need("path", Text, "The folder, e.g. \"references/city\"")],
        |c| Ok(json!({ "path": files::add_folder(&c.home, c.project(), &c.input["path"])? })),
    )
    .gives("{ path: string }")
    .by_tool("create_file_folder"),
    Action::write(
        "file.move",
        "Move or rename a file",
        "Rename or move a file or folder kept with a project; refused when the new name is taken",
        &[PROJECT, FROM, TO, ORDER],
        |c| Ok(json!({ "path": files::rename(&c.home, c.project(), &c.input)? })),
    )
    .gives("{ path: string }")
    .by_tool("move_saved_file"),
    Action::write(
        "file.transfer",
        "Move a file to another project",
        "Move a file or folder to another project, or out of any",
        &[FROM_PROJECT, FROM, TO_PROJECT, TO, ORDER],
        |c| Ok(json!({ "path": files::transfer(&c.home, &c.input)? })),
    )
    .gives("{ path: string }")
    .by_tool("move_saved_file"),
    Action::write(
        "file.order",
        "Order files",
        "Set the order in which the files and folders of one folder show; an empty list drops it",
        &[
            PROJECT,
            may("dir", Text, "The folder; left out, the top"),
            need("order", List(&Text), "Names in that folder, without its path"),
        ],
        |c| {
            let order = files::reorder(&c.home, c.project(), &c.input["dir"], &c.input["order"])?;
            Ok(json!({ "order": order }))
        },
    )
    .gives("{ order: Order }")
    .by_tool("order_saved_files"),
    Action::delete(
        "file.delete",
        "Delete a saved file",
        "Delete a file, or a folder with everything in it, from those a project keeps in Forge, only when the user asked for it. It goes to the trash of this machine, and restore_saved_file brings it back.",
        &[PROJECT, PATH],
        |c| files::delete(&c.home, c.project(), &c.input["path"]),
    )
    .gives("Trashed")
    .tool("delete_saved_file"),
    Action::write(
        "file.restore",
        "Restore a saved file",
        "Bring back a deleted file or folder",
        &[PROJECT, TRASH, need("path", Text, "The path the deletion answered, or list_trash shows")],
        |c| Ok(json!({ "path": files::restore(&c.home, c.project(), &c.input)? })),
    )
    .gives("{ path: string }")
    .tool("restore_saved_file"),
    Action::work(
        "file.reveal",
        "Show it on the screen",
        "Open the system's file manager at a file or folder of a project; the file itself is never opened",
        &[PROJECT, may("path", Text, "Left out: the project's folder in Forge")],
        |c| {
            let (at, folder) = explorer::on_disk(&c.home, c.project(), c.text("path"))?;
            places::reveal(&at, folder == files::Kind::Folder)?;
            Ok(json!({ "path": at }))
        },
    )
    .gives("{ path: string }")
    .by_tool("reveal_file"),
];
