//! A canceled intent, or one that is done, can be deleted: it leaves the lists and the activity. It is kept in this
//! machine's trash, so an Undo brings it back whole, with its conversation.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;

use super::{
    intents::{check_project, folder_of, get_intent, list_intents, trashed_intents, work_dir},
    types::Status,
    units::is_building,
};
use crate::{disk, error::*, ids, lock::with_lock, re};

/// What is of the intent on this machine only.
const LOCAL: [&str; 3] = ["agents", "reviews", "build"];
fn local_of(home: &Path, kind: &str, project: &str) -> PathBuf {
    home.join("local").join(kind).join(project)
}

fn move_to(from: &Path, to: &Path) -> Result<()> {
    if let Some(dir) = to.parent() {
        fs::create_dir_all(dir)?;
    }
    Ok(fs::rename(from, to)?)
}

#[derive(Debug, Clone, Serialize)]
pub struct Deleted {
    /// For `restore_intent`.
    pub trash: String,
    /// All that went.
    pub refs: Vec<String>,
}

/// A divided intent takes along the canceled ones that came from it.
pub fn delete_intent(home: &Path, project: &str, name: &str) -> Result<Deleted> {
    let folder = folder_of(home, project, name)?;
    with_lock(home, &format!("{project}.intents"), || {
        let it = get_intent(home, project, &folder)?;
        if it.status != Status::Canceled && !it.is_closed() {
            return invalid("only a canceled or a done intent can be deleted");
        }
        let mut under = list_intents(home, project)?;
        under.retain(|c| c.parent.as_ref().is_some_and(|p| p.name == folder));
        if let Some(going) = under.iter().find(|c| c.status != Status::Canceled) {
            return invalid(format!("intent {} came from it and is not canceled", going.id));
        }
        if is_building(home, project, &folder) {
            return invalid("agents are still stopping on this intent; try again in a moment");
        }
        let refs: Vec<String> = [folder].into_iter().chain(under.into_iter().map(|c| c.name)).collect();
        let trash = ids::stamp();
        let root = trashed_intents(home, project).join(&trash);
        for r in &refs {
            move_to(&work_dir(home, project).join(r), &root.join("work").join(r))?;
            let own = format!("{r}.");
            for kind in LOCAL {
                let dir = local_of(home, kind, project);
                for f in disk::names(&dir).iter().filter(|f| f.starts_with(&own)) {
                    move_to(&dir.join(f), &root.join(kind).join(f))?;
                }
            }
        }
        Ok(Deleted { trash, refs })
    })
}

/// The names of all that came back.
pub fn restore_intent(home: &Path, project: &str, trash: &str) -> Result<Vec<String>> {
    check_project(home, project)?;
    if !re!("^[a-z0-9]{6,20}$").is_match(trash) {
        return invalid("nothing to restore");
    }
    with_lock(home, &format!("{project}.intents"), || {
        let root = trashed_intents(home, project).join(trash);
        let work = root.join("work");
        if !work.exists() {
            return not_found("nothing to restore");
        }
        let refs = disk::names(&work);
        let place = |r: &String| work_dir(home, project).join(r);
        if refs.iter().any(|r| place(r).exists()) {
            return Err(Error::new(Code::Exists, "an intent with this name is there again"));
        }
        for r in &refs {
            move_to(&work.join(r), &place(r))?;
        }
        for kind in LOCAL {
            for f in disk::names(&root.join(kind)) {
                move_to(&root.join(kind).join(&f), &local_of(home, kind, project).join(&f))?;
            }
        }
        // empty by now
        let _ = fs::remove_dir_all(&root);
        Ok(refs)
    })
}
