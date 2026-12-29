//! What the Home shows, from every project at once.

use std::{path::Path, thread, time::Duration};

use serde_json::{Map, Value, json};

use super::{
    Action, Context,
    schema::{Kind::*, may},
};
use crate::{
    clock, disk,
    error::Result,
    flow::{reviews, units},
    projects::{activity, areas, comments, home, notes, project, summary_run, tasks},
    sync, work,
};

const NOT_A_TOOL: &str = "it is how the app draws its Home; list_tasks, list_notes and get_activity give the same";

/// Every scope there is: those without a project first.
pub(super) fn scopes(home: &Path) -> Result<Vec<String>> {
    let mut all = areas::loose_ids(home);
    all.extend(project::ids(home)?);
    Ok(all)
}

/// What the files that show everywhere were last changed at: preferences, photo, this machine, the last sync.
fn preferences_at(home: &Path) -> f64 {
    let files = ["config.toml", "avatar.webp", "local/machine.toml", "local/sync.json"];
    files.iter().map(|f| disk::mtime(&home.join(f))).sum()
}

fn load(home: &Path) -> Result<Value> {
    let mut data = home::load(home, &clock::now())?;
    summary_run::in_list(home, &mut data.projects);
    Ok(json!(data))
}

/// Tells the app what changes, whoever changes it: `{ kind: "home", home }`, and `config` or `sync` alone.
fn watch(c: &Context) -> Result<Value> {
    let show = || -> Result<()> {
        let _turn = super::reading();
        c.link.event(json!({ "kind": "home", "home": load(&c.home)? }));
        Ok(())
    };
    let look = || {
        let going = (work::version(), reviews::reviews_version(), units::build_version());
        (home::signature(&c.home), going, clock::now().date())
    };
    let (mut seen, mut config, mut syncing) = (look(), preferences_at(&c.home), sync::is_running(&c.home));
    show()?;
    while !c.link.is_canceled() {
        thread::sleep(Duration::from_millis(500));
        let (now, preferences) = (look(), preferences_at(&c.home));
        let changed = preferences != config;
        if changed {
            config = preferences;
            c.link.event(json!({ "kind": "config" }));
        }
        // the limits, in the preferences, change what needs attention
        if now != seen || changed {
            seen = now;
            let _ = show(); // a file half written: the next look tells
        }
        if sync::is_running(&c.home) != syncing {
            syncing = !syncing;
            c.link.event(json!({ "kind": "sync" }));
        }
    }
    Ok(Value::Null)
}

pub const ACTIONS: &[Action] = &[
    Action::work(
        "home.watch",
        "What changes",
        "Told as it happens, from whichever entry",
        &[],
        watch,
    )
    .gives("null")
    .no_tool("an agent reads what it needs when it needs it; nothing can be told to it between two of its calls")
    .no_command("forge, the terminal's own screen, shows what changes; a command answers once"),
    Action::read(
        "home.get",
        "The Home",
        "The projects of the current area, with what needs attention",
        &[],
        |c| load(&c.home),
    )
    .gives("HomeData")
    .by_tool("overview"),
    Action::read(
        "home.tasks",
        "Every task",
        "The board of every project and of the tasks without one, and the latest comments",
        &[],
        |c| {
            let mut boards = Map::new();
            let mut said: Vec<Value> = Vec::new();
            for id in scopes(&c.home)? {
                // one without a board that can be read shows no tasks
                let Ok(board) = tasks::board(&c.home, &id) else {
                    continue;
                };
                for t in board.tasks.iter().filter(|t| t.comments.unwrap_or(0) > 0) {
                    for x in comments::list(&c.home, &id, &t.id)? {
                        said.push(json!({
                            "project": id, "task": t.id, "author": x.author, "machine": x.machine, "created": x.created
                        }));
                    }
                }
                boards.insert(id, json!(board));
            }
            let at = |v: &Value| crate::clock::parse(v["created"].as_str().unwrap_or_default()).unwrap_or(i64::MIN);
            said.sort_by_key(|v| std::cmp::Reverse(at(v)));
            said.truncate(50);
            Ok(json!({ "boards": boards, "comments": said }))
        },
    )
    .gives("HomeTasks")
    .by_tool("list_tasks"),
    Action::read(
        "home.notes",
        "Recent notes",
        "The notes changed last, from every project, and how many each has",
        &[may("limit", Whole, "At most this many (default 40, max 500)")],
        |c| {
            let (notes, counts) = notes::recent(&c.home, &scopes(&c.home)?, c.count("limit", 40, 500));
            Ok(json!({ "notes": notes, "counts": counts }))
        },
    )
    .gives("HomeNotes")
    .no_tool(NOT_A_TOOL),
    Action::read(
        "home.activity",
        "Activity everywhere",
        "What changed in every project, newest first",
        &[may("limit", Whole, "At most this many (default 60, max 500)")],
        |c| {
            let ids = scopes(&c.home)?;
            let since: Map<String, Value> = ids
                .iter()
                .filter_map(|id| Some((id.clone(), json!(activity::since(&c.home, id)?))))
                .collect();
            let events = activity::read_across(&c.home, &ids, c.count("limit", 60, 500), None);
            Ok(json!({ "events": events, "since": since }))
        },
    )
    .gives("Activity")
    .by_tool("get_activity"),
];
