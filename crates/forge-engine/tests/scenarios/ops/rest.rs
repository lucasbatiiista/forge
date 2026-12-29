use std::{fs, path::Path};

use forge_engine::{
    clock,
    error::Result,
    projects::{
        areas, explorer, files::Kind, home as front, notes, project, resume, settings, task_groups, task_widget, tasks,
    },
    sync, update,
};
use serde_json::{Value, json};

pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    answer(home, op, a).transpose()
}

/// The disk gives them in any order.
fn sorted(mut list: Vec<explorer::Place>) -> Value {
    list.sort_by(|a, b| a.path.cmp(&b.path));
    json!(list)
}
fn everything(home: &Path) -> Result<Vec<String>> {
    Ok(project::ids(home)?.into_iter().chain(areas::loose_ids(home)).collect())
}
fn boards(home: &Path, ids: &[String]) -> Result<Vec<(String, tasks::Board)>> {
    ids.iter().map(|id| Ok((id.clone(), tasks::board(home, id)?))).collect()
}
fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| Some(x.as_str()?.into()))
        .collect()
}

fn answer(home: &Path, op: &str, a: &Value) -> Result<Option<Value>> {
    let s = |i: usize| a[i].as_str().unwrap_or_default();
    let at = |i: usize| clock::local(a[i].as_i64().unwrap_or(0)).expect("a date");
    let ids = |i: usize| {
        if a[i].is_array() {
            Ok(strings(&a[i]))
        } else {
            everything(home)
        }
    };
    Ok(Some(match op {
        "places" => sorted(explorer::list(home, s(0))?),
        "places.all" => {
            let one = |id: String| {
                Ok(json!([
                    id,
                    sorted(explorer::list(home, &id)?),
                    explorer::paths(home, &id)?
                ]))
            };
            Value::Array(everything(home)?.into_iter().map(one).collect::<Result<_>>()?)
        }
        "place.paths" => json!(explorer::paths(home, s(0))?),
        "place.file" => json!(explorer::file_at(home, s(0), s(1))?),
        "place.disk" => {
            let (at, kind) = explorer::on_disk(home, s(0), s(1))?;
            json!({ "at": at, "folder": kind == Kind::Folder })
        }
        "code" => json!({ "entries": sorted(explorer::code(home, s(0), &a[1])?) }),
        "code.set" => {
            let repos: Vec<Value> = strings(&a[2])
                .iter()
                .map(|r| json!({ "name": r, "remote": format!("https://h/{r}"), "path": home.join(r) }))
                .collect();
            settings::write(home, s(0), &json!({ "folder": home.join(s(1)), "repos": repos }), &[])?;
            Value::Null
        }
        "home.load" => json!(front::load(home, &at(0))?),
        "home.area" => {
            let areas = areas::read(home);
            let current = a[2].as_str().map_or_else(|| areas::current(home, &areas), Into::into);
            let archived = a[1] == true;
            json!(front::by_area(
                home,
                &project::list(home)?,
                &at(0),
                archived,
                &areas,
                &current
            ))
        }
        "step" => json!(resume::step_of(s(0))),
        "resume" => {
            let boards = boards(home, &ids(0)?)?;
            let comments: Vec<_> = a[1]
                .as_array()
                .into_iter()
                .flatten()
                .map(|c| {
                    let word = |k: &str| c[k].as_str().unwrap_or_default().to_string();
                    (word("project"), word("task"), word("created"))
                })
                .collect();
            let recent = notes::recent(home, &ids(0)?, 20).0;
            let intents: Vec<_> = a[2]
                .as_array()
                .into_iter()
                .flatten()
                .map(|i| {
                    (
                        i.clone(),
                        serde_json::from_value(i["standing"].clone()).expect("a standing"),
                    )
                })
                .collect();
            json!(resume::of(&resume::From {
                projects: &boards,
                comments: &comments,
                notes: &recent,
                intents: &intents,
                now: a[3].as_i64().unwrap_or(0),
            }))
        }
        "widget" => json!(task_widget::read(home)),
        "widget.write" => json!(task_widget::write(home, &a[0])?),
        "widget.clean" => json!(task_groups::clean(&a[0])),
        "widget.groups" => {
            let boards = boards(home, &ids(0)?)?;
            let (w, today) = (task_groups::clean(&a[1]), at(3).date());
            let found = task_groups::matching(&task_groups::entries(&boards), &w, s(2), today);
            let name = |c: &tasks::Column| c.name.clone().unwrap_or_else(|| c.id.clone());
            json!(task_groups::grouped(&task_groups::shown(&found, &w), &w, name, today))
        }
        "git.mark" => {
            if a[0] == true {
                fs::create_dir(home.join(".git"))?;
            } else {
                fs::remove_dir(home.join(".git"))?;
            }
            Value::Null
        }
        "sync.ignore" => json!(sync::ignore(home)),
        "sync.prefs" => json!(sync::prefs(home)),
        "sync.prefs.write" => json!(sync::write_prefs(home, &a[0])?),
        "sync.status" => json!(sync::status(home)?),
        "sync.enable" => json!(sync::enable(home, &a[0])?),
        "sync.run" => json!(sync::run(home, None)?),
        "sync.mask" => json!(sync::mask(s(0))),
        "update.prefs" => json!(update::prefs(home)),
        "update.prefs.write" => json!(update::write_prefs(home, &a[0]).ok()),
        "update.newer" => json!(update::is_newer(s(0), s(1))),
        "update.status" => {
            let u = update::status(home, false);
            json!([u.prefs, u.latest, u.page, u.checked_at, u.error])
        }
        "write" => {
            let file = home.join(s(0));
            fs::create_dir_all(file.parent().expect("a folder"))?;
            json!(fs::write(file, s(1))?)
        }
        _ => return Ok(None),
    }))
}
