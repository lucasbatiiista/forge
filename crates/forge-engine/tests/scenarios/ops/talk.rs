use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering::Relaxed},
    },
};

use forge_engine::{
    error::Result,
    flow::{
        agents::{self, On, Wsl},
        intents, live, next, review_run,
        types::{Actor, DocKind},
    },
    system::{self, Env},
};
use serde::Serialize;
use serde_json::{Value, json};

/// The variables of a scenario.
static MACHINE: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    if !["talk.", "agents.", "live."].iter().any(|area| op.starts_with(area)) {
        return None;
    }
    let mut env = machine(home);
    if op == "talk.all" {
        // the folders of a real project are under the real one; no agent is looked for here
        let user = system::var("HOME").unwrap_or_default();
        std::sync::Arc::make_mut(&mut env).insert("HOME".into(), user);
    }
    system::with_env(env, || answer(home, op, a).transpose())
}

/// Beside the copy of the home, and gone with it.
fn own(home: &Path) -> PathBuf {
    let name = home.file_name().expect("a name").to_string_lossy();
    home.with_file_name(format!("{name}-talk"))
}
/// No real agent is ever found, nor its settings read.
fn machine(home: &Path) -> Env {
    let git = own(home).join("bin/git");
    if !git.exists() {
        fs::create_dir_all(own(home).join("bin")).expect("the folder");
        std::os::unix::fs::symlink("/usr/bin/git", git).expect("git");
    }
    let mut env = (*system::env()).clone();
    for name in ["CODEX_HOME", "XDG_CONFIG_HOME", "FORGE_HOME", "FORGE_LIVE"] {
        env.remove(name);
    }
    let at = |name| own(home).join(name).to_string_lossy().into_owned();
    env.extend([
        ("HOME".into(), at("user")),
        ("PATH".into(), at("bin")),
        ("FORGE_CORE".into(), "/opt/forge-core".into()),
    ]);
    env.extend(MACHINE.lock().expect("the variables").clone());
    env.into()
}
fn put(file: &Path, text: &str) {
    fs::create_dir_all(file.parent().expect("a folder")).expect("the folder");
    fs::write(file, text).expect("the file");
}
fn copy(from: &Path, to: &Path) {
    if from.is_dir() {
        for e in fs::read_dir(from).expect("the folder").flatten() {
            copy(&e.path(), &to.join(e.file_name()));
        }
    } else if from.exists() {
        fs::create_dir_all(to.parent().expect("a folder")).expect("the folder");
        fs::copy(from, to).expect("the copy");
        let at = fs::metadata(from).and_then(|m| m.modified()).expect("its date");
        let file = fs::File::options().write(true).open(to).expect("the copy");
        file.set_modified(at).expect("its date");
    }
}
/// What a call returns, or how it was refused; the text too, for the order of its keys (but for those of a view, which no
/// scenario compares).
fn said<T: Serialize>(done: Result<T>) -> Value {
    match done {
        Ok(v) => {
            let mut text = json!(v);
            if text["intent"].is_object() {
                text["intent"] = json!(0);
            }
            let view = text["canTerminal"] == true;
            json!([v, if view { String::new() } else { text.to_string() }])
        }
        Err(e) => json!({ "error": e.code.as_str(), "message": e.message }),
    }
}
fn words(v: &Value) -> Vec<String> {
    serde_json::from_value(v.clone()).unwrap_or_default()
}

fn names(home: &Path, p: &str) -> Vec<String> {
    let all = intents::list_intents(home, p).unwrap_or_default();
    let mut all: Vec<String> = all.into_iter().map(|i| i.name).collect();
    all.sort();
    all
}
fn everything(home: &Path, vias: &Value) -> Value {
    let vias: Vec<&str> = vias
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut projects: Vec<String> = fs::read_dir(home.join("projects"))
        .expect("the projects")
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    projects.sort();
    let of = |p: String| {
        let kept: Vec<Value> = names(home, &p)
            .iter()
            .map(|r| {
                let mut all = vec![
                    said(live::live_view(home, &p, r)),
                    json!(live::live_items(home, &p, r)),
                    json!(live::saved_run(home, &p, r)),
                ];
                let before = |via| intents::get_intent(home, &p, r).map(|i| live::talk_before(home, &i, via));
                all.extend(vias.iter().map(|via| said(before(via))));
                json!(all)
            })
            .collect();
        let mut args = vec![p.as_str()];
        args.extend(&vias);
        json!([p, kept, next_steps(home, &json!(args))])
    };
    projects.into_iter().map(of).collect()
}

fn next_steps(home: &Path, a: &Value) -> Value {
    static COPIES: AtomicU32 = AtomicU32::new(1);
    let p = a[0].as_str().unwrap_or_default();
    let there = own(home).join(format!("next-{}", COPIES.fetch_add(1, Relaxed)));
    let project = format!("projects/{p}");
    for part in [
        "config.toml",
        "local/machine.toml",
        "local/agents",
        "local/reviews",
        "local/build",
        &project,
    ] {
        copy(&home.join(part), &there.join(part));
    }
    let all = names(&there, p);
    let one = |r: &String| {
        let mut out = vec![json!(r)];
        for via in a.as_array().into_iter().flatten().skip(1) {
            let by = Actor::new(via.as_str().unwrap_or_default());
            out.push(said(next::next_step(&there, p, r, &by)));
        }
        for kind in [DocKind::Prd, DocKind::Spec] {
            out.push(said(
                intents::get_intent(&there, p, r).and_then(|i| next::review_material(&there, &i, kind)),
            ));
        }
        out
    };
    let steps = json!(all.iter().map(one).collect::<Vec<_>>());
    let _ = fs::remove_dir_all(&there);
    steps
}

fn answer(home: &Path, op: &str, a: &Value) -> Result<Option<Value>> {
    let s = |i: usize| a[i].as_str().unwrap_or_default();
    let (p, r) = (s(0), s(1));
    Ok(Some(match op {
        "talk.all" => everything(home, a),
        "talk.next" => next_steps(home, a),
        "talk.findings" => {
            let all = a.as_array().into_iter().flatten();
            all.map(|x| said(review_run::findings_in(x.as_str().unwrap_or_default())))
                .collect()
        }
        "talk.machine" => {
            use std::os::unix::fs::PermissionsExt;
            let own = own(home);
            let _ = fs::remove_dir_all(&own);
            fs::create_dir_all(own.join("bin"))?;
            fs::create_dir_all(own.join("user"))?;
            for name in words(&a[0]) {
                let file = own.join("bin").join(name);
                put(&file, "#!/bin/sh\n");
                fs::set_permissions(&file, fs::Permissions::from_mode(0o755))?;
            }
            for (name, text) in a[1].as_object().into_iter().flatten() {
                put(&own.join("user").join(name), text.as_str().unwrap_or_default());
            }
            *MACHINE.lock().expect("the variables") = serde_json::from_value(a[2].clone()).unwrap_or_default();
            Value::Null
        }
        "agents.known" => said(Ok(agents::known_agents())),
        "agents.here" => said(Ok(agents::installed_agents())),
        "agents.last" => json!(agents::last_agent(home, p)),
        "agents.remember" => json!(agents::remember_agent(home, p, r)?),
        "agents.choose" => said(agents::choose_agent(home, p, &a[1], a[2] == true)),
        "agents.run" => said(agents::agent_run(home, Some(p), r, &a[2])),
        "agents.folder" => json!(agents::folder_of(home, p)?),
        "agents.reviewer" => json!(review_run::reviewer_for(home, p, r, a[2].as_str())),
        "agents.command" => {
            let i = intents::get_intent(home, p, r)?;
            let argv = agents::continue_command(&i, s(2));
            let on = |on: On| {
                let mut all = vec![agents::copy_command(&i, s(2), on)];
                for d in ["/tmp/x", "/tmp/a b", "/tmp/it's ç"] {
                    all.push(agents::script_for(
                        &argv,
                        Path::new(d),
                        Path::new(&format!("{d}-dir")),
                        on,
                    ));
                }
                all
            };
            json!([On::Linux, On::Mac, On::Windows].map(on))
        }
        "agents.terminal" => {
            let on = match r {
                "darwin" => On::Mac,
                "win32" => On::Windows,
                _ => On::Linux,
            };
            let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
            let wsl = a[2].is_object().then(|| Wsl {
                distro: text(&a[2]["distro"]),
                user: text(&a[2]["user"]),
            });
            let has = words(&a[3]);
            json!(agents::terminal_command(p, on, wsl.as_ref(), |c| {
                has.iter().any(|h| h == c)
            }))
        }
        "agents.custom" => json!(agents::custom_command(p, r, s(2), &words(&a[3]))),
        "live.view" => said(live::live_view(home, p, r)),
        "live.items" => json!(live::live_items(home, p, r)),
        "live.saved" => json!(live::saved_run(home, p, r)),
        "live.chosen" => json!(live::chosen_for(home, p, r)),
        "live.choose" => said(live::choose_for(home, p, r, &a[2])),
        "live.before" => json!(live::talk_before(home, &intents::get_intent(home, p, r)?, s(2))),
        "live.start" => said(live::start_live(home, p, r, &a[2])),
        "live.review" => said(live::start_review(home, p, r, &a[2])),
        "live.stop" => said(live::stop_live(home, p, r)),
        _ => return Ok(None),
    }))
}
