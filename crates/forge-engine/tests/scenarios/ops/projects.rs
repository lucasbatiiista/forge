use std::path::Path;

use forge_engine::{
    clock, config,
    error::Result,
    projects::{activity, areas, comments, compute, names, project, tasks},
};
use serde_json::{Value, json};

pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    answer(home, op, a).transpose()
}

fn answer(home: &Path, op: &str, a: &Value) -> Result<Option<Value>> {
    let s = |i: usize| a[i].as_str().unwrap_or_default();
    let areas_now = || areas::read(home);
    Ok(Some(match op {
        "home" => {
            let now = clock::local(a[0].as_i64().unwrap_or(0)).expect("a date");
            let archived = a[1].as_bool().unwrap_or(false);
            json!(compute::home(
                &project::list(home)?,
                &config::machine_name(home),
                &now,
                config::limits(home),
                archived
            ))
        }
        "project.create" => json!(project::create(home, &a[0])?),
        "project.update" => project::update(home, s(0), &a[1], None).map(|_| Value::Null)?,
        "project.rename" => json!(project::rename(home, s(0), &a[1])?),
        "project.summary" => {
            json!(project::save_summary(
                home,
                s(0),
                s(1),
                s(2),
                a[3].as_bool().unwrap_or(false)
            )?)
        }
        "board" => json!(tasks::board(home, s(0))?),
        "task.create" => json!(tasks::create(home, s(0), &a[1])?),
        "task.update" => json!(tasks::update(home, s(0), s(1), &a[2])?),
        "task.delete" => tasks::delete(home, s(0), s(1))?,
        "task.summary" => {
            let (open, done) = tasks::summary(home, s(0));
            json!({ "tasksOpen": open, "tasksDone": done })
        }
        "columns" => json!(tasks::write_columns(home, s(0), &a[1])?),
        "comments" => json!(comments::list(home, s(0), s(1))?),
        "comment.add" => json!(comments::add(home, s(0), s(1), &a[2])?),
        "comment.edit" => json!(comments::edit(home, s(0), s(1), s(2), &a[3])?),
        "comment.delete" => json!(comments::delete(home, s(0), s(1), s(2))?),
        "activity" => json!(activity::read(
            home,
            s(0),
            a[1].as_u64().unwrap_or(50) as usize,
            a[2].as_str()
        )),
        "since" => json!(activity::since(home, s(0))),
        "areas" => json!(areas_now()),
        "areas.save" => json!(areas::save(home, &a[0], &project::ids(home)?)?),
        "areas.counts" => {
            let counts = areas::counts(home, &project::ids(home)?)?;
            Value::Object(counts.into_iter().map(|(id, c)| (id, json!(c))).collect())
        }
        "area.of" => json!(areas::of_project(home, s(0), &areas_now())),
        "area.set" => json!({ "area": areas::set_of_project(home, s(0), &a[1])? }),
        "area.current" => json!(areas::current(home, &areas_now())),
        "area.setCurrent" => json!({ "current": areas::set_current(home, &a[0])? }),
        "names.old" => json!(names::name_old_files(&areas::scope_root(home, s(0))?.join("tasks"))?),
        "limits.write" => json!(config::write_limits(home, &a[0])?),
        "user.write" => json!(config::write_user_name(home, s(0))?),
        "user" => json!(config::user_name(home)),
        "machine.write" => json!(config::write_machine_name(home, s(0))?),
        "layout.write" => {
            let layout = config::clean_layout(&a[0]);
            json!(layout.map(|l| config::write_home_layout(home, &l)).transpose()?)
        }
        "layout" => json!(config::home_layout(home)),
        "order.write" => {
            let order = config::clean_project_order(&a[0]);
            json!(order.map(|o| config::write_project_order(home, &o)).transpose()?)
        }
        "order" => json!(config::project_order(home)),
        _ => return Ok(None),
    }))
}
