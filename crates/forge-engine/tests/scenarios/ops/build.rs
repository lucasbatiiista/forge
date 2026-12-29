use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use forge_engine::{
    error::Result,
    flow::{
        build, build_git as git,
        intents::{folder_of, get_intent},
        plan::read_repos,
        types::{Actor, IntentView, State},
        units,
    },
    formats::yaml,
    re,
    system::{self, Env},
};
use serde_json::{Map, Value, json};

#[path = "../../build_tools/mod.rs"]
mod build_tools;

/// Only the stand-ins: without them nothing here runs.
static TOOLS: Mutex<Option<Env>> = Mutex::new(None);

pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    if !op.starts_with("build.") && op != "bg" {
        return None;
    }
    let name = home.file_name().expect("a name").to_string_lossy();
    let own = home.with_file_name(format!("{name}-work"));
    if op == "build.tools" {
        let hosts: Vec<&str> = a[0]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        *TOOLS.lock().expect("the tools") = Some(build_tools::install(&own, &hosts));
        return Some(Ok(Value::Null));
    }
    let env = TOOLS
        .lock()
        .expect("the tools")
        .clone()
        .expect("build.tools comes first");
    system::with_env(env, || Some(answer(home, &own, op, a)))
}

fn answer(home: &Path, own: &Path, op: &str, a: &Value) -> Result<Value> {
    let s = |i: usize| a[i].as_str().unwrap_or_default();
    let (p, r) = (s(0), s(1));
    let by = Actor::new(a[3].as_str().unwrap_or("ui"));
    let ends = |started: Result<build::Started>| {
        started?.wait();
        settle(home, p, r)
    };
    Ok(match op {
        "build.plays" => {
            build_tools::plays(own, &a[0]);
            Value::Null
        }
        "build.start" => ends(build::start_build(home, p, r, &a[2], &by))?,
        "build.decide" => ends(build::decide_unit(home, p, r, &read(home, p, r, &a[2])?, &by))?,
        "build.evaluate" => ends(build::evaluate_build(home, p, r, &read(home, p, r, &a[2])?, &by))?,
        "build.merge" => {
            build::merge_build(home, p, r, &a[2], &by)?;
            settle(home, p, r)?
        }
        "build.refresh" => json!(build::refresh_build(home, p, r, &by)?),
        "build.mode" => json!(build::set_build_mode(home, p, r, &a[2], &by)?),
        "build.stop" => json!(build::stop_build(home, p, r)?),
        "build.close" => {
            build::close_build(home, p, r)?;
            Value::Null
        }
        "build.view" => {
            let given = match a.get(2) {
                Some(v) if !v.is_null() => Some(build::chosen(
                    home,
                    &get_intent(home, p, r)?,
                    read_repos(&placed(own, v), &by)?,
                )?),
                _ => None,
            };
            json!(build::build_view(home, p, r, given.as_deref())?)
        }
        "build.diff" => json!(build::build_diff(home, p, r, a[2].as_str())?),
        "build.asked" => asked(own)?,
        "build.hosts" => json!(fs::read_to_string(own.join("host")).ok()),
        "build.sorted" => {
            sort(&home.join("projects").join(p).join("work"))?;
            Value::Null
        }
        "build.put" => {
            build_tools::put(&own.join(p), r);
            Value::Null
        }
        "build.gone" => {
            fs::remove_file(own.join(p))?;
            Value::Null
        }
        _ => plain_git(own, a)?,
    })
}

/// `@own` is the folder of the scenario.
fn placed(own: &Path, v: &Value) -> Value {
    let text = v.to_string().replace("@own", &own.display().to_string());
    serde_json::from_str(&text).expect("JSON")
}
/// `head`: "read" is what is there now to be read.
fn read(home: &Path, p: &str, r: &str, input: &Value) -> Result<Value> {
    let mut input = input.clone();
    if input["head"] == "read" {
        let v = build::build_view(home, p, r, None)?;
        let waits = v.units.iter().filter_map(|u| u.record.as_ref());
        let unit = waits.filter(|u| u.state == State::Waiting).find_map(|u| u.head.clone());
        input["head"] = json!(unit.or(v.closing.head));
    }
    Ok(input)
}
/// The intent, once nobody works on it. How long each thing took is not the same twice: it is written as zero.
fn settle(home: &Path, p: &str, r: &str) -> Result<Value> {
    let name = folder_of(home, p, r)?;
    let work = home.join("projects").join(p).join("work").join(&name);
    let mut files = vec![
        work.join("closing.yaml"),
        home.join("local/build").join(p).join(format!("{name}.jsonl")),
    ];
    if let Ok(units) = fs::read_dir(work.join("units")) {
        files.extend(units.filter_map(|f| Some(f.ok()?.path())));
    }
    for file in files.iter().filter(|f| f.exists()) {
        let text = fs::read_to_string(file)?;
        let text = re!(r#"(seconds"?: ?)[0-9.]+"#).replace_all(&text, "${1}0");
        fs::write(file, &*text)?;
    }
    // each engine writes the keys of a line in its own order
    let log = home.join("local/build").join(p).join(format!("{name}.jsonl"));
    if let Ok(text) = fs::read_to_string(&log) {
        let keys = |l: &str| {
            let line: BTreeMap<String, Value> = serde_json::from_str(l).expect("a line of the log");
            serde_json::to_string(&line).expect("JSON") + "\n"
        };
        fs::write(&log, text.lines().map(keys).collect::<String>())?;
    }
    let i: IntentView = get_intent(home, p, r)?;
    let units: Vec<_> = i
        .units()
        .iter()
        .map(|u| units::read_unit(home, p, &name, &u.key))
        .collect();
    Ok(json!({
        "intent": i, "units": units, "closing": units::read_closing(home, p, &name),
        "log": units::flow_events(home, p, &name, 0, None),
    }))
}
/// Each engine writes the keys of a record in its own order: at the end, every file of the work as sorted JSON.
fn sort(dir: &Path) -> Result<()> {
    fn sorted(v: Value) -> Value {
        match v {
            Value::Array(a) => a.into_iter().map(sorted).collect(),
            Value::Object(o) => {
                let all: BTreeMap<String, Value> = o.into_iter().map(|(k, v)| (k, sorted(v))).collect();
                json!(all)
            }
            v => v,
        }
    }
    for f in fs::read_dir(dir)?.filter_map(std::result::Result::ok).map(|f| f.path()) {
        if f.is_dir() {
            sort(&f)?;
        } else if f.extension().is_some_and(|x| x == "yaml") {
            let v: Value = yaml::parse(&fs::read_to_string(&f)?).expect("YAML");
            fs::write(&f, sorted(v).to_string())?;
        }
    }
    Ok(())
}
/// What every agent was told, and where it was.
fn asked(own: &Path) -> Result<Value> {
    let mut all = Map::new();
    let mut files: Vec<PathBuf> = fs::read_dir(own.join("asked"))?
        .filter_map(|f| Some(f.ok()?.path()))
        .collect();
    files.sort();
    for file in files.iter().filter(|f| f.extension().is_some_and(|x| x == "text")) {
        let line: Value = serde_json::from_str(&fs::read_to_string(file)?).expect("JSON");
        let cwd = fs::read_to_string(file.with_extension("cwd"))?;
        let args = fs::read_to_string(file.with_extension("args"))?;
        // what the engine's own program is called is not the same
        let args: Vec<&str> = args.split('\0').filter(|x| !x.contains("\"command\"")).collect();
        let resumed = args.contains(&"--resume");
        let args: Vec<&str> = args.into_iter().filter(|x| !x.starts_with("s-")).collect();
        let name = file.file_stem().expect("a name").to_string_lossy().into_owned();
        all.insert(
            name,
            json!({ "text": line["message"]["content"], "cwd": cwd, "args": args, "resumed": resumed }),
        );
    }
    Ok(Value::Object(all))
}

fn plain_git(own: &Path, a: &Value) -> Result<Value> {
    let s = |i: usize| a[i].as_str().unwrap_or_default();
    let dir = own.join(s(1));
    let list = |i: usize| -> Vec<String> {
        let all = a[i].as_array().into_iter().flatten();
        all.filter_map(|x| x.as_str().map(Into::into)).collect()
    };
    let tip = |t: git::Tip| json!([t.name, t.tip]);
    Ok(match s(0) {
        "is_ancestor" => json!(git::is_ancestor(&dir, s(2), s(3))?),
        "top" => json!(git::top_of(&dir)?),
        "main" => json!(git::main_of(&dir)?),
        "fork" => json!(git::fork_of(&dir, s(2))?),
        "code" => tip(git::code_of(&dir)?),
        "tip" => json!(git::branch_tip(&dir, s(2))?),
        "identity" => json!(git::need_identity(&dir)?),
        "intent" => json!(git::intent_branch(&dir, s(2))?),
        "joined" => json!(git::joined(&dir, s(2), s(3), s(4))?),
        "move" => json!(git::move_to(&dir, s(2), s(3))?),
        "open" => json!(git::open_worktree(&dir, &own.join(s(2)), s(3), s(4), a[5] == true)?),
        "open_at" => json!(git::open_at(&dir, &own.join(s(2)), s(3))?),
        "close" => json!(git::close_worktree(&dir, &own.join(s(2)))?),
        "untracked" => json!(git::untracked(&dir)?),
        "tidy" => json!(git::tidy(&dir, &list(2))?),
        "commit" => json!(git::commit_all(&dir, s(2), &list(3))?),
        "commit_files" => json!(git::commit_files(&dir, &list(2), s(3))?),
        "changed" => json!(git::changed_files(&dir, s(2), s(3))?),
        "tracked" => json!(git::tracked_files(&dir, s(2))?),
        "hashes" => json!(git::hashes_of(&dir, s(2), &list(3))?),
        "put_back" => json!(git::put_back(&dir, s(2), &list(3))?),
        "size" => json!(git::size_of(&dir, s(2), s(3))?),
        "diff" => {
            let max = a[4].as_u64().unwrap_or(0) as usize;
            json!(git::diff_of(&dir, s(2), s(3), max, s(5))?)
        }
        "state" => {
            let within = a[2].as_str().map(|w| own.join(w));
            let f = git::folder_state(&dir, within.as_deref());
            json!([format!("{:?}", f.state).to_lowercase(), f.files, f.out])
        }
        "start" => json!(git::start_repo(&dir)?),
        "busy" => json!(git::busy_main(&dir)?),
        "land" => json!(git::land_here(&dir, s(2), s(3))?.map(tip)),
        "push" => json!(git::push_to(&dir, s(2))?),
        "fetch" => json!(git::fetch_main(&dir, s(2))?),
        x => panic!("no operation {x}"),
    })
}
