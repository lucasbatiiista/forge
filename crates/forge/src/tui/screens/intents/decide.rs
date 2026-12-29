//! What the user can do with an intent, wherever it shows: each one is an action of the engine, which decides whether it
//! can be done.

use serde_json::{Value, json};

use super::{
    Intents, View, build,
    editor::{Editor, repos_of},
    graph::strings,
    model::{Intent, LEVELS, Live, PROFILES, TYPES, is_short, profile_name, text, type_for, via_name},
    page::open_questions,
    quiz::{Asked, Quiz, Way},
};
use crate::{
    lang::{any, t, tv},
    text::line,
    tui::{
        Cx, Target,
        form::{Field, Form},
        menu::{Choice, Menu},
        on,
    },
};

#[derive(Debug, Clone)]
pub enum Act {
    Nothing,
    Cancel,
    Reopen,
    Delete,
    Triage,
    /// It becomes several.
    Divide,
    KeepOne,
    Retype,
    Questions,
    /// Another answer to one of them.
    Change(String),
    Level(&'static str),
    Levels,
    Document(&'static str),
    SplitList,
    /// The list was confirmed, and not all of it was created.
    SplitRest,
    /// Goes on without waiting for the others, or waits again.
    Release(bool),
    GoOn,
    Start,
    Stop,
    Talk,
    Construction,
    Go(String),
    Approve,
    Ask,
    Version,
    Compare,
    Review,
    Edit,
    Build(build::Do),
}

/// Decides, and says what was done.
fn decide(cx: &mut Cx, i: &Intent, more: Value, done: impl Into<String>) {
    cx.act("intent.decide", i.with(&more), done);
}

/// Writes to the agent, or has it go on. When another one seems to be at work the user says whether to go on anyway.
pub fn write(cx: &mut Cx, i: &Intent, more: Value) {
    let input = i.with(&more);
    let mut forced = input.clone();
    forced["force"] = true.into();
    cx.ask("conversation.write", input, move |app, answer| match answer {
        Ok(_) => {}
        Err(e) if e.code == "exists" => {
            let choices = vec![Choice::new(t("not-now")), Choice::new(t("ag.startAnyway"))];
            app.cx.open(Menu::new(t("ag.elsewhere"), choices, move |app, i| {
                if i == 1 {
                    app.cx.ask("conversation.write", forced, |app, answer| {
                        if let Err(e) = answer {
                            app.cx.fail(&e);
                        }
                    });
                }
            }));
        }
        Err(e) => app.cx.fail(&e),
    });
}

/// How to open the agent's own program, which is not done from here.
pub fn command(i: &Intent, agent: Option<&str>) -> String {
    let agent = agent.map(|a| format!(" --agent {a}")).unwrap_or_default();
    format!("forge continue {} --project {}{agent}", i.id, i.project)
}

/// The agents that can be chosen, with the last one used marked. Those that do not work inside Forge are not there.
fn pick_agent(cx: &mut Cx, agents: Option<&Value>, now: Option<&str>, then: impl FnOnce(&mut Cx, String) + 'static) {
    let none = Value::Null;
    let v = agents.unwrap_or(&none);
    let all: Vec<&Value> = v["agents"].as_array().into_iter().flatten().collect();
    let all: Vec<&Value> = all.into_iter().filter(|a| a["inside"] == true).collect();
    if all.is_empty() {
        return cx.warn(t("in.noAgents"));
    }
    let now = now.or(v["last"].as_str()).map(str::to_string);
    let one = |a: &&Value| {
        let note = if a["installed"] == false {
            t("ag.notInstalled").into()
        } else if a["registered"] == false {
            tv("in.noServer", &[("agent", &line(text(a, "name")))])
        } else {
            String::new()
        };
        Choice::new(line(text(a, "name")))
            .note(note)
            .now(now.as_deref() == Some(text(a, "id")))
    };
    let choices = all.iter().map(one).collect();
    let ids: Vec<String> = all.iter().map(|a| text(a, "id").to_string()).collect();
    cx.open(Menu::new(t("in.pickAgent"), choices, move |app, i| {
        then(&mut app.cx, ids[i].clone());
    }));
}
pub fn change_agent(cx: &mut Cx, i: &Intent, live: Option<&Live>, agents: Option<&Value>) {
    let i = i.clone();
    let now = live.and_then(Live::who).map(str::to_string);
    pick_agent(cx, agents, now.as_deref(), move |cx, agent| {
        let done = tv("ag.goesOnIn", &[("agent", &via_name(&agent))]);
        cx.act("conversation.choose", i.with(&json!({ "agent": agent })), done);
    });
}

/// Asks before what cannot be missed: nothing is approved by a key pressed by mistake.
pub fn sure(cx: &mut Cx, title: impl Into<String>, yes: impl Into<String>, then: impl FnOnce(&mut Cx) + 'static) {
    let choices = vec![Choice::new(yes), Choice::new(t("not-now"))];
    cx.open(Menu::new(title, choices, move |app, i| {
        if i == 0 {
            then(&mut app.cx);
        }
    }));
}

/// A text of the user that goes with an action.
pub fn with_text(
    cx: &mut Cx,
    title: impl Into<String>,
    about: &str,
    action: &'static str,
    input: Value,
    name: &'static str,
    done: &'static str,
) {
    let title = title.into();
    let field = Field::long("text", &title, "").about(about);
    let send = move |f: &Form, _: bool| {
        let said = f.value("text");
        if said.trim().is_empty() {
            return Err(t("form.required").to_string());
        }
        let mut input = input.clone();
        input[name] = said.trim().into();
        Ok(vec![(action.to_string(), input)])
    };
    let form = Form::new(cx, title, vec![field], send, move |app, _, _| app.cx.say(t(done)));
    cx.open(form.firm());
}

fn profiles(only: impl Fn(&str) -> bool) -> Vec<(String, String)> {
    let all = PROFILES.iter().filter(|p| only(p));
    all.map(|p| (p.to_string(), profile_name(p).to_string())).collect()
}
fn types() -> Vec<(String, String)> {
    TYPES.iter().map(|x| (x.to_string(), x.to_string())).collect()
}

fn triage(cx: &mut Cx, i: &Intent) {
    let Some(p) = i.proposal.clone() else { return };
    let fields = vec![
        Field::choice("profile", t("in.profileLabel"), profiles(|_| true), &p.profile).about(p.reason.clone()),
        Field::choice("type", t("in.typeLabel"), types(), &p.r#type).about(t("in.typeHelp")),
        Field::line("title", t("in.titleLabel"), &p.title),
    ];
    let intent = i.clone();
    let send = move |f: &Form, _: bool| {
        let profile = f.value("profile");
        let label = if f.is_changed("type") {
            f.value("type")
        } else {
            type_for(&profile, &p.profile, &p.r#type)
        };
        let input = json!({ "what": "triage", "verdict": "approved", "profile": profile, "type": label,
            "title": f.value("title").trim() });
        Ok(vec![("intent.decide".into(), intent.with(&input))])
    };
    let form = Form::new(cx, t("in.confirmProfile"), fields, send, |app, f, _| {
        let name = profile_name(&f.value("profile"));
        app.cx.say(tv("in.confirmedToast", &[("profile", &name)]));
    });
    cx.open(form.firm());
}

fn retype(cx: &mut Cx, i: &Intent) {
    let was = i.profile.clone().unwrap_or_default();
    let all = profiles(|p| p != was);
    let choices = all
        .iter()
        .map(|(p, name)| Choice::new(name.clone()).note(any(&format!("in.profileHelp.{p}")).unwrap_or_default()));
    let choices = choices.collect();
    let i = i.clone();
    cx.open(Menu::new(t("in.retype"), choices, move |app, n| {
        let profile = &all[n].0;
        let label = i.r#type.clone().unwrap_or("feat".into());
        // the label goes along with the short ones, whose work says what it is
        let label = if is_short(Some(profile)) {
            type_for(profile, "", &label)
        } else {
            label
        };
        let input = json!({ "what": "triage", "verdict": "approved", "profile": profile, "type": label });
        let done = tv("in.confirmedToast", &[("profile", &all[n].1)]);
        decide(&mut app.cx, &i, input, done);
    }));
}

/// One question, with the recommended answer first and the ways out last.
fn asked(q: &Value, technical: bool) -> Asked {
    let best = text(q, "recommended").to_string();
    let mut answers = vec![best.clone()];
    answers.extend(strings(&q["options"]).into_iter().filter(|o| *o != best));
    let why = q["why"].as_str().map(|w| format!(" · {}", line(w))).unwrap_or_default();
    let mut ways: Vec<Way> = answers
        .into_iter()
        .map(|a| Way {
            note: if a == best {
                format!("{}{why}", t("sp.recommended"))
            } else {
                String::new()
            },
            name: line(&a),
            writes: None,
            value: json!({ "answer": a }),
        })
        .collect();
    let way = |name: &str, writes, value| Way {
        name: name.into(),
        note: String::new(),
        writes,
        value,
    };
    ways.push(way(t("sp.other"), Some("answer"), json!({})));
    if !technical {
        ways.push(way(t("sp.notNow"), None, json!({ "out_of_scope": true })));
    }
    ways.push(way(t("iv.later"), None, json!({ "unspecified": true })));
    Asked {
        id: text(q, "id").into(),
        text: text(q, "text").into(),
        about: String::new(),
        ways,
    }
}

impl Intents {
    pub fn act(&mut self, cx: &mut Cx, act: Act) {
        let Some(p) = self.page() else { return };
        let i = p.intent.clone();
        let own: Vec<String> = self.repos();
        match act {
            Act::Nothing => {}
            Act::Cancel if i.is_active() && !i.is_closed() => {
                sure(cx, i.name(), t("in.cancel"), move |cx| {
                    let none = json!({});
                    cx.undo_with("intent.reopen", i.with(&none));
                    cx.act("intent.cancel", i.with(&none), tv("in.canceledToast", &[("id", &i.id)]));
                });
            }
            Act::Cancel => cx.warn(t("in.closedAlready")),
            Act::Reopen => {
                cx.act(
                    "intent.reopen",
                    i.with(&json!({})),
                    tv("in.reopenedToast", &[("id", &i.id)]),
                );
            }
            Act::Delete if i.is_canceled() || i.is_closed() || i.invalid.is_some() => {
                let name = format!("{} {}", i.id, i.name());
                cx.delete("intent.delete", i.with(&json!({})), &name);
                self.leave();
            }
            Act::Delete => cx.warn(t("in.deleteFirst")),
            Act::Triage => triage(cx, &i),
            Act::Divide => decide(
                cx,
                &i,
                json!({ "what": "triage", "verdict": "split" }),
                t("sp.dividedToast"),
            ),
            Act::KeepOne => decide(cx, &i, json!({ "what": "split", "verdict": "one" }), t("sp.keptToast")),
            Act::Retype => retype(cx, &i),
            Act::Questions => {
                let open = open_questions(p);
                let technical = i.stage.id == "spec";
                let all = open.iter().map(|q| asked(q, technical)).collect();
                let mut quiz = Quiz::new(cx, t("sp.questions").into(), all, "intent.answer", i.with(&json!({})));
                quiz.comments = true;
                quiz.instead = Some(("all_recommended", true.into()));
                cx.open(quiz);
            }
            Act::Change(id) => {
                let all = p
                    .rounds
                    .iter()
                    .flat_map(|r| r["questions"].as_array().into_iter().flatten());
                let Some(q) = all.into_iter().find(|q| q["id"] == id.as_str()) else {
                    return;
                };
                let all = vec![asked(q, i.stage.id == "spec")];
                let mut quiz = Quiz::new(cx, t("iv.change").into(), all, "intent.answer", i.with(&json!({})));
                quiz.done = "iv.changedToast";
                cx.open(quiz);
            }
            Act::Level(l) => {
                let done = if i.participation.is_some() {
                    t("lv.changedToast")
                } else {
                    t("lv.toast")
                };
                decide(cx, &i, json!({ "what": "level", "level": l }), done);
            }
            Act::Levels => {
                let one = |l: &&str| {
                    Choice::new(any(&format!("lv.{l}")).unwrap_or_default()).now(i.participation.as_deref() == Some(*l))
                };
                let choices = LEVELS.iter().map(one).collect();
                let then = on(|s: &mut Self, cx: &mut Cx, n: usize| s.act(cx, Act::Level(LEVELS[n])));
                cx.open(Menu::new(t("in.row.level"), choices, then));
            }
            Act::Document(kind) => {
                self.document.open(kind, &i);
                self.show(View::Document);
            }
            Act::SplitList => {
                let editor = Editor::new(cx, &i, false, Vec::new(), Vec::new());
                cx.open(editor);
            }
            Act::SplitRest => {
                let items = &i.split["items"];
                let n = items.as_array().map_or(0, Vec::len);
                let input = json!({ "what": "split", "version": i.split["version"], "items": items });
                decide(cx, &i, input, tv("sp.createdToast", &[("n", &n)]));
            }
            Act::Release(on) => {
                let done = if on { t("sp.releasedHint") } else { t("sp.waitHint") };
                cx.act("intent.relate", i.with(&json!({ "release": on })), done);
            }
            Act::GoOn => write(cx, &i, json!({})),
            Act::Start => {
                let key = p.key.clone();
                let live = self.talk.live(&key);
                let now = live.and_then(Live::who).map(str::to_string);
                pick_agent(
                    cx,
                    self.agents.as_ref().map(|a| &a.1),
                    now.as_deref(),
                    move |cx, agent| {
                        write(cx, &i, json!({ "agent": agent }));
                    },
                );
            }
            Act::Stop => self.stop(cx, &i),
            Act::Talk => self.show(View::Talk),
            Act::Construction => self.show(View::Build),
            Act::Go(name) => cx.go(Target::Intent(i.project.clone(), name)),
            Act::Approve | Act::Ask | Act::Version | Act::Compare | Act::Review => self.document.act(cx, &i, &act),
            Act::Edit if self.view == View::Document && self.document.kind() != "plan" => {
                self.document.act(cx, &i, &act);
            }
            Act::Edit => {
                let criteria = p.criteria.iter().map(|c| text(c, "id").to_string()).collect();
                let editor = Editor::new(cx, &i, true, repos_of(&i.plan, &own), criteria);
                cx.open(editor);
            }
            Act::Build(what) => {
                let criteria = p.criteria.clone();
                self.build.act(cx, &i, &criteria, what);
            }
        }
    }

    /// Whatever is at work on it: the construction, or an agent.
    pub fn stop(&mut self, cx: &mut Cx, i: &Intent) {
        if self.build.is_running(&i.key()) {
            cx.act("construction.stop", i.with(&json!({})), t("bd.stopping"));
        } else if self.talk.live(&i.key()).is_some_and(Live::is_running) {
            cx.act("conversation.stop", i.with(&json!({})), t("ag.stopping"));
        }
    }

    /// The project's own repos, by name.
    pub fn repos(&self) -> Vec<String> {
        let all = self.settings["repos"].as_array().into_iter().flatten();
        all.filter_map(|r| r["name"].as_str().map(str::to_string)).collect()
    }
}
