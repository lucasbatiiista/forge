use std::path::Path;

use forge_engine::{
    error::Result,
    projects::{files, notes},
};
use serde_json::{Value, json};

pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    answer(home, op, a).transpose()
}

fn answer(home: &Path, op: &str, a: &Value) -> Result<Option<Value>> {
    let s = |i: usize| a[i].as_str().unwrap_or_default();
    let ids = |v: &Value| {
        v.as_array()
            .into_iter()
            .flatten()
            .filter_map(|x| Some(x.as_str()?.to_string()))
            .collect::<Vec<_>>()
    };
    Ok(Some(match op {
        "notes" => json!(notes::list(home, s(0))?),
        "note" => json!(notes::read(home, s(0), &a[1])?),
        "note.create" => json!(notes::create(home, s(0), &a[1])?),
        "note.save" => notes::save(home, s(0), &a[1])?,
        "note.folder" => json!({ "path": notes::create_folder(home, s(0), &a[1])? }),
        "note.order" => json!({ "order": notes::reorder(home, s(0), &a[1], &a[2])? }),
        "note.move" => json!({ "path": notes::rename(home, s(0), &a[1])? }),
        "note.transfer" => json!({ "path": notes::transfer(home, &a[0])? }),
        "note.delete" => notes::delete(home, s(0), &a[1])?,
        "note.restore" => json!({ "path": notes::restore(home, s(0), &a[1])? }),
        "note.search" => json!({ "hits": notes::search(home, s(0), s(1))? }),
        "note.image" => notes::save_image(home, s(0), s(1), s(2).as_bytes(), s(3))?,
        "note.images" => json!(notes::images(home, s(0))?),
        "notes.recent" => {
            let (notes, counts) = notes::recent(home, &ids(&a[0]), 40);
            json!({ "notes": notes, "counts": counts })
        }
        "notes.old" => {
            notes::name_old(home, &ids(&a[0]));
            Value::Null
        }
        "files.shown" => json!(notes::files_shown(home, s(0))?),
        "files" => json!(files::list(home, s(0))?),
        "file.add" => {
            let arrived = files::receive(home, &mut s(3).as_bytes(), None)?;
            files::add(home, s(0), &a[1], &a[2], arrived)?
        }
        "file.folder" => json!({ "path": files::add_folder(home, s(0), &a[1])? }),
        "file.order" => json!({ "order": files::reorder(home, s(0), &a[1], &a[2])? }),
        "file.move" => json!({ "path": files::rename(home, s(0), &a[1])? }),
        "file.transfer" => json!({ "path": files::transfer(home, &a[0])? }),
        "file.delete" => files::delete(home, s(0), &a[1])?,
        "file.restore" => json!({ "path": files::restore(home, s(0), &a[1])? }),
        "file.serve" => {
            let (file, _) = files::file_at(home, s(0), &a[1])?;
            let served = files::serve(&file, a[2].as_str(), a[3] == true, a[4] == true)?;
            let headers: serde_json::Map<String, Value> = served
                .headers
                .into_iter()
                .map(|(k, v)| (k.to_lowercase(), json!(v)))
                .collect();
            json!({ "status": served.status, "headers": headers, "size": served.size })
        }
        _ => return Ok(None),
    }))
}
