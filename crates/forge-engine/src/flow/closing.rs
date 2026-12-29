//! The closing: every work unit is in the intent's branch, and the whole is looked at before it goes to the main one:
//! - review: others read everything together, for what no unit could show alone; skipped when there was only one;
//! - checks: the repos' commands, on the whole;
//! - evaluate: the user tries it, criterion by criterion;
//! - merge: into the main branch of each repo: here, or by a merge request on GitHub or GitLab.
//!
//! What fails becomes a work unit of its own (a fix), and the closing starts over. The last two always wait for the user.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use serde_json::{Map, Value, json};

use super::{
    build_git::{self as git, clear},
    build_repos::{Place, folder_in},
    build_run::*,
    build_unit::{CUT, Change, checked, diff_in, look_all, short, spec_of},
    hosts::{self, NewRequest, RequestState},
    intents::{change, change_building, get_intent, signed},
    prd::read_criteria,
    review_settings,
    types::*,
    units::{add_flow, is_built, read_closing, read_unit, write_closing},
};
use crate::{
    error::*,
    projects::{activity, settings::tilde},
    prompts::{fill, piece, whole, whole_review},
    text::{collate, cut, one_line, trim},
};

const DIFF_MAX: usize = 300_000;
const LENSES: [Lens; 2] = [Lens::Spec, Lens::Code];
const FIX_TEXT_MAX: usize = 12_000;

impl Job for ClosingRecord {
    fn key(&self) -> &str {
        CLOSING
    }
    fn attempt(&self) -> u32 {
        self.round + 1
    }
    fn runs(&mut self) -> &mut Vec<UnitRun> {
        &mut self.runs
    }
    fn save(&self, r: &Run) -> Result<()> {
        write_closing(&r.home, &r.project, &r.name, self)
    }
}
impl ClosingRecord {
    /// The commits that are looked at, tried and merged.
    pub fn head(&self) -> String {
        let mut all: Vec<_> = self.heads.iter().collect();
        all.sort_by(|a, b| collate(a.0, b.0));
        let all: Vec<&str> = all.iter().map(|(_, h)| h.as_str().unwrap_or_default()).collect();
        all.join("+")
    }
    fn head_in(&self, repo: &str) -> &str {
        self.heads.get(repo).and_then(Value::as_str).unwrap_or_default()
    }
    fn serious(&self) -> Vec<&UnitFinding> {
        self.findings.iter().filter(|f| f.serious).collect()
    }
    /// The whole starts over, and only what was found has to be looked at again.
    fn start_over(&mut self) {
        self.step = CloseStep::Review;
        self.passed = false;
        self.merges.clear();
        self.evaluation = None;
        self.accepted = None;
        self.block = None;
    }
    fn keep(&mut self, m: ClosingMerge) {
        match self.merges.iter_mut().find(|x| x.repo == m.repo) {
            Some(had) => *had = m,
            None => self.merges.push(m),
        }
    }
}
/// The one of this plan.
pub fn closing_of(home: &Path, i: &IntentView) -> Option<ClosingRecord> {
    let plan = i.plan.as_ref()?.version;
    read_closing(home, &i.project, &i.name).filter(|c| c.plan == plan)
}
fn root_of(home: &Path, i: &IntentView) -> PathBuf {
    let all = home.join("local").join("worktrees");
    all.join(&i.project).join(&i.name).join(CLOSING)
}
fn benches(root: &Path, places: &[Place]) -> Vec<Bench> {
    let bench = |p: &Place| Bench {
        repo: p.key.clone(),
        name: p.name.clone(),
        dir: p.dir.clone(),
        cwd: folder_in(root, &p.name, places.len() > 1),
        left: Vec::new(),
    };
    places.iter().map(bench).collect()
}
fn fix_text(name: &str, what: &str) -> String {
    tell(piece("build/fix", name), what)
}

/// A work unit made of what is wrong. It stays beside the plan the user approved, which does not change.
fn add_fix(home: &Path, i: &IntentView, places: &[Place], by: &Actor, title: &str, about: &str) -> Result<PlanUnit> {
    let units = i.units();
    let is_free = |key: &String| units.iter().all(|u| u.key != *key);
    let key = (1..).map(|n| format!("fix-{n}")).find(is_free).unwrap_or_default();
    let unit = PlanUnit {
        key,
        title: cut(&one_line(title), 90).into(),
        description: cut(about, FIX_TEXT_MAX).into(),
        repos: places.iter().map(|p| p.name.clone()).collect(),
        ..PlanUnit::default()
    };
    change_building(home, &i.project, &i.name, by, |it, _, _| {
        if let Some(c) = &mut it.construction {
            c.fixes.push(unit.clone());
        }
        it.set(StageId::Construction, State::Pending, now());
        it.set(StageId::Closing, State::Pending, now());
        Ok(true)
    })?;
    Ok(unit)
}

/// How far the closing went by itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Next {
    /// There is one more unit to build.
    Fix,
    /// It waits for the user.
    User,
}

pub fn close(r: &Arc<Run>) -> Went<Next> {
    let i = get_intent(&r.home, &r.project, &r.name)?;
    let mut c = closing_of(&r.home, &i).unwrap_or_else(|| ClosingRecord {
        plan: i.plan.as_ref().map_or(0, |p| p.version),
        ..ClosingRecord::default()
    });
    c.started.get_or_insert_with(now);
    c.block = None;
    r.stage(StageId::Closing, StageRecord::new(State::Running, now()))?;
    r.log(CLOSING, at_state(State::Running, ""))?;
    let root = root_of(&r.home, &i);
    let mut w = Whole {
        r,
        i: &i,
        benches: benches(&root, &r.places),
        root,
        c: &mut c,
    };
    let went = w.go();
    if let Err(Halt::Blocked(why, detail)) = &went {
        c.block = Some(Block {
            why: *why,
            detail: detail.clone(),
        });
    }
    if went.is_err() {
        c.save(r)?;
    }
    went
}

struct Whole<'a> {
    r: &'a Arc<Run>,
    i: &'a IntentView,
    c: &'a mut ClosingRecord,
    root: PathBuf,
    benches: Vec<Bench>,
}
impl Whole<'_> {
    fn at(&mut self, step: CloseStep) -> Result<()> {
        self.c.step = step;
        let at = FlowEvent {
            step: Some(step.into()),
            ..event(FlowKind::Step, "")
        };
        self.r.log(CLOSING, at)?;
        self.c.save(self.r)
    }

    fn wrong(&mut self, kind: &str, what: String, first: &str) -> Went<Next> {
        let (r, c) = (self.r, &mut *self.c);
        r.log(CLOSING, event(FlowKind::Back, first))?;
        if c.round >= FIX_ROUNDS {
            c.save(r)?;
            return Err(Halt::Blocked(BlockWhy::Failed, what));
        }
        let i = get_intent(&r.home, &r.project, &r.name)?;
        let unit = add_fix(&r.home, &i, &r.places, &r.by, first, &fix_text(kind, &what))?;
        c.round += 1;
        c.start_over();
        r.log(CLOSING, at_state(State::Pending, unit.title))?;
        c.save(r)?;
        Ok(Next::Fix)
    }

    /// With what the main branch has of new, so that what is checked and tried is what will be there.
    fn take(&mut self) -> Went<()> {
        let (r, c) = (self.r, &mut *self.c);
        let (mut heads, mut forks) = (Map::new(), Map::new());
        for p in &r.places {
            let head = git::intent_branch(&p.dir, &r.branch)?;
            forks.insert(p.key.clone(), json!(git::fork_of(&p.dir, &head)?));
            heads.insert(p.key.clone(), json!(head));
        }
        let was = c.head();
        let had = std::mem::replace(&mut c.heads, heads);
        if c.head() == was {
            c.heads = had;
        } else {
            c.passed = false;
            c.merges.retain(|m| m.state == MergeState::Done);
            c.evaluation = None;
            // the review said what it had to say of the work; what came from the main branch goes through the checks
            c.step = match c.step {
                CloseStep::Evaluate | CloseStep::Merge => CloseStep::Checks,
                _ => CloseStep::Review,
            };
        }
        c.forks = Some(forks);
        for b in &self.benches {
            git::open_at(&b.dir, &b.cwd, c.head_in(&b.repo))?;
        }
        r.go()
    }

    fn go(&mut self) -> Went<Next> {
        self.take()?;
        if self.c.step == CloseStep::Review {
            if review_settings::of_project(&self.r.home, &self.r.project).code {
                self.at(CloseStep::Review)?;
                self.review()?;
                let serious = self.c.serious();
                if !serious.is_empty() && self.c.accepted != Some(true) {
                    let (what, first) = (findings_text(&serious), serious[0].problem.clone());
                    return self.wrong("review", what, &first);
                }
            }
            self.c.step = CloseStep::Checks;
        }
        if self.c.step == CloseStep::Checks {
            self.at(CloseStep::Checks)?;
            let known = |p: &Place| self.r.has_passed(self.c.head_in(&p.key));
            if !self.c.passed && !self.r.places.iter().all(known) {
                self.checks()?;
                let failed = self.c.checks.iter().filter(|x| !x.ok);
                let failed: Vec<&str> = failed.map(|x| x.name.as_str()).collect();
                if !failed.is_empty() && self.c.accepted != Some(true) {
                    let (what, first) = (failures_of(self.r, &self.c.checks), failed.join(", "));
                    return self.wrong("checks", what, &first);
                }
            }
            self.c.passed = true;
            self.c.step = CloseStep::Evaluate;
        }
        if self.c.step == CloseStep::Evaluate && self.c.evaluation.is_some() {
            self.c.step = CloseStep::Merge;
        }
        self.at(self.c.step)?;
        let (what, kind) = if self.c.step == CloseStep::Merge {
            (WaitingFor::Merge, "closing.merging")
        } else {
            (WaitingFor::Evaluation, "closing.waiting")
        };
        self.r.stage(StageId::Closing, StageRecord::waiting(what, now()))?;
        self.r.log(CLOSING, at_state(State::Waiting, ""))?;
        self.r.record(kind, None, None)?;
        Ok(Next::User)
    }

    /// Everyone the first time; after a correction, only who had found something serious.
    fn lenses(&self) -> Vec<Lens> {
        let mut had = LENSES.to_vec();
        had.retain(|l| self.c.findings.iter().any(|f| f.lens == *l && f.serious));
        if !had.is_empty() {
            return had;
        }
        let (r, units) = (self.r, self.i.units());
        // a plan of one unit was already read as a whole: only what the user needs to try it is missing
        let is_read =
            |u: &PlanUnit| read_unit(&r.home, &r.project, &r.name, &u.key).is_some_and(|u| u.findings.is_empty());
        let alone = units.len() == 1 && is_read(units[0]);
        LENSES[..if alone || self.c.round > 0 { 1 } else { 2 }].to_vec()
    }
    fn review(&mut self) -> Went<()> {
        let r = self.r;
        let lenses = self.lenses();
        let forks = self.c.forks.clone().unwrap_or_default();
        let changes = self.benches.iter().map(|b| Change {
            dir: &b.dir,
            name: &b.name,
            from: forks[&b.repo].as_str().unwrap_or_default().into(),
            to: self.c.head_in(&b.repo).into(),
        });
        let (diff, is_cut) = diff_in(&changes.collect::<Vec<_>>(), DIFF_MAX)?;
        let criteria = read_criteria(&r.home, &r.project, &r.name);
        let lines: Vec<String> = criteria
            .iter()
            .map(|x| format!("- **{}** · {}", x.id, x.text))
            .collect();
        let mut more = format!("## The criteria\n\n{}", lines.join("\n"));
        if self.benches.len() > 1 {
            let names: Vec<String> = self.benches.iter().map(|b| format!("- {}/", b.name)).collect();
            more += &format!("\n\n## The repos, each in a folder\n\n{}", names.join("\n"));
        }
        let user = fill(
            whole("build/whole-material"),
            &[
                ("title", &self.i.title),
                ("more", &more),
                ("cut", &if is_cut { CUT } else { "" }),
                ("diff", &diff),
                ("spec", &spec_of(r)?),
            ],
        );
        let answers = look_all(r, self.c, &lenses, &self.root, whole_review, &user)?;
        let seen = answers
            .iter()
            .find(|a| a.lens == Lens::Spec)
            .map(|a| &a.answer["criteria"]);
        if let Some(seen) = seen.filter(|v| is_given(v)) {
            self.c.seen = seen_in(seen, &criteria);
        }
        self.c.findings.retain(|f| !lenses.contains(&f.lens));
        self.c.findings.extend(answers.into_iter().flat_map(|a| a.findings));
        Ok(self.c.save(r)?)
    }

    fn checks(&mut self) -> Went<()> {
        let (r, several) = (self.r, self.benches.len() > 1);
        self.c.checks.clear();
        for b in &mut self.benches {
            let commands = r.commands_of(&b.repo);
            b.left = git::untracked(&b.cwd)?;
            if !commands.prepare.is_empty() {
                let done = command(r, self.c, b, ("prepare", &commands.prepare), several)?;
                if !done.ok {
                    return Err(Halt::Blocked(BlockWhy::Prepare, done.output.unwrap_or_default()));
                }
            }
            for named in lines_of(&commands) {
                let x = command(r, self.c, b, named, several)?;
                r.log(CLOSING, checked(&x))?;
                self.c.checks.push(x);
            }
        }
        Ok(())
    }
}
fn seen_in(v: &Value, known: &[Criterion]) -> Vec<CriterionSeen> {
    let all = v.as_array().into_iter().flatten();
    all.filter_map(|x| {
        let id = x["id"].as_str().filter(|id| known.iter().any(|k| k.id == **id))?;
        Some(CriterionSeen {
            id: id.into(),
            met: x["met"] != false,
            evidence: short(&x["evidence"]),
            how: short(&x["how"]),
        })
    })
    .collect()
}

// ---------- what the user does ----------

fn say(home: &Path, i: &IntentView, e: FlowEvent) -> Result<()> {
    let unit = CLOSING.into();
    add_flow(home, &i.project, &i.name, &FlowEvent { unit, ..e })
}
fn record(home: &Path, i: &IntentView, by: &Actor, kind: &str, to: Option<String>) {
    let mut e = json!({ "kind": kind, "ref": { "intent": i.name, "title": i.title, "via": by.via } });
    if let Some(to) = to {
        e["to"] = json!(to);
    }
    activity::log(home, &i.project, e);
}

/// The user tried it: `criteria`, each with its `id`, `ok` and `note`, and `head`, what they had in front of them. All of
/// them right: it can go to the main branch, and there is nothing to build.
pub fn evaluate(home: &Path, i: &IntentView, places: &[Place], input: &Value, by: &Actor) -> Result<Next> {
    let waits = i.stage.id == StageId::Closing && i.stage.waiting_for == Some(WaitingFor::Evaluation);
    let Some(mut c) = closing_of(home, i).filter(|_| waits) else {
        return invalid("this intent is not waiting for the evaluation of what was built");
    };
    let head = c.head();
    if input["head"] != head.as_str() {
        return Err(Error::new(
            Code::Stale,
            format!("what was built is at {head}; look at it again before saying whether it is right"),
        ));
    }
    let known = read_criteria(home, &i.project, &i.name);
    let Some(said) = input["criteria"].as_array() else {
        return invalid("say, for each criterion, whether it is right");
    };
    let said = said.iter().map(verdict_in).collect::<Result<Vec<_>>>()?;
    // said twice, the last one counts
    let find = |k: &Criterion| said.iter().rfind(|x| x.id == k.id).cloned();
    let missing = known.iter().filter(|k| find(k).is_none());
    let missing: Vec<&str> = missing.map(|k| k.id.as_str()).collect();
    if !missing.is_empty() {
        return invalid(format!("these criteria have no answer: {}", missing.join(", ")));
    }
    let criteria: Vec<CriterionVerdict> = known.iter().filter_map(find).collect();
    let wrong: Vec<&CriterionVerdict> = criteria.iter().filter(|x| !x.ok).collect();
    let right = wrong.is_empty();
    let verdict = if right { Verdict::Approved } else { Verdict::Changes };
    let signature = signed(home, by);
    change(home, &i.project, &i.name, by, |it, _, _| {
        let decision = it.decide(&signature, What::Evaluation, verdict);
        if right {
            it.wait(StageId::Closing, WaitingFor::Merge, now());
        } else {
            let notes: Vec<String> = wrong.iter().map(|x| format!("{}: {}", x.id, x.note)).collect();
            decision.comment = Some(notes.join("\n"));
        }
        Ok(true)
    })?;
    let decided = FlowEvent {
        ok: Some(right),
        ..event(FlowKind::Decision, if right { "approved" } else { "changes" })
    };
    say(home, i, decided)?;
    let kind = if right { "closing.approved" } else { "closing.changes" };
    record(home, i, by, kind, None);
    if right {
        c.evaluation = Some(Evaluation {
            stamp: signature.stamp,
            who: signature.who,
            head,
            criteria,
        });
        c.step = CloseStep::Merge;
        write_closing(home, &i.project, &i.name, &c)?;
        let step = FlowEvent {
            step: Some(FlowStep::Merge),
            ..event(FlowKind::Step, "")
        };
        say(home, i, step)?;
        return Ok(Next::User);
    }
    let line = |x: &&CriterionVerdict| {
        let text = known.iter().find(|k| k.id == x.id).map_or("", |k| &k.text);
        format!("- **{}** · {text}\n  What the user saw: {}", x.id, x.note)
    };
    let text: Vec<String> = wrong.iter().map(line).collect();
    let about = fix_text("evaluation", &text.join("\n"));
    add_fix(home, i, places, by, &wrong[0].note, &about)?;
    c.start_over();
    c.findings.clear();
    // the user decided to go on: the count starts again
    c.round = 0;
    write_closing(home, &i.project, &i.name, &c)?;
    Ok(Next::Fix)
}
fn verdict_in(x: &Value) -> Result<CriterionVerdict> {
    let (Some(id), Some(ok)) = (x["id"].as_str(), x["ok"].as_bool()) else {
        return invalid("each criterion has its id and ok, true or false");
    };
    let note = cut(trim(x["note"].as_str().unwrap_or_default()), 2_000);
    if !ok && note.is_empty() {
        return invalid(format!("say what is wrong with {id}: the note is required"));
    }
    Ok(CriterionVerdict {
        id: id.into(),
        ok,
        note: note.into(),
    })
}

/// It stopped with something still wrong: the user has it corrected once more, with what they say, or goes on as it is.
pub fn unblock(home: &Path, i: &IntentView, places: &[Place], text: &str, accept: bool, by: &Actor) -> Result<()> {
    let Some(mut c) = closing_of(home, i) else {
        return Ok(());
    };
    let Some(block) = c.block.take() else { return Ok(()) };
    if block.why == BlockWhy::Failed && accept {
        c.accepted = Some(true);
    } else if block.why == BlockWhy::Failed {
        let kind = if c.step == CloseStep::Checks {
            "checks"
        } else {
            "review"
        };
        let mut about = fix_text(kind, &block.detail);
        if !text.is_empty() {
            about += &format!("\n\n{}", fix_text("asked", text));
        }
        let first = c.serious().first().map(|f| f.problem.clone());
        let first = first.unwrap_or_else(|| block.detail.split('\n').next().unwrap_or_default().into());
        add_fix(home, i, places, by, &first, &about)?;
        c.start_over();
        c.round = 1;
    }
    write_closing(home, &i.project, &i.name, &c)
}

// ---------- into the main branch ----------

fn request_text(home: &Path, i: &IntentView, c: &ClosingRecord) -> String {
    let units = i.units();
    let done = units
        .iter()
        .filter(|u| is_built(home, &i.project, &i.name, &u.key))
        .map(|u| format!("- {}", u.title));
    let is_right = |id: &str| {
        let said = c.evaluation.iter().flat_map(|e| &e.criteria).find(|x| x.id == id);
        said.is_some_and(|x| x.ok)
    };
    let criteria = read_criteria(home, &i.project, &i.name);
    let criteria = criteria.iter().map(|k| {
        let mark = if is_right(&k.id) { "x" } else { " " };
        format!("- [{mark}] {} · {}", k.id, k.text)
    });
    let mut parts = [
        done.collect::<Vec<_>>().join("\n"),
        criteria.collect::<Vec<_>>().join("\n"),
    ]
    .to_vec();
    parts.retain(|p| !p.is_empty());
    parts.join("\n\n")
}

/// `modes`: how, by the name or the key of each repo; `push`: also the main branch, after a merge here. One repo after the
/// other, in the order of the plan. What went in stays in, and one that did not says why: doing it again goes on from
/// there. A merge request is opened first, and merged there by another act, or by whoever approves it.
pub fn merge_all(home: &Path, i: &IntentView, places: &[Place], branch: &str, input: &Value, by: &Actor) -> Result<()> {
    let waits = i.stage.id == StageId::Closing && i.stage.waiting_for == Some(WaitingFor::Merge);
    let Some(mut c) = closing_of(home, i).filter(|c| waits && c.evaluation.is_some()) else {
        return invalid("it only goes to the main branch after the user evaluates what was built");
    };
    let ways = ways_of(places, branch)?;
    let stale = |message: String| Err(Error::new(Code::Stale, message));
    // what was evaluated is what goes in
    for p in places {
        let is_going = |m: &ClosingMerge| m.repo == p.key && m.state != MergeState::Failed;
        if c.merges.iter().any(is_going) {
            continue;
        }
        let head = c.head_in(&p.key);
        if git::branch_tip(&p.dir, branch)?.as_deref() != Some(head) {
            return stale("the intent's branch changed after the evaluation; go on with the closing first".into());
        }
        if !git::is_ancestor(&p.dir, &git::code_of(&p.dir)?.tip, head)? {
            let name = &p.name;
            return stale(format!(
                "the main branch of {name} has something new; check it together first"
            ));
        }
    }
    for (p, way) in places.iter().zip(&ways) {
        let had = c.merges.iter().find(|m| m.repo == p.key).cloned();
        if had.as_ref().is_some_and(|m| m.state == MergeState::Done) {
            continue;
        }
        let asked = [&p.name, &p.key]
            .into_iter()
            .map(|k| &input["modes"][k])
            .find(|v| !v.is_null());
        let mode = match asked {
            Some(v) => v.as_str().and_then(MergeMode::of),
            None => had.as_ref().map(|m| m.mode).or(way.modes.first().copied()),
        };
        let Some(mode) = mode.filter(|m| way.modes.contains(m)) else {
            let modes: Vec<&str> = way.modes.iter().map(|m| m.as_str()).collect();
            return invalid(format!("{} can only be merged by: {}", p.name, modes.join(", ")));
        };
        let mut m = ClosingMerge {
            repo: p.key.clone(),
            name: p.name.clone(),
            mode,
            state: MergeState::Failed,
            into: way.into.clone(),
            ..ClosingMerge::default()
        };
        let is_open = had.as_ref().is_some_and(|m| m.state == MergeState::Open);
        let open = had.filter(|m| m.state == MergeState::Open && m.url.as_ref().is_some_and(|u| !u.is_empty()));
        let went = match (mode, open) {
            (MergeMode::Local, _) => {
                let message = format!("Merge {branch}\n\n{}", i.title);
                land(p, branch, &message, input["push"] == true && way.remote, &mut m)
            }
            (MergeMode::Mr, Some(open)) => {
                m = open;
                merge_there(p, c.head_in(&p.key), &mut m)
            }
            (MergeMode::Mr, None) => ask_there(home, i, p, branch, &c, &mut m),
        };
        if let Err(e) = went {
            if is_open {
                m.state = MergeState::Open;
            }
            m.error = Some(cut(&e.message, 600).into());
        }
        let is_failed = m.state == MergeState::Failed;
        let text = [&m.commit, &m.url, &m.error].into_iter().flatten().next();
        let merged = FlowEvent {
            ok: Some(!is_failed && m.error.as_ref().is_none_or(String::is_empty)),
            repo: (places.len() > 1).then(|| p.name.clone()),
            ..event(FlowKind::Merge, text.cloned().unwrap_or_default())
        };
        c.keep(m);
        write_closing(home, &i.project, &i.name, &c)?;
        say(home, i, merged)?;
        // the next ones wait for this one to be right
        if is_failed {
            break;
        }
    }
    finish(home, i, places, &mut c, by)
}
/// Here, and to the remote when the user says so.
fn land(p: &Place, branch: &str, message: &str, push: bool, m: &mut ClosingMerge) -> Result<()> {
    let Some(made) = git::land_here(&p.dir, branch, message)? else {
        return invalid("it conflicts with what is in the main branch");
    };
    m.state = MergeState::Done;
    m.commit = Some(made.tip);
    m.into = made.name;
    if push {
        m.error = git::push_to(&p.dir, &m.into)?;
        m.pushed = Some(m.error.is_none());
    }
    Ok(())
}
/// The merge request that is open, on GitHub or GitLab.
fn merge_there(p: &Place, head: &str, m: &mut ClosingMerge) -> Result<()> {
    let url = m.url.clone().unwrap_or_default();
    let state = || Ok::<_, Error>(hosts::request_of(&p.dir, &p.remote, &url)?.map(|x| x.state));
    if state()? == Some(RequestState::Open) {
        hosts::merge_request(&p.dir, &p.remote, &url, head)?;
    }
    match state()? {
        Some(RequestState::Merged) => landed(p, m),
        Some(RequestState::Closed) => {
            closed(m);
            Ok(())
        }
        _ => Ok(()),
    }
}
/// The branch goes up, and a merge request is opened for it.
fn ask_there(
    home: &Path,
    i: &IntentView,
    p: &Place,
    branch: &str,
    c: &ClosingRecord,
    m: &mut ClosingMerge,
) -> Result<()> {
    if let Some(why) = git::push_to(&p.dir, branch)? {
        return invalid(why);
    }
    let title = format!("{}: {}", i.work.unwrap_or_default(), i.title);
    let request = NewRequest {
        from: branch,
        into: &m.into,
        title: trim(cut(&title, 72)),
        text: &request_text(home, i, c),
    };
    let url = hosts::open_request(&p.dir, &p.remote, &request)?;
    m.url = Some(url);
    m.state = MergeState::Open;
    Ok(())
}
/// Merged there: the next intent starts from it, so its code has to be known here.
fn landed(p: &Place, m: &mut ClosingMerge) -> Result<()> {
    git::fetch_main(&p.dir, &m.into)?;
    m.state = MergeState::Done;
    m.error = None;
    Ok(())
}
fn closed(m: &mut ClosingMerge) {
    m.state = MergeState::Failed;
    m.error = Some("closed".into());
}

/// The merge requests as they are there now; one merged by someone else counts the same.
pub fn refresh(home: &Path, i: &IntentView, places: &[Place], by: &Actor) -> Result<()> {
    let Some(mut c) = closing_of(home, i) else {
        return Ok(());
    };
    let mut changed = false;
    for m in c.merges.iter_mut().filter(|m| m.state == MergeState::Open) {
        let place = places.iter().find(|p| p.key == m.repo);
        let (Some(p), Some(url)) = (place, m.url.as_ref().filter(|u| !u.is_empty())) else {
            continue;
        };
        match hosts::request_of(&p.dir, &p.remote, url)?.map(|x| x.state) {
            Some(RequestState::Merged) => landed(p, m)?,
            Some(RequestState::Closed) => closed(m),
            _ => continue,
        }
        changed = true;
    }
    if !changed {
        return Ok(());
    }
    write_closing(home, &i.project, &i.name, &c)?;
    finish(home, i, places, &mut c, by)
}
fn finish(home: &Path, i: &IntentView, places: &[Place], c: &mut ClosingRecord, by: &Actor) -> Result<()> {
    let is_in = |p: &Place| c.merges.iter().any(|m| m.repo == p.key && m.state == MergeState::Done);
    if !places.iter().all(is_in) {
        return Ok(());
    }
    c.ended = Some(now());
    write_closing(home, &i.project, &i.name, c)?;
    let signature = signed(home, by);
    change(home, &i.project, &i.name, by, |it, _, _| {
        it.set(StageId::Closing, State::Done, now());
        it.decide(&signature, What::Merge, Verdict::Approved);
        Ok(true)
    })?;
    say(home, i, at_state(State::Done, ""))?;
    let mut into: Vec<&str> = Vec::new();
    for m in &c.merges {
        if !into.contains(&m.into.as_str()) {
            into.push(&m.into);
        }
    }
    record(home, i, by, "intent.closed", Some(into.join(", ")));
    let root = root_of(home, i);
    for b in benches(&root, places) {
        git::close_worktree(&b.dir, &b.cwd)?;
    }
    clear(&root)
}

// ---------- what the app shows ----------

/// How each repo can be merged, in the same order.
pub fn ways_of(places: &[Place], branch: &str) -> Result<Vec<MergeWay>> {
    let one = |p: &Place| {
        let into = git::code_of(&p.dir)?.name;
        let host = hosts::host_of(&p.remote);
        let there = into != branch && host.is_some_and(|h| hosts::can_use(h, &p.remote));
        Ok(MergeWay {
            repo: p.key.clone(),
            name: p.name.clone(),
            into,
            modes: if there {
                vec![MergeMode::Mr, MergeMode::Local]
            } else {
                vec![MergeMode::Local]
            },
            remote: !p.remote.is_empty(),
            problem: git::busy_main(&p.dir)?.map(|at| tilde(&at)),
        })
    };
    places.iter().map(one).collect()
}
pub fn view(home: &Path, i: &IntentView, places: &[Place]) -> Result<ClosingView> {
    let record = closing_of(home, i);
    let open = record.is_some() && i.stage.id == StageId::Closing && i.stage.state != State::Done;
    let shown = if open { places } else { &[] };
    let folder = |b: Bench| NamedFolder {
        name: b.name,
        path: tilde(&b.cwd),
    };
    let merging = i.stage.waiting_for == Some(WaitingFor::Merge);
    let branch = i.construction.as_ref().map(|c| c.own.branch.as_str());
    Ok(ClosingView {
        head: record.as_ref().map(ClosingRecord::head),
        record,
        folders: benches(&root_of(home, i), shown).into_iter().map(folder).collect(),
        ways: ways_of(if merging { shown } else { &[] }, branch.unwrap_or_default())?,
    })
}
