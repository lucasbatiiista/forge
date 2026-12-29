//! The page of an intent: what it waits for, with what to do about it, and then everything that is known of it.

use ratatui::text::Span;
use serde_json::Value;

use super::{
    Page,
    decide::{Act, command},
    model::{Doc, Intent, LEVELS, Live, Next, Standing, next, profile_name, text, via_name, when},
    sheet::Sheet,
    talk::{action_text, why_failed},
};
use crate::{
    lang::{any, fill, t, tv},
    text::{line, width},
    tui::{
        Cx,
        rows::{Row, span},
        story, theme,
    },
};

/// The questions the intent waits for now.
pub fn open_questions(p: &Page) -> Vec<&Value> {
    let rounds = p.rounds.iter().filter(|r| r["stage"] == p.intent.stage.id.as_str());
    let all = rounds.flat_map(|r| r["questions"].as_array().into_iter().flatten());
    all.filter(|q| q["state"] == "open").collect()
}

pub fn rows(cx: &Cx, p: &Page, live: Option<&Live>, agents: Option<&Value>, room: usize) -> Sheet {
    let i = &p.intent;
    let mut s = Sheet::new(room);
    s.spans(
        vec![span(format!("{} ", i.id), theme::dim()), span(i.name(), theme::title())],
        "",
    );
    let label = i
        .r#type
        .as_deref()
        .map(|x| format!(" · {}", line(x)))
        .unwrap_or_default();
    let state = match i.standing() {
        Standing::Waiting if i.is_active() => theme::warn(),
        Standing::Running if i.is_active() => theme::accent(),
        _ => theme::dim(),
    };
    s.spans(
        vec![
            span(format!("{}{label} · ", i.profile_name()), theme::dim()),
            span(i.state_name(), state),
        ],
        "",
    );
    if let Some(why) = &i.invalid {
        s.blank();
        s.say(&tv("in.invalidWhy", &[("reason", why)]), theme::bad());
        return s;
    }
    s.blank();
    first(cx, p, live, agents, &mut s);
    stages(i, &mut s);
    documents(i, cx, &mut s);
    related(p, &mut s);
    origin(cx, p, &mut s);
    details(p, &mut s);
    answers(p, &mut s);
    facts(p, &mut s);
    history(cx, p, &mut s);
    s
}

fn stages(i: &Intent, s: &mut Sheet) {
    s.head(t("in.stages"));
    let mut out: Vec<Span<'static>> = Vec::new();
    let mut used = 0;
    for x in &i.stages {
        let (mark, style) = match x.state.as_str() {
            "done" => ("✓ ", theme::good()),
            "skipped" => ("– ", theme::dim()),
            "waiting" | "changes" => ("● ", theme::warn()),
            "blocked" => ("! ", theme::bad()),
            "running" => ("◐ ", theme::accent()),
            _ if x.id == i.stage.id => ("○ ", theme::bold()),
            _ => ("", theme::dim()),
        };
        // a stage does not break in two lines
        let name = format!("{mark}{}", i.stage_name(&x.id));
        let w = width(&name) + 3;
        if used + w > s.room && !out.is_empty() {
            s.rows.push(Row::text(std::mem::take(&mut out)));
            used = 0;
        }
        used += w;
        out.push(span(name, style));
        let is_last = i.stages.last().is_some_and(|l| l.id == x.id);
        out.push(span(if is_last { "" } else { " → " }, theme::dim()));
    }
    s.rows.push(Row::text(out));
}

/// What comes first: who has to do something, and what.
fn first(cx: &Cx, p: &Page, live: Option<&Live>, agents: Option<&Value>, s: &mut Sheet) {
    let i = &p.intent;
    let who = live.and_then(|l| l.agent.as_deref()).unwrap_or(&i.last.via);
    let who = via_name(who);
    let title = |s: &mut Sheet, text: &str| s.say(text, theme::bold());
    match next(i, live, &cx.now) {
        Next::Nothing if i.is_canceled() => {
            title(s, t("in.canceled"));
            s.act("next:reopen", t("in.reopen"), "", Act::Reopen);
            s.act("next:delete", t("in.delete"), "", Act::Delete);
        }
        Next::Nothing => {}
        Next::NotYet => {
            title(s, t("in.upToHere"));
            s.note(&tv("in.stageLater", &[("stage", &i.stage_name(&i.stage.id))]));
        }
        Next::Build => {
            let c = i.construction.clone().unwrap_or_default();
            let name = if i.construction.is_none() {
                any(&format!("bd.start.{}", i.profile.as_deref().unwrap_or_default())).unwrap_or(t("bd.start"))
            } else if i.is_closed() {
                t("bd.over")
            } else {
                i.asks().unwrap_or(t("in.stage.construction"))
            };
            if i.needs_you {
                title(s, t("in.state.waiting"));
            }
            if let Some(why) = i.stage.reason.as_deref().filter(|w| !w.is_empty()) {
                s.say(why, theme::warn());
            }
            let said = if c.total > 1 {
                tv("bd.progress", &[("n", &c.done), ("total", &c.total)])
            } else {
                String::new()
            };
            s.act("next:build", name, &said, Act::Construction);
        }
        Next::Others => {
            title(s, t("pl.waits"));
            for d in i.unmet() {
                let left = vec![span(format!("{} {}", d.id, line(&d.title)), theme::plain())];
                s.item(&format!("next:{}", d.r#ref), left, Act::Go(d.r#ref.clone()));
            }
            if i.unmet().iter().any(|d| d.status != "active" && !d.done) {
                s.say(t("sp.lost"), theme::warn());
            }
            s.act("next:release", t("sp.release"), "", Act::Release(true));
        }
        Next::Level => {
            title(s, t("lv.question"));
            s.note(t("lv.hint"));
            for l in LEVELS {
                let of = |more: &str| any(&format!("lv.{l}{more}")).unwrap_or_default();
                s.act(&format!("next:{l}"), of(""), of("Hint"), Act::Level(l));
            }
        }
        Next::Working => {
            let review = live.map(|l| &l.review).filter(|r| !r.is_null());
            let said = match review {
                Some(r) => {
                    let key = if r["phase"] == "running" {
                        "rv.running"
                    } else {
                        "rv.answering"
                    };
                    fill(any(key).unwrap_or_default(), &[("agent", &via_name(text(r, "agent")))])
                }
                None => tv("in.working", &[("agent", &who)]),
            };
            title(s, &said);
            let doing = live.and_then(|l| l.activity.as_ref()).map(action_text);
            s.note(&doing.unwrap_or(t("ag.startingUp").into()));
            s.act("next:talk", t("in.watch"), "", Act::Talk);
            s.act("next:stop", t("ag.stop"), "", Act::Stop);
        }
        Next::Questions => {
            let own = match i.stage.id.as_str() {
                "spec" => i.words("spec"),
                "interview" => "iv",
                _ => "sp",
            };
            let of = |key: &str| any(&format!("{own}.{key}")).unwrap_or_default();
            let open = open_questions(p);
            title(s, &format!("{} ({})", of("questions"), open.len()));
            let via = p.rounds.last().map(|r| text(r, "via")).unwrap_or_default();
            s.note(&fill(of("questionsHint"), &[("agent", &via_name(via))]));
            for q in &open {
                s.note(&format!("· {}", line(text(q, "text"))));
            }
            s.act("next:answer", t("in.answer"), "", Act::Questions);
        }
        Next::Document => {
            let kind = if i.waits_for() == "prd" { "prd" } else { "spec" };
            let doc = i.doc(kind).cloned().unwrap_or_default();
            title(s, i.stage_name(kind));
            if doc.in_review() {
                s.note(t("in.state.reviewing"));
            } else {
                s.note(i.say(kind, "hint"));
            }
            s.act("next:read", t("in.read"), "", Act::Document(kind));
        }
        Next::Plan => {
            title(s, t("in.stage.plan"));
            s.note(t("pl.hint"));
            s.act("next:read", t("in.read"), "", Act::Document("plan"));
        }
        Next::Lost => {
            title(s, t("rq.missing"));
            let kind = if i.requirements.as_ref().is_some_and(|d| !d.missing.is_null()) {
                "prd"
            } else {
                "spec"
            };
            if let Some(d) = i.doc(kind) {
                s.note(&missing(d));
            }
        }
        Next::Split if !i.split["confirmed"].is_null() => {
            title(s, t("sp.cut"));
            s.note(t("sp.cutHint"));
            s.act("next:finish", t("sp.finish"), "", Act::SplitRest);
        }
        Next::Split => {
            title(s, t("sp.list"));
            s.note(&tv("sp.listHint", &[("agent", &via_name(text(&i.split, "via")))]));
            s.say(text(&i.split, "overview"), theme::plain());
            for x in i.split["items"].as_array().into_iter().flatten() {
                s.note(&format!("· {}", line(text(x, "title"))));
            }
            s.act("next:split", t("in.adjust"), "", Act::SplitList);
            s.act("next:one", t("sp.keepOne"), "", Act::KeepOne);
        }
        Next::Triage => triage(i, live, agents, s),
        Next::InTerminal => {
            let id = live.and_then(Live::who).unwrap_or_default();
            title(s, &tv("ag.isInTerminal", &[("agent", &via_name(id))]));
            s.note(&tv("ag.emptyTerminal", &[("agent", &via_name(id))]));
        }
        Next::Paused => {
            let l = live.cloned().unwrap_or_default();
            let said = any(&format!("ag.paused.{}", l.state)).unwrap_or(t("ag.paused.idle"));
            title(s, &fill(said, &[("agent", &who)]));
            if l.in_terminal() || l.who() != l.agent.as_deref() {
                s.note(t("ag.pausedOther"));
            } else {
                s.note(t("ag.pausedHint"));
            }
            let failure = l.failure.as_deref().filter(|_| l.state == "failed");
            if let Some(why) = failure {
                s.say(&why_failed(why, l.agent.as_deref()), theme::bad());
            }
            agent(i, live, agents, true, s);
        }
        Next::Elsewhere => {
            title(s, &tv("in.working", &[("agent", &via_name(&i.last.via))]));
            s.note(&tv("in.workingHint", &[("when", &when(&i.last.at, &cx.now))]));
        }
        Next::Stalled => {
            title(s, t("in.stalled"));
            s.note(&tv("in.stalledHint", &[("when", &when(&i.last.at, &cx.now))]));
            agent(i, live, agents, false, s);
        }
        Next::Ready => {
            if i.stage.state == "changes" {
                title(s, t("rq.toChange"));
                let said = i.decisions.iter().rev().find(|d| d["verdict"] == "changes");
                s.say(said.map(|d| text(d, "comment")).unwrap_or_default(), theme::plain());
                s.note(t("rq.toChangeHint"));
            } else {
                title(s, t("in.ready"));
                s.note(i.about());
            }
            agent(i, live, agents, false, s);
            if i.stage.id == "split" {
                s.act("next:one", t("sp.keepOne"), "", Act::KeepOne);
            }
        }
    }
    if i.stage.state == "blocked"
        && !i.is_built()
        && let Some(why) = &i.stage.reason
    {
        s.say(why, theme::bad());
    }
}

/// Starting an agent, or having it go on. One that only works in its own program has the command that opens it.
fn agent(i: &Intent, live: Option<&Live>, agents: Option<&Value>, goes_on: bool, s: &mut Sheet) {
    let all: Vec<&Value> = agents
        .into_iter()
        .flat_map(|v| v["agents"].as_array().into_iter().flatten())
        .collect();
    if agents.is_some() && all.is_empty() {
        s.note(t("in.noAgents"));
        return;
    }
    let terminal = live.is_some_and(Live::in_terminal);
    if goes_on && !terminal {
        s.act("next:go", t("ag.goOn"), "", Act::GoOn);
    }
    if all.iter().any(|a| a["inside"] == true) {
        let name = if goes_on { t("ag.change") } else { t("in.openAgent") };
        s.act("next:start", name, "", Act::Start);
    }
    let last = agents.and_then(|v| v["last"].as_str());
    let who = live.and_then(Live::who).or(last);
    s.note(t("in.byCommand"));
    s.rows
        .push(Row::text(vec![span(format!("  {}", command(i, who)), theme::accent())]));
}

fn triage(i: &Intent, live: Option<&Live>, agents: Option<&Value>, s: &mut Sheet) {
    let Some(p) = &i.proposal else { return };
    s.say(t("in.confirmProfile"), theme::bold());
    s.note(&tv("in.suggested", &[("agent", &via_name(&p.via))]));
    let label = line(&p.r#type);
    s.spans(
        vec![
            span(profile_name(&p.profile), theme::accent()),
            span(format!(" · {label} · "), theme::dim()),
            span(line(&p.title), theme::plain()),
        ],
        "",
    );
    s.say(&p.reason, theme::plain());
    if let Some(path) = any(&format!("in.profilePath.{}", p.profile)) {
        s.note(&format!("{} {path}", t("in.profilePath")));
    }
    if p.large {
        s.say(t("sp.large"), theme::warn());
        s.act("next:divide", t("sp.divide"), t("sp.divideHint"), Act::Divide);
    }
    s.act("next:triage", t("in.confirm"), "", Act::Triage);
    if !p.large {
        s.act("next:divide", t("sp.divide"), t("sp.divideHint"), Act::Divide);
    }
    if i.stage.state == "pending" {
        s.note(t("sp.orReview"));
        agent(i, live, agents, false, s);
    }
}

/// Why a document's text is not here.
pub fn missing(d: &Doc) -> String {
    let repo = line(d.location["name"].as_str().unwrap_or(text(&d.location, "repo")));
    if d.missing["why"] == "repo" {
        return tv("rq.missingRepo", &[("repo", &repo)]);
    }
    let machine = line(text(&d.missing, "machine"));
    let said = tv("rq.missingHow", &[("machine", &machine), ("repo", &repo)]);
    format!("{said}\n{}", line(text(&d.location, "branch")))
}

fn documents(i: &Intent, cx: &Cx, s: &mut Sheet) {
    let mut all: Vec<(&'static str, String)> = Vec::new();
    for kind in ["prd", "spec"] {
        let doc = if kind == "prd" {
            i.requirements.as_ref()
        } else {
            i.own_spec()
        };
        if let Some(d) = doc {
            let at = d.versions.last().map(|v| when(&v.at, &cx.now)).unwrap_or_default();
            let ok = if d.approved.is_null() { "" } else { " ✓" };
            all.push((kind, format!("{} · {at}{ok}", tv("rq.version", &[("n", &d.version)]))));
        }
    }
    if !i.plan.is_null() && !i.is_short() {
        let ok = if i.plan_approved.is_null() { "" } else { " ✓" };
        let at = when(text(&i.plan, "at"), &cx.now);
        all.push((
            "plan",
            format!("{} · {at}{ok}", tv("rq.version", &[("n", &i.plan["version"])])),
        ));
    }
    if all.is_empty() {
        return;
    }
    s.head(t("in.row.docs"));
    for (kind, said) in all {
        s.item(
            &format!("doc:{kind}"),
            vec![span(i.stage_name(kind), theme::plain())],
            Act::Document(kind),
        );
        s.right(vec![span(said, theme::dim())]);
    }
}

fn related(p: &Page, s: &mut Sheet) {
    let i = &p.intent;
    if let Some(up) = &i.parent {
        s.head(tv("sp.partOfN", &[("id", &up.id)]));
        s.item(
            "up",
            vec![span(line(&up.title), theme::plain())],
            Act::Go(up.r#ref.clone()),
        );
    }
    if !p.children.is_empty() {
        s.head(tv("sp.dividedIn", &[("n", &p.children.len())]));
        for c in &p.children {
            let left = vec![span(format!("{} ", c.id), theme::dim()), span(c.name(), theme::plain())];
            s.item(&format!("child:{}", c.r#ref), left, Act::Go(c.r#ref.clone()));
            let after = if c.standing() == Standing::Later && !c.unmet().is_empty() {
                let list: Vec<String> = c.unmet().iter().map(|d| d.id.clone()).collect();
                tv("sp.after", &[("list", &list.join(", "))])
            } else {
                c.state_name()
            };
            s.note(&format!("  {after}"));
        }
    }
    if !i.depends_on.is_empty() {
        s.head(t("sp.dependsOn"));
        for d in &i.depends_on {
            let left = vec![
                span(if d.done { "✓ " } else { "○ " }, theme::dim()),
                span(format!("{} {}", d.id, line(&d.title)), theme::plain()),
            ];
            s.item(&format!("dep:{}", d.r#ref), left, Act::Go(d.r#ref.clone()));
            if let Some(gone) = any(&format!("sp.dep.{}", d.status)) {
                s.right(vec![span(gone, theme::warn())]);
            }
        }
        if i.released && i.is_active() && i.spec.is_none() {
            s.note(t("sp.releasedHint"));
            s.act("hold", t("sp.hold"), "", Act::Release(false));
        }
    }
}

fn origin(cx: &Cx, p: &Page, s: &mut Sheet) {
    let o = &p.intent.origin;
    s.head(t("in.startedFrom"));
    match text(o, "kind") {
        "task" => {
            s.note(t("in.fromTask"));
            s.say(&line(text(o, "title")), theme::plain());
            if cx.data.task(&p.intent.project, text(o, "task")).is_none() && cx.data.ready {
                s.note(t("in.taskGone"));
            }
        }
        "github" | "gitlab" => {
            let name = any(&format!("in.origin.{}", text(o, "kind"))).unwrap_or_default();
            s.note(&format!(
                "{name} #{} · {}",
                o["number"],
                tv("in.importedAt", &[("when", &when(text(o, "imported"), &cx.now))])
            ));
            s.say(&line(text(o, "title")), theme::plain());
            s.say(&line(text(o, "url")), theme::accent());
            if let Some(body) = &p.issue {
                s.blank();
                s.markdown(body);
            }
        }
        _ if text(o, "text").trim().is_empty() => s.note(t("in.ideaEmpty")),
        _ => s.markdown(text(o, "text")),
    }
}

fn details(p: &Page, s: &mut Sheet) {
    let i = &p.intent;
    if i.participation.is_none() && !i.can_retype() {
        return;
    }
    s.head(t("in.details"));
    if let Some(l) = &i.participation {
        let left = vec![
            span(format!("{}: ", t("in.row.level")), theme::dim()),
            span(any(&format!("lv.{l}Short")).unwrap_or_default(), theme::plain()),
        ];
        let open = i.is_active() && matches!(i.stage.id.as_str(), "spec" | "plan");
        if open {
            s.item("level", left, Act::Levels);
        } else {
            s.spans(left, "");
        }
    }
    if i.can_retype() {
        let left = vec![
            span(format!("{}: ", t("in.profileLabel")), theme::dim()),
            span(i.profile_name(), theme::plain()),
        ];
        s.item("retype", left, Act::Retype);
        s.right(vec![span(t("in.retype"), theme::dim())]);
    }
}

/// What was asked and answered. An answer can change while its stage is open.
fn answers(p: &Page, s: &mut Sheet) {
    let i = &p.intent;
    let settled = |q: &&Value| q["state"] != "open";
    let any_settled = |r: &Value| r["questions"].as_array().into_iter().flatten().any(|q| settled(&q));
    let any_said = |r: &Value| r["comments"].as_array().is_some_and(|c| !c.is_empty());
    if !p.rounds.iter().any(|r| any_settled(r) || any_said(r)) {
        return;
    }
    s.head(t("sp.answers"));
    for r in &p.rounds {
        // a list already proposed came from these answers: it is the list that changes now
        let open =
            i.is_active() && r["stage"] == i.stage.id.as_str() && i.stage.state != "done" && i.waits_for() != "split";
        for q in r["questions"].as_array().into_iter().flatten().filter(settled) {
            let id = text(q, "id");
            let left = vec![
                span(format!("{id} "), theme::dim()),
                span(line(text(q, "text")), theme::plain()),
            ];
            if open {
                s.item(&format!("q:{id}"), left, Act::Change(id.into()));
            } else {
                s.spans(left, "  ");
            }
            match text(q, "state") {
                "out-of-scope" => s.note(&format!("  {}", t("iv.isOut"))),
                "unspecified" => s.note(&format!("  {}", t("iv.isLater"))),
                _ => s.say(&format!("  {}", line(text(q, "answer"))), theme::accent()),
            }
        }
        for c in r["comments"].as_array().into_iter().flatten() {
            s.note(t("iv.yourComment"));
            s.say(text(c, "text"), theme::accent());
        }
    }
}

fn facts(p: &Page, s: &mut Sheet) {
    if p.facts.is_empty() {
        return;
    }
    s.head(t("iv.facts"));
    for f in &p.facts {
        let from = match text(f, "source") {
            "origin" => t("iv.fromOrigin").to_string(),
            from => line(from),
        };
        s.spans(
            vec![
                span("· ", theme::dim()),
                span(line(text(f, "text")), theme::plain()),
                span(format!("  {from}"), theme::dim()),
            ],
            "  ",
        );
    }
}

fn history(cx: &Cx, p: &Page, s: &mut Sheet) {
    s.head(t("in.history"));
    if p.history.is_empty() {
        s.note(t("in.noHistory"));
    }
    for e in &p.history {
        let mut said = story::tell_own(&cx.data, &p.intent.project, e, cx.today());
        let via = text(&e["ref"], "via");
        let via = if via.is_empty() {
            String::new()
        } else {
            format!(" · {}", via_name(via))
        };
        said.push(span(format!("{via} · {}", when(text(e, "at"), &cx.now)), theme::dim()));
        s.spans(said, "  ");
    }
}
