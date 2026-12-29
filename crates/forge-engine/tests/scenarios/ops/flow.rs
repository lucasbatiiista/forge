use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
};

use forge_engine::{
    error::Result,
    flow::{
        delete, graph, hosts, intents, issue_link, issues, plan, plan_list, prd, prd_text, reviews, rounds, split,
        types::{self, Actor, DocKind, Host, IntentView, Word},
        units,
    },
    system::{self, Env},
};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};

/// The PATH with the stand-ins of a scenario.
static TOOLS: Mutex<Option<Env>> = Mutex::new(None);

pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    let env = TOOLS.lock().expect("the tools").clone();
    system::with_env(env.unwrap_or_else(system::env), || answer(home, op, a).transpose())
}

/// Beside the copy of the home, and gone with it.
fn own(home: &Path) -> PathBuf {
    let name = home.file_name().expect("a name").to_string_lossy();
    home.with_file_name(format!("{name}-work"))
}
fn git(home: &Path, name: &str, args: &[&str]) -> String {
    let mut c = Command::new("git");
    c.arg("-C").arg(own(home).join(name)).args(args);
    c.envs([
        ("GIT_CONFIG_GLOBAL", "/dev/null"),
        ("GIT_CONFIG_SYSTEM", "/dev/null"),
        // or git takes the name of the account, where it has one
        ("GIT_CONFIG_COUNT", "1"),
        ("GIT_CONFIG_KEY_0", "user.useConfigOnly"),
        ("GIT_CONFIG_VALUE_0", "true"),
        ("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z"),
        ("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z"),
    ]);
    let out = c.output().expect("git");
    String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).into_owned()
}
fn put(file: &Path, text: &str) {
    fs::create_dir_all(file.parent().expect("a folder")).expect("the folder");
    fs::write(file, text).expect("the file");
}
fn of<T: DeserializeOwned>(v: &Value) -> T {
    serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{e}: {v}"))
}
fn each<T: serde::Serialize>(a: &Value, f: impl Fn(&str) -> T) -> Value {
    let all = a.as_array().into_iter().flatten();
    all.map(|v| json!(f(v.as_str().unwrap_or_default()))).collect()
}
fn problems(all: &[prd_text::DocProblem]) -> Vec<Value> {
    all.iter().map(|p| json!([p, prd_text::problem_text(p)])).collect()
}

#[allow(clippy::too_many_lines)]
fn answer(home: &Path, op: &str, a: &Value) -> Result<Option<Value>> {
    let s = |i: usize| a[i].as_str().unwrap_or_default();
    let by = |i: usize| Actor::new(a[i].as_str().unwrap_or("ui"));
    let (p, r) = (s(0), s(1));
    let kind = || DocKind::of(s(2)).expect("prd or spec");
    let host = |i: usize| Host::of(s(i)).expect("a host");
    let own = own(home);
    let view = |v: Result<IntentView>| v.map(|v| json!(v));
    Ok(Some(match op {
        "intent.create" => json!(intents::create_intent(home, p, &a[1], &by(2), None)?),
        "intent.start" => json!(intents::start_intent(home, p, &a[1], &by(2))?),
        "intent.list" => json!(intents::list_intents(home, p)?),
        "intent.across" => json!(intents::list_intents_across(home, &of::<Vec<String>>(&a[0]))?),
        "intent" => view(intents::get_intent(home, p, r))?,
        "intent.children" => json!(intents::children_of(home, p, r)?),
        "intent.find" => json!(intents::find_intent(home, p)?),
        "intent.of_task" => json!(intents::intent_of_task(home, p, r)?),
        "intent.of_issue" => json!(intents::intent_of_issue(home, p, r)?),
        "intent.issue" => json!(intents::read_issue(home, p, r)?),
        "intent.issue.shown" => json!(intents::read_issue(home, p, r)?.map(|t| issues::issue_to_show(&t))),
        "intent.history" => json!(intents::intent_history(home, p, r)?),
        "intent.cancel" => view(intents::cancel_intent(home, p, r, &by(2)))?,
        "intent.reopen" => view(intents::reopen_intent(home, p, r, &by(2)))?,
        "intent.delete" => json!({ "id": delete::delete_intent(home, p, r)?.trash }),
        "intent.restore" => json!(delete::restore_intent(home, p, r)?),
        "intent.begin" => view(intents::start_stage(home, p, r, &by(2)))?,
        "intent.propose" => view(intents::propose_profile(home, p, r, &a[2], &by(3)))?,
        "intent.decide" => view(split::decide_on(home, p, r, &a[2], &by(3)))?,
        "intent.split" => view(split::propose_split(home, p, r, &a[2], &by(3)))?,
        "intent.relate" => view(split::set_relations(home, p, r, &a[2], &by(3)))?,
        "intent.ask" => view(rounds::ask_questions(home, p, r, &a[2], &by(3)))?,
        "intent.answer" => view(rounds::answer_questions(home, p, r, &a[2], &by(3)))?,
        "intent.facts" => view(rounds::record_facts(home, p, r, &a[2], &by(3)))?,
        "intent.interviewed" => view(rounds::close_interview(home, p, r, &by(2)))?,
        "intent.rounds" => {
            let all = rounds::read_interview(home, p, r)?;
            json!({ "rounds": all.rounds, "facts": all.facts })
        }
        "intent.criteria" => json!(prd::read_criteria(home, p, r)),
        "intent.submit" => view(prd::submit_doc(home, p, r, kind(), &a[3], &by(4)))?,
        "intent.doc" => json!(prd::read_doc(home, p, r, kind(), &a[3])?),
        "intent.plan" => view(plan::propose_plan(home, p, r, &a[2], &by(3)))?,
        "intent.findings" => {
            reviews::answer_findings(home, &intents::get_intent(home, p, r)?, &a[2])?;
            view(intents::get_intent(home, p, r))?
        }
        "intent.reviewed" => json!(reviews::add_review(home, p, r, of(&a[2]))?),
        "intent.mark" => {
            if a[2].is_null() {
                reviews::clear_mark(home, p, r);
            } else {
                let mark = reviews::Mark {
                    pid: std::process::id(),
                    ..of(&a[2])
                };
                reviews::set_mark(home, p, r, &mark)?;
            }
            Value::Null
        }
        "intent.building" => {
            if a[2] == true {
                let mark = units::BuildMark {
                    pid: std::process::id(),
                    at: "x".into(),
                    child: None,
                };
                units::set_build_mark(home, p, r, &mark)?;
            } else {
                units::clear_build_mark(home, p, r);
            }
            Value::Null
        }
        "title" => each(a, intents::title_from),
        "flow.again" => {
            let mut out = Vec::new();
            for i in intents::list_intents(home, p)? {
                let mut seen = Vec::new();
                let r = &i.name;
                if let Ok((it, _)) = intents::read_one(home, p, r) {
                    intents::write_intent(home, p, r, &it)?;
                    for u in i.units() {
                        let unit = units::read_unit(home, p, r, &u.key);
                        if let Some(unit) = &unit {
                            units::write_unit(home, p, r, unit)?;
                        }
                        seen.push(json!(unit));
                    }
                    let closing = units::read_closing(home, p, r);
                    if let Some(closing) = &closing {
                        units::write_closing(home, p, r, closing)?;
                    }
                    seen.push(json!(closing));
                }
                out.push(seen);
            }
            json!(out)
        }
        "flow.unit" => {
            units::write_unit(home, p, r, &of(&a[2]))?;
            json!(units::read_unit(home, p, r, a[2]["key"].as_str().unwrap_or_default()))
        }
        "flow.closing" => {
            units::write_closing(home, p, r, &of(&a[2]))?;
            json!(units::read_closing(home, p, r))
        }
        "flow.log" => {
            for e in a.as_array().into_iter().flatten().skip(2) {
                units::add_flow(home, p, r, &of(e))?;
            }
            Value::Null
        }
        "flow.events" => {
            let after = a[2].as_u64().unwrap_or(0) as usize;
            json!(units::flow_events(home, p, r, after, a[3].as_str()))
        }
        "flow.summary" => {
            json!(forge_engine::flow::flow_state::summary(&units::flow_events(
                home, p, r, 0, None
            )))
        }
        "flow.commands" => {
            if !a[2].is_null() {
                units::save_commands(home, p, r, &of(&a[2]))?;
            }
            json!(units::saved_commands(home, p, r))
        }
        "issue.link" => each(a, |l| {
            issue_link::issue_link(l)
                .map(|l| json!({ "kind": l.kind, "host": l.host, "repo": l.repo, "number": l.number, "url": l.url }))
        }),
        "issue.list" => json!(issues::list_issues(home, p, a[1].as_str())?),
        "host.of" => each(a, hosts::host_of),
        "host.use" => json!(hosts::can_use(host(0), r)),
        "host.create" => json!(hosts::create_there(&own.join(p), host(1), s(2))?),
        "host.open" => {
            let text = |k: &str| a[2][k].as_str().unwrap_or_default();
            let new = hosts::NewRequest {
                from: text("from"),
                into: text("into"),
                title: text("title"),
                text: text("text"),
            };
            json!(hosts::open_request(&own.join(p), r, &new)?)
        }
        "host.request" => json!(hosts::request_of(&own.join(p), r, s(2))?),
        "host.merge" => json!(hosts::merge_request(&own.join(p), r, s(2), s(3))?),
        "prd.check" => each(a, |t| problems(&prd_text::check_prd(t))),
        "spec.check" => json!(problems(&prd_text::check_spec(p, &of::<Vec<String>>(&a[1])))),
        "short.check" => each(a, |t| problems(&prd_text::check_short(t))),
        "criteria.of" => json!(prd_text::criteria_of(p, a[1] == true)),
        "section.text" => {
            let n = |i: usize| a[i].as_u64().unwrap_or(0);
            json!(prd_text::section_text(p, n(1), n(2) as usize))
        }
        "doc.diff" => json!(prd_text::diff_lines(p, r)),
        "plan.check" => {
            let one = |c: &Value| types::Criterion {
                id: of(&c["id"]),
                text: of(&c["text"]),
            };
            let criteria: Vec<_> = a[1].as_array().into_iter().flatten().map(one).collect();
            json!(plan_list::check_plan(
                &of::<Vec<_>>(&a[0]),
                &criteria,
                &of::<Vec<_>>(&a[2])
            ))
        }
        "plan.repos" => json!(plan_list::check_repos(
            &of::<Vec<_>>(&a[0]),
            &of::<Vec<_>>(&a[1]),
            &of::<Vec<_>>(&a[2])
        )),
        "plan.placed" => {
            let (repos, units) = plan_list::placed(p, &of::<Vec<_>>(&a[1]), of(&a[2]), of(&a[3]));
            json!({ "repos": repos, "units": units })
        }
        "plan.folder" => {
            let root = a[0].as_str();
            let rest = Value::Array(a.as_array().into_iter().flatten().skip(1).cloned().collect());
            each(&rest, |f| {
                json!([
                    plan_list::folder_of(f, root),
                    plan_list::is_place(f),
                    plan_list::full_path(f, root)
                ])
            })
        }
        "plan.graph" => {
            let nodes: Vec<types::PlanUnit> = of(&a[0]);
            json!({
                "cycle": graph::cycle_in(&nodes), "phases": graph::phases_of(&nodes),
                "order": graph::creation_order(&nodes),
            })
        }
        "hand.write" => {
            let path = home.join(p);
            if a[1].is_null() {
                let gone = if path.is_dir() {
                    fs::remove_dir_all(path)
                } else {
                    fs::remove_file(path)
                };
                gone?;
            } else {
                put(&path, r);
            }
            Value::Null
        }
        "hand.replace" => {
            let text = fs::read_to_string(home.join(p))?.replacen(r, s(2), 1);
            put(&home.join(p), &text);
            Value::Null
        }
        "hand.read" => json!(fs::read_to_string(home.join(p)).ok()),
        "git.new" => {
            put(&own.join(p).join("README.md"), "# Repo\n");
            git(home, p, &["init", "-q", "-b", "main"]);
            for (k, v) in [
                ("user.name", "Ana"),
                ("user.email", "ana@example.com"),
                ("commit.gpgsign", "false"),
            ] {
                git(home, p, &["config", k, v]);
            }
            git(home, p, &["add", "-A"]);
            git(home, p, &["commit", "-q", "-m", "first"]);
            json!(own.join(p))
        }
        "git" => {
            let args: Vec<&str> = a
                .as_array()
                .into_iter()
                .flatten()
                .skip(1)
                .filter_map(Value::as_str)
                .collect();
            json!(git(home, p, &args))
        }
        "git.write" => {
            put(&own.join(p).join(r), s(2));
            Value::Null
        }
        "git.folder" => {
            fs::create_dir_all(own.join(p))?;
            json!(own.join(p))
        }
        "path.calls" => {
            let calls = fs::read_to_string(own.join("calls"))?;
            let mut lines: Vec<&str> = calls.split('\n').collect();
            lines.sort_unstable();
            json!(lines)
        }
        "path.tools" => {
            // the only folder of the PATH, so that the real ones never run
            let bin = own.join("bin");
            fs::create_dir_all(&bin)?;
            #[cfg(unix)]
            for name in ["sh", "cat", "sed", "basename", "dirname", "git"] {
                let real = ["/usr/bin", "/bin"].map(|d| Path::new(d).join(name));
                let real = real.iter().find(|p| p.exists()).expect("the program");
                if !bin.join(name).exists() {
                    std::os::unix::fs::symlink(real, bin.join(name))?;
                }
            }
            for (name, script) in of::<Map<String, Value>>(&a[0]) {
                put(&bin.join(&name), script.as_str().unwrap_or_default());
                #[cfg(unix)]
                fs::set_permissions(bin.join(&name), std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
            }
            let mut env = (*system::env()).clone();
            env.insert("PATH".into(), bin.display().to_string());
            *TOOLS.lock().expect("the tools") = Some(Arc::new(env));
            Value::Null
        }
        _ => return Ok(None),
    }))
}
