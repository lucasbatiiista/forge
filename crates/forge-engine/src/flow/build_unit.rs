//! One work unit, from its folder to the intent's branch (`build` says which, and when):
//! - prepare: a folder of its own for the unit, the repo's dependencies, and its checks passing before any change;
//! - tests: an agent writes the acceptance tests; they must fail, and from there on nobody changes them;
//! - code: another one builds;
//! - checks: Forge runs the repo's commands, with no AI;
//! - review: others look at the change, each from its point of view, without knowing how it was made;
//! - merge: into the intent's branch, never the user's nor the default one.
//!
//! A unit can touch more than one repo: it has a part in each, and they go in together or not at all. What fails goes back
//! to who builds, up to `ATTEMPTS`; after that, and whenever something was agreed that does not hold, the unit stops and
//! the user decides.

use std::{
    cell::Cell,
    collections::BTreeMap,
    path::{Path, PathBuf},
    rc::Rc,
    sync::{Arc, Mutex, atomic::Ordering, mpsc},
    time::Duration,
};

use serde_json::{Map, Value};

use super::{
    build_git::*,
    build_repos::{Place, folder_in, repos_of_unit},
    build_run::*,
    checks::{lock_files, read as read_commands, said as said_commands, suggest, test_files},
    intents::get_intent,
    prd::{read_criteria, read_doc},
    review_settings,
    turn::{Mode, TurnEnd, TurnEvent, TurnInput, held},
    turn_claude,
    types::*,
    units::{is_built, saved_commands, write_unit},
};
use crate::{
    error::*,
    llm::{
        agent::{self, Ask, Server},
        api::parse_object,
    },
    prompts::{build_review, fill, piece, whole},
    re, system,
    text::{cut, len, trim},
};

const TURN: Duration = Duration::from_secs(45 * 60);
const REVIEW: Duration = Duration::from_secs(15 * 60);
const DIFF_MAX: usize = 150_000;
const FINDINGS_MAX: usize = 6;
const NOTES: [&str; 3] = ["list_notes", "read_note", "search_notes"];
const NOTHING: &str = "the agent changed nothing";

impl Job for UnitRecord {
    fn key(&self) -> &str {
        &self.key
    }
    fn attempt(&self) -> u32 {
        self.attempt
    }
    fn runs(&mut self) -> &mut Vec<UnitRun> {
        &mut self.runs
    }
    fn save(&self, r: &Run) -> Result<()> {
        write_unit(&r.home, &r.project, &r.name, self)
    }
}

/// A unit at work. `benches`: one for each of the unit's parts, in the same order.
struct Work<'a> {
    r: &'a Arc<Run>,
    u: &'a mut UnitRecord,
    unit: &'a PlanUnit,
    i: &'a IntentView,
    root: PathBuf,
    benches: Vec<Bench>,
}

impl UnitPart {
    fn from(&self) -> &str {
        self.base.as_deref().unwrap_or_default()
    }
    fn at(&self) -> &str {
        self.head.as_deref().unwrap_or(self.from())
    }
}
/// What the user reads and approves, in every repo.
fn head_of(parts: &[UnitPart]) -> String {
    parts.iter().map(UnitPart::at).collect::<Vec<_>>().join("+")
}
fn profile_text(name: &str) -> &'static str {
    piece("build/profiles", name)
}
fn back_text(name: &str) -> &'static str {
    piece("build/back", name)
}
/// A list under its title; nothing without lines.
fn section(title: &str, lines: Vec<String>) -> Option<String> {
    (!lines.is_empty()).then(|| format!("## {title}\n\n{}", lines.join("\n")))
}
fn subject(kind: &str, title: &str) -> String {
    trim(cut(&format!("{kind}: {title}"), 72)).into()
}

impl Work<'_> {
    fn several(&self) -> bool {
        self.benches.len() > 1
    }
    /// The repo's name, when there are several.
    fn repo(&self, n: usize) -> Option<String> {
        self.several().then(|| self.benches[n].name.clone())
    }
    /// A file as it is seen from the unit's folder.
    fn seen(&self, n: usize, file: &str) -> String {
        self.repo(n)
            .map_or_else(|| file.into(), |repo| format!("{repo}/{file}"))
    }
    fn log(&self, e: FlowEvent) -> Result<()> {
        self.r.log(&self.u.key, e)
    }
    fn note(&self, what: &str, repo: Option<String>) -> Result<()> {
        self.log(FlowEvent {
            repo,
            ..event(FlowKind::Note, what)
        })
    }
    fn save(&self) -> Result<()> {
        self.u.save(self.r)
    }
    fn step(&mut self, to: BuildStep) -> Result<()> {
        self.u.step = to;
        self.log(FlowEvent {
            step: Some(to.into()),
            attempt: Some(self.u.attempt),
            ..event(FlowKind::Step, "")
        })
    }
    fn commands(&self, n: usize) -> Commands {
        self.r.commands_of(&self.benches[n].repo)
    }
    fn command(&mut self, n: usize, name: &str, line: &str) -> Went<UnitCheck> {
        let several = self.several();
        command(self.r, self.u, &mut self.benches[n], (name, line), several)
    }
    fn is_profile(&self, profile: Profile) -> bool {
        self.i.profile == Some(profile)
    }
    fn is_locked(&self) -> bool {
        self.u.parts.iter().any(|p| !p.locked.is_empty())
    }
    /// Repos whose commands nobody confirmed have no code: this unit starts them.
    fn starting(&self) -> Vec<usize> {
        let is_new = |n: &usize| saved_commands(&self.r.home, &self.r.project, &self.benches[*n].repo).is_none();
        (0..self.benches.len()).filter(is_new).collect()
    }

    // ---------- who writes ----------

    fn writes(&mut self, role: BuildRole, task: &str) -> Went<String> {
        let shift = Shift::begin(self.r, self.u, role, BUILDER, "", None)?;
        let said = self.turns(&shift, role, task);
        shift.keep(self.r, self.u, said.is_ok())?;
        let said = said?;
        match re!(r"(?ms)^[^0-9A-Za-z_]*BLOCKED:\s*(.+)$").captures(&said) {
            Some(wrong) => Err(Halt::Blocked(BlockWhy::Spec, cut(trim(&wrong[1]), TEXT_MAX).into())),
            None => Ok(said),
        }
    }
    /// In a retry the agent goes back to its conversation; without one (Forge restarted), it is told everything again.
    fn turns(&self, shift: &Shift, role: BuildRole, task: &str) -> Went<String> {
        let id = format!("{} {role}", self.u.key);
        let mut session = held(&self.r.sessions).get(&id).cloned();
        let back = self.u.back.as_ref().filter(|b| !b.is_empty());
        let back = back.map(|b| format!("{b}\n\n{}", back_text("end")));
        loop {
            let message = match (&session, &back) {
                (Some(_), Some(back)) => back.clone(),
                (_, Some(back)) => format!("{}\n\n{back}", self.material(task)?),
                (_, None) => self.material(task)?,
            };
            let (end, said) = self.turn(shift, role, &id, session.take(), message)?;
            if end.lost {
                continue;
            }
            let Some(why) = end.failure else { return Ok(said) };
            let why = if why.is_empty() {
                "the agent stopped without saying why"
            } else {
                cut(&why, 600)
            };
            return Err(Halt::Blocked(BlockWhy::Agent, why.into()));
        }
    }
    fn turn(
        &self,
        shift: &Shift,
        role: BuildRole,
        id: &str,
        session: Option<String>,
        message: String,
    ) -> Went<(TurnEnd, String)> {
        let r = self.r;
        let mut system = whole("build/system").to_string();
        if self.several() {
            system += &format!("\n\n{}", whole("build/repos"));
        }
        let input = TurnInput {
            home: r.home.clone(),
            project: r.project.clone(),
            cwd: self.root.clone(),
            session,
            message,
            mode: Mode::Build { system },
            ..TurnInput::default()
        };
        let said: Arc<Mutex<String>> = Arc::default();
        let (hears, run, tokens) = (said.clone(), r.clone(), shift.tokens.clone());
        let (unit, id) = (self.u.key.clone(), id.to_string());
        let on = move |e: TurnEvent| match e {
            TurnEvent::Session(s) => drop(held(&run.sessions).insert(id.clone(), s)),
            TurnEvent::Tokens(n) => {
                tokens.fetch_add(n, Ordering::Relaxed);
            }
            TurnEvent::Item(x) if x.kind == "text" => {
                held(&hears).clone_from(&x.text);
                let _ = run.log(
                    &unit,
                    FlowEvent {
                        role,
                        ..event(FlowKind::Text, x.text)
                    },
                );
            }
            TurnEvent::Item(x) if x.kind == "tool" => {
                let _ = run.act(&unit, role, x.tool.as_deref().unwrap_or_default(), &x.text);
            }
            _ => {}
        };
        let end = follow(r, &turn_claude::start(&input, Arc::new(on))?, TURN);
        r.go()?;
        let said = held(&said).clone();
        Ok((end, said))
    }

    /// What the unit has to make true, for every agent on it.
    fn about(&self) -> Result<String> {
        let (r, u, unit) = (self.r, &*self.u, self.unit);
        let i = get_intent(&r.home, &r.project, &r.name)?;
        let mut mine = read_criteria(&r.home, &r.project, &r.name);
        mine.retain(|c| unit.criteria.contains(&c.id));
        let refactor = self.is_profile(Profile::Refactor);
        let mut there = Vec::new();
        if u.partly == Some(true) {
            there.push(profile_text("later").to_string());
        }
        if let Some(output) = &u.failing {
            there.push(fill(profile_text("failing"), &[("output", output)]));
        }
        let repos = if self.several() { &self.benches[..] } else { &[] };
        // of a refactor they are all the tests of the repo
        let parts = if refactor { &[] } else { &u.parts[..] };
        let locked = parts
            .iter()
            .enumerate()
            .flat_map(|(n, p)| p.locked.keys().map(move |f| (n, f)));
        let others = i.units().into_iter().filter(|x| x.key != unit.key).map(|x| {
            let built = is_built(&r.home, &r.project, &r.name, &x.key);
            format!(
                "- {}: {}",
                x.title,
                if built { "already here" } else { "not built yet" }
            )
        });
        let all = [
            section(
                "The repos, each in a folder",
                repos.iter().map(|b| format!("- {}/", b.name)).collect(),
            ),
            section(
                "Its criteria",
                mine.iter().map(|c| format!("- **{}** · {}", c.id, c.text)).collect(),
            ),
            section("What is already there", there),
            section(
                "What kind of work it is",
                refactor
                    .then(|| profile_text("refactor-review").into())
                    .into_iter()
                    .collect(),
            ),
            section(
                "The locked acceptance tests",
                locked.map(|(n, f)| format!("- {}", self.seen(n, f))).collect(),
            ),
            section("The other work units, which are not part of this one", others.collect()),
        ];
        Ok(all.into_iter().flatten().collect::<Vec<_>>().join("\n\n"))
    }
    fn material(&self, task: &str) -> Result<String> {
        let spec = spec_of(self.r)?;
        Ok(fill(
            whole("build/material"),
            &[
                ("task", &task),
                ("title", &self.unit.title),
                ("description", &self.unit.description),
                ("more", &self.about()?),
                ("spec", &spec),
            ],
        ))
    }

    // ---------- the steps ----------

    /// Everything left in every folder, as a commit in each.
    fn commit(&mut self, message: &str) -> Result<()> {
        for n in 0..self.benches.len() {
            let head = commit_all(&self.benches[n].cwd, message, &self.benches[n].left)?;
            let is_new = head != self.u.parts[n].at();
            self.u.parts[n].head = Some(head.clone());
            if is_new {
                let repo = self.repo(n);
                self.log(FlowEvent {
                    repo,
                    ..event(FlowKind::Commit, head)
                })?;
            }
        }
        self.u.head = Some(head_of(&self.u.parts));
        Ok(())
    }

    /// What failed goes back to who builds, while there are attempts.
    fn go_back(&mut self, back: String, detail: String) -> Went<()> {
        self.log(event(FlowKind::Back, detail.as_str()))?;
        self.u.back = Some(back);
        self.u.step = BuildStep::Code;
        if self.u.attempt >= ATTEMPTS {
            return Err(Halt::Blocked(BlockWhy::Attempts, detail));
        }
        self.u.attempt += 1;
        Ok(self.save()?)
    }

    fn prepare(&mut self) -> Went<()> {
        for n in 0..self.benches.len() {
            let line = self.commands(n).prepare;
            if line.is_empty() {
                continue;
            }
            let done = self.command(n, "prepare", &line)?;
            if !done.ok {
                return Err(Halt::Blocked(BlockWhy::Prepare, done.output.unwrap_or_default()));
            }
            // the exact versions of a repo that starts here are part of it
            let bench = &mut self.benches[n];
            let founds = self.u.founding.as_ref().is_some_and(|f| f.contains_key(&bench.name));
            let locks = if founds { lock_files(&bench.left) } else { Vec::new() };
            if !locks.is_empty() && self.u.parts[n].head.is_some() {
                let message = "build: lock the versions of the dependencies";
                self.u.parts[n].head = Some(commit_files(&bench.cwd, &locks, message)?);
                bench.left.retain(|f| !locks.contains(f));
                self.u.head = Some(head_of(&self.u.parts));
            }
            self.u.parts[n].left = Some(bench.left.clone());
        }
        if self.u.step != BuildStep::Prepare {
            return Ok(());
        }
        // a check that fails already would say nothing of the work
        self.u.checks.clear();
        for n in 0..self.benches.len() {
            let base = self.u.parts[n].from().to_string();
            if self.r.has_passed(&base) {
                continue;
            }
            let mut broken = false;
            for (name, line) in lines_of(&self.commands(n)) {
                let c = self.command(n, name, line)?;
                if c.ok {
                    continue;
                }
                let what = format!("{line}\n\n{}", c.output.unwrap_or_default());
                // a test that fails already can be the very thing to correct
                if !self.is_profile(Profile::Bugfix) || name != "test" {
                    return Err(Halt::Blocked(BlockWhy::Baseline, what));
                }
                broken = true;
                let repo = self.repo(n);
                let of = repo.as_ref().map(|r| format!("{r}: ")).unwrap_or_default();
                self.u.failing = Some(cut(&format!("{of}{what}"), TEXT_MAX).into());
                self.note("failing", repo)?;
            }
            if !broken {
                self.r.pass(&base);
            }
        }
        Ok(())
    }

    /// The tests there are, as they have to stay. `wrote`: the files of each repo.
    fn lock(&mut self, wrote: &[Vec<String>]) -> Result<()> {
        for ((part, bench), files) in self.u.parts.iter_mut().zip(&self.benches).zip(wrote) {
            let files = if files.is_empty() {
                Vec::new()
            } else {
                test_files(files)
            };
            part.locked = hashes_of(&bench.cwd, part.head.as_deref().unwrap_or_default(), &files)?;
            part.tests.clone_from(&part.head);
        }
        self.u.back = None;
        Ok(())
    }
    fn write_tests(&mut self) -> Went<()> {
        let bug = self.is_profile(Profile::Bugfix);
        let mut task = whole("build/tests").to_string();
        if bug {
            task += &format!("\n\n{}", profile_text("bugfix-tests"));
        }
        for left in [1, 0] {
            self.writes(BuildRole::Tests, &task)?;
            self.commit(&subject("test", &self.unit.title))?;
            let each = self.u.parts.iter().zip(&self.benches);
            let wrote = each
                .map(|(p, b)| changed_files(&b.cwd, p.from(), p.at()))
                .collect::<Result<Vec<_>>>()?;
            let mut red = false;
            for (n, files) in wrote.iter().enumerate() {
                let test = self.commands(n).test;
                if !files.is_empty() && !test.is_empty() {
                    red |= !self.command(n, "test", &test)?.ok;
                }
            }
            let files = wrote.concat();
            if !files.is_empty() && red {
                self.lock(&wrote)?;
                let failing = self.u.failing.is_some();
                self.note(if failing { "locked-failing" } else { "locked" }, None)?;
                return Ok(());
            }
            if left == 0 {
                // what changed in the document may be there already: who builds says it, and the user reads it
                if self.u.partly == Some(true) {
                    self.lock(&wrote)?;
                    self.note("there", None)?;
                    return Ok(());
                }
                let why = match bug {
                    _ if files.is_empty() => {
                        let what = "the agent left no acceptance test".into();
                        return Err(Halt::Blocked(BlockWhy::NoTests, what));
                    }
                    true => BlockWhy::NotReproduced,
                    false => BlockWhy::Green,
                };
                return Err(Halt::Blocked(why, files.join("\n")));
            }
            let back = match bug {
                _ if files.is_empty() => back_text("no-tests"),
                true => profile_text("bugfix-green"),
                false => back_text("green"),
            };
            self.u.back = Some(back.into());
            self.save()?;
        }
        Ok(())
    }

    /// A refactor is held by the tests there already are: they pass now, and nobody changes them.
    fn lock_all(&mut self) -> Result<()> {
        for (part, bench) in self.u.parts.iter_mut().zip(&self.benches) {
            let files = tracked_files(&bench.cwd, part.from())?;
            let found = test_files(&files);
            // with no test in it, `test_files` gives everything back
            part.locked = if found.len() < files.len() {
                hashes_of(&bench.cwd, part.from(), &found)?
            } else {
                Map::new()
            };
            part.tests.clone_from(&part.base);
        }
        if self.is_locked() {
            self.note("kept", None)?;
        }
        Ok(())
    }

    fn add_check(&mut self, c: UnitCheck) -> Result<()> {
        self.log(checked(&c))?;
        self.u.checks.push(c);
        self.save()
    }
    fn size(&mut self) -> Result<()> {
        let mut all = Size::default();
        for (p, b) in self.u.parts.iter().zip(&self.benches) {
            let one = size_of(&b.cwd, p.from(), p.at())?;
            all.files += one.files;
            all.added += one.added;
            all.removed += one.removed;
        }
        self.u.size = Some(all);
        Ok(())
    }
    fn check(&mut self) -> Went<bool> {
        self.u.checks.clear();
        let mut touched = Vec::new();
        let locked = self.is_locked();
        for n in 0..self.benches.len() {
            let (part, bench) = (&mut self.u.parts[n], &self.benches[n]);
            let files: Vec<String> = part.locked.keys().cloned().collect();
            let now = hashes_of(&bench.cwd, part.at(), &files)?;
            let changed: Vec<String> = files.into_iter().filter(|f| now[f] != part.locked[f]).collect();
            if changed.is_empty() {
                continue;
            }
            put_back(&bench.cwd, part.tests.as_deref().unwrap_or_default(), &changed)?;
            let message = "test: put the acceptance tests back";
            part.head = Some(commit_all(&bench.cwd, message, &bench.left)?);
            touched.extend(changed.iter().map(|f| self.seen(n, f)));
        }
        self.u.head = Some(head_of(&self.u.parts));
        if locked {
            self.add_check(UnitCheck {
                name: "locked".into(),
                ok: touched.is_empty(),
                output: (!touched.is_empty()).then(|| touched.join("\n")),
                ..UnitCheck::default()
            })?;
        }
        for n in 0..self.benches.len() {
            for (name, line) in lines_of(&self.commands(n)) {
                let c = self.command(n, name, line)?;
                self.add_check(c)?;
            }
        }
        self.size()?;
        let failed: Vec<&str> = self
            .u
            .checks
            .iter()
            .filter(|c| !c.ok)
            .map(|c| c.name.as_str())
            .collect();
        if failed.is_empty() {
            return Ok(true);
        }
        let mut said = Vec::new();
        if !touched.is_empty() {
            said.push(tell(back_text("locked"), &touched.join(", ")));
        }
        said.push(failures_of(self.r, &self.u.checks));
        said.retain(|s| !s.is_empty());
        let detail = failed.join(", ");
        self.go_back(tell(back_text("failed"), &said.join("\n\n")), detail)?;
        Ok(false)
    }

    fn review(&mut self) -> Went<bool> {
        // after a correction, only who had found something serious looks again
        let mut lenses = Lens::ALL.to_vec();
        lenses.retain(|l| self.u.findings.iter().any(|f| f.lens == *l && f.serious));
        if lenses.is_empty() {
            lenses = Lens::ALL.to_vec();
        }
        let each = self.u.parts.iter().zip(&self.benches);
        let changes: Vec<Change> = each
            .map(|(p, b)| Change {
                dir: &b.cwd,
                name: &b.name,
                from: p.from().into(),
                to: p.at().into(),
            })
            .collect();
        let (diff, is_cut) = diff_in(&changes, DIFF_MAX)?;
        let user = fill(
            whole("build/review-material"),
            &[
                ("title", &self.unit.title),
                ("description", &self.unit.description),
                ("more", &self.about()?),
                ("cut", &if is_cut { CUT } else { "" }),
                ("diff", &diff),
                ("spec", &spec_of(self.r)?),
            ],
        );
        let all = look_all(self.r, self.u, &lenses, &self.root, build_review, &user)?;
        let risk = all
            .iter()
            .find(|a| a.lens == Lens::Spec)
            .map(|a| short(&a.answer["risk"]));
        if let Some(risk) = risk.filter(|r| !r.is_empty()) {
            self.u.risk = Some(risk);
        }
        self.u.findings.retain(|f| !lenses.contains(&f.lens));
        self.u.findings.extend(all.into_iter().flat_map(|a| a.findings));
        self.save()?;
        let serious: Vec<&UnitFinding> = self.u.findings.iter().filter(|f| f.serious).collect();
        if serious.is_empty() {
            return Ok(true);
        }
        let back = tell(back_text("findings"), &findings_text(&serious));
        let detail = serious
            .iter()
            .map(|f| f.problem.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        self.go_back(back, detail)?;
        Ok(false)
    }

    /// A commit in each repo, all of them or none.
    fn go_in(&mut self) -> Went<()> {
        let branch = &self.r.branch;
        let mut made = Vec::new();
        for (n, bench) in self.benches.iter().enumerate() {
            let message = format!("Merge {}\n\n{}", self.u.branch, self.unit.title);
            let Some(commit) = joined(&bench.dir, branch, self.u.parts[n].at(), &message)? else {
                let of = self.repo(n).map(|r| format!(" ({r})")).unwrap_or_default();
                return Err(Halt::Blocked(BlockWhy::Conflict, format!("{}{of}", self.u.branch)));
            };
            made.push(commit);
        }
        for (n, commit) in made.into_iter().enumerate() {
            let dir = &self.benches[n].dir;
            move_to(dir, branch, &commit)?;
            let head = self.u.parts[n].at();
            if commit == head || size_of(dir, head, &commit)?.files == 0 {
                self.r.pass(&commit);
            }
            self.u.parts[n].merged = Some(commit.clone());
            self.log(FlowEvent {
                repo: self.repo(n),
                ..event(FlowKind::Merge, commit)
            })?;
        }
        Ok(())
    }

    /// One turn of who builds. True: the repo starts with it, and the user has to confirm what checks it from here on.
    fn code(&mut self) -> Went<bool> {
        let starting = self.starting();
        let first: Vec<&str> = starting.iter().map(|n| self.benches[*n].name.as_str()).collect();
        let mut task = whole("build/code").to_string();
        if first.is_empty() {
            if let Some(kind @ (Profile::Bugfix | Profile::Refactor)) = self.i.profile {
                task += &format!("\n\n{}", profile_text(&format!("{kind}-code")));
            }
        } else {
            let what = if self.several() {
                first.join(", ")
            } else {
                "this one".into()
            };
            task += &format!("\n\n{}", tell(whole("build/founding"), &what));
        }
        let said = self.writes(BuildRole::Code, &task)?;
        let before = head_of(&self.u.parts);
        let changed = |p: &UnitPart| p.head.is_some() && p.head != p.tests.clone().or(p.base.clone());
        let again = self.u.parts.iter().any(changed);
        let kind = if again {
            "fix"
        } else {
            self.i.work.unwrap_or_default().as_str()
        };
        self.commit(&subject(kind, &self.unit.title))?;
        let same = self.u.head.as_ref() == Some(&before);
        // said once that it changed nothing, it can still do the work
        if same && self.u.back.as_ref().is_none_or(String::is_empty) {
            self.go_back(tell(back_text("failed"), "You changed nothing."), NOTHING.into())?;
            self.step(BuildStep::Code)?;
            return Ok(false);
        }
        if same && !again {
            return Err(Halt::Blocked(BlockWhy::Nothing, cut(trim(&said), TEXT_MAX).into()));
        }
        self.u.back = None;
        self.step(BuildStep::Checks)?;
        if starting.is_empty() {
            return Ok(false);
        }
        self.size()?;
        let given = said_commands(&said).unwrap_or_default();
        let founding = self.u.founding.get_or_insert_default();
        for n in starting {
            let bench = &self.benches[n];
            let own = if self.benches.len() > 1 {
                &given[&bench.name]
            } else {
                &given
            };
            founding.insert(bench.name.clone(), proposed(own, &bench.cwd));
        }
        self.save()?;
        Ok(true)
    }
}

/// The approved Spec, for the agents.
pub fn spec_of(r: &Run) -> Result<String> {
    let doc = read_doc(&r.home, &r.project, &r.name, DocKind::Spec, &Value::Null)?;
    Ok(trim(&doc.text).into())
}
/// What came of a check, in the log.
pub fn checked(c: &UnitCheck) -> FlowEvent {
    FlowEvent {
        ok: Some(c.ok),
        seconds: Some(c.seconds),
        repo: c.repo.clone(),
        ..event(FlowKind::Check, c.name.as_str())
    }
}
/// As the agent that started the repo says, or as the repo itself does; the user confirms them in any case.
fn proposed(given: &Value, dir: &Path) -> Commands {
    let own = suggest(dir);
    let Ok(c) = read_commands(given) else { return own };
    let or = |a: String, b: String| if a.is_empty() { b } else { a };
    Commands {
        prepare: or(c.prepare, own.prepare),
        test: or(c.test, own.test),
        checks: if c.checks.is_empty() { own.checks } else { c.checks },
    }
}

// ---------- who reviews ----------

pub fn short(v: &Value) -> String {
    cut(trim(v.as_str().unwrap_or_default()), TEXT_MAX).into()
}
/// What one point of view found, with the rest of what it answered.
pub struct Seen {
    pub lens: Lens,
    pub findings: Vec<UnitFinding>,
    pub answer: Value,
}
/// One point of view on a change, by an agent that only reads; a finding that shows nothing is thrown away.
fn look(r: &Arc<Run>, unit: &str, lens: Lens, cwd: PathBuf, texts: (&str, &str), shift: &Shift) -> Went<Seen> {
    let role = BuildRole::from(lens);
    let reached = Rc::new(Cell::new(None));
    let job = agent::Job {
        project: r.project.clone(),
        cwd,
        folders: Vec::new(),
        started: {
            let (r, reached) = (r.clone(), reached.clone());
            Box::new(move |driver| reached.set(Some(r.reach(driver))))
        },
        act: {
            let (r, unit) = (r.clone(), unit.to_string());
            Box::new(move |x| drop(r.act(&unit, role, x.tool.as_deref().unwrap_or_default(), &x.text)))
        },
        tokens: {
            let tokens = shift.tokens.clone();
            Box::new(move |n| {
                tokens.fetch_add(n, Ordering::Relaxed);
            })
        },
    };
    let ask = Ask {
        system: texts.0,
        user: texts.1,
        server: Server {
            args: vec!["--page".into(), NOTES.join(",")],
            tools: NOTES.map(String::from).into(),
        },
        timeout: REVIEW,
    };
    let got = agent::answer(&r.home, BUILDER, ask, Some(job));
    drop(reached);
    r.go()?;
    let answer = got.and_then(|a| parse_object(&a.text)).map(Value::Object);
    let failed = |e: Error| Halt::Blocked(BlockWhy::Agent, cut(&e.message, 600).into());
    let answer = answer.map_err(failed)?;
    let Some(all) = answer["findings"].as_array() else {
        let what = "the review came without its list of findings";
        return Err(Halt::Blocked(BlockWhy::Agent, what.into()));
    };
    let read = |v: &Value| UnitFinding {
        lens,
        serious: v["serious"] == true,
        problem: short(&v["problem"]),
        evidence: short(&v["evidence"]),
        suggestion: short(&v["suggestion"]),
    };
    let shown = all.iter().map(read);
    let shown = shown.filter(|f| !f.problem.is_empty() && !f.evidence.is_empty());
    let findings: Vec<UnitFinding> = shown.take(FINDINGS_MAX).collect();
    for f in &findings {
        let found = FlowEvent {
            role,
            ok: Some(!f.serious),
            ..event(FlowKind::Finding, f.problem.as_str())
        };
        r.log(unit, found)?;
    }
    Ok(Seen { lens, findings, answer })
}
/// Several at once, each going to the record as it ends; one that cannot run stops the rest from counting.
pub fn look_all(
    r: &Arc<Run>,
    job: &mut dyn Job,
    lenses: &[Lens],
    cwd: &Path,
    system: fn(&str) -> String,
    user: &str,
) -> Went<Vec<Seen>> {
    let (tell, told) = mpsc::channel();
    let ended = || Error::new(Code::Unavailable, "the review ended without an answer");
    let mut all: Vec<Went<Seen>> = lenses.iter().map(|_| Err(ended().into())).collect();
    for (n, lens) in lenses.iter().copied().enumerate() {
        let shift = match Shift::begin(r, job, lens.into(), BUILDER, "", None) {
            Ok(shift) => shift,
            Err(e) => {
                all[n] = Err(e);
                continue;
            }
        };
        let (r, unit, cwd, tell) = (r.clone(), job.key().to_string(), cwd.to_path_buf(), tell.clone());
        let (system, user) = (system(lens.as_str()), user.to_string());
        system::spawn(move || {
            let seen = look(&r, &unit, lens, cwd, (&system, &user), &shift);
            let ran = shift.end(&r, seen.is_ok());
            let _ = tell.send((n, ran, seen));
        });
    }
    drop(tell);
    for (n, ran, seen) in told {
        let kept = ran.and_then(|ran| {
            job.runs().push(ran);
            job.save(r)
        });
        all[n] = kept.map_err(Halt::from).and(seen);
    }
    r.go()?;
    all.into_iter().collect()
}

/// A change in one repo.
pub struct Change<'a> {
    pub dir: &'a Path,
    pub name: &'a str,
    pub from: String,
    pub to: String,
}
/// The change in every repo, as one text, and whether it was cut at `max` characters.
pub fn diff_in(all: &[Change], max: usize) -> Result<(String, bool)> {
    let (mut texts, mut is_cut) = (Vec::new(), false);
    for x in all {
        let under = if all.len() > 1 { x.name } else { "" };
        let (text, was_cut) = diff_of(x.dir, &x.from, &x.to, max, under)?;
        is_cut |= was_cut;
        texts.push(text);
    }
    texts.retain(|t| !t.is_empty());
    let text = texts.join("\n");
    is_cut |= len(&text) > max;
    Ok((cut(&text, max).into(), is_cut))
}
pub const CUT: &str = " (only its beginning: read the rest in the files of this folder)";

// ---------- the unit ----------

pub fn fresh_unit(key: &str, plan: i64, branch: String, places: &[&Place]) -> UnitRecord {
    let part = |p: &&Place| UnitPart {
        repo: p.key.clone(),
        name: p.name.clone(),
        ..UnitPart::default()
    };
    UnitRecord {
        key: key.into(),
        plan,
        attempt: 1,
        branch,
        parts: places.iter().map(part).collect(),
        ..UnitRecord::default()
    }
}
pub fn places_of_unit<'a>(r: &'a Run, unit: &PlanUnit) -> Result<Vec<&'a Place>> {
    let names: Vec<&str> = r.places.iter().map(|p| p.name.as_str()).collect();
    let find = |n: &String| {
        let place = r.places.iter().find(|p| p.name == *n);
        place.ok_or_else(|| Error::new(Code::Invalid, format!("the repo {n} is not in the project any more")))
    };
    repos_of_unit(&unit.repos, &names).iter().map(find).collect()
}

/// Where a unit came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Came {
    Done,
    /// It waits for the user to read it.
    Read,
    /// The repo starts with it, and the user has to confirm what checks it from here on.
    Commands,
}
/// From wherever it is to the intent's branch.
pub fn build_unit(r: &Arc<Run>, unit: &PlanUnit, u: &mut UnitRecord, root: PathBuf) -> Went<Came> {
    let i = get_intent(&r.home, &r.project, &r.name)?;
    let several = u.parts.len() > 1;
    let own = places_of_unit(r, unit);
    let mut benches = Vec::new();
    for (n, part) in u.parts.iter_mut().enumerate() {
        let place = match r.places.iter().find(|p| p.key == part.repo) {
            Some(place) => place,
            None => match own.clone()?.get(n) {
                Some(place) => *place,
                None => return Err(Error::new(Code::Invalid, "the work unit names no repo of the project").into()),
            },
        };
        (part.repo, part.name) = (place.key.clone(), place.name.clone());
        benches.push(Bench {
            repo: place.key.clone(),
            name: place.name.clone(),
            dir: place.dir.clone(),
            cwd: folder_in(&root, &place.name, several),
            left: part.left.clone().unwrap_or_default(),
        });
    }
    let mut w = Work {
        r,
        u,
        unit,
        i: &i,
        root,
        benches,
    };
    w.u.state = State::Running;
    w.u.started.get_or_insert_with(now);
    w.u.block = None;
    // nothing done yet: from the intent's branch as it is now, which may have what was missing
    let anew = w.u.step == BuildStep::Prepare;
    w.log(FlowEvent {
        title: Some(unit.title.clone()),
        attempt: Some(w.u.attempt),
        ..at_state(State::Running, "")
    })?;
    w.step(w.u.step)?;
    if anew {
        for (part, bench) in w.u.parts.iter_mut().zip(&mut w.benches) {
            part.base = branch_tip(&bench.dir, &r.branch)?;
            part.left = None;
            bench.left.clear();
        }
    }
    w.save()?;
    for (part, bench) in w.u.parts.iter().zip(&w.benches) {
        open_worktree(&bench.dir, &bench.cwd, &w.u.branch, part.from(), anew)?;
    }
    // what a stopped agent left half done stays, for the next one to go on from
    for bench in &w.benches {
        if matches!(w.u.step, BuildStep::Tests | BuildStep::Code) {
            commit_all(&bench.cwd, &subject("wip", &unit.title), &bench.left)?;
        } else {
            tidy(&bench.cwd, &bench.left)?;
        }
    }
    if w.u.step != BuildStep::Merge {
        w.prepare()?;
    }
    let tested = (0..w.benches.len()).any(|n| !w.commands(n).test.is_empty());
    if w.u.step == BuildStep::Prepare {
        if i.is_short() && unit.key.starts_with(&format!("{SHORT_UNIT}-")) {
            w.u.partly = Some(true);
        }
        let starts = w.starting();
        if !starts.is_empty() {
            let each = starts.iter().map(|n| (w.benches[*n].name.clone(), w.commands(*n)));
            w.u.founding = Some(each.collect::<BTreeMap<_, _>>());
        }
        let holds = w.is_profile(Profile::Refactor) && tested && starts.is_empty();
        if holds {
            w.lock_all()?;
        }
        let tests = !unit.criteria.is_empty() && tested && starts.is_empty() && !holds;
        w.step(if tests { BuildStep::Tests } else { BuildStep::Code })?;
    }
    let unlocked = (w.u.founding.is_some() || w.is_profile(Profile::Refactor)) && !unit.criteria.is_empty();
    w.u.untested = Some(!tested || (unlocked && !w.is_locked()));
    loop {
        r.go()?;
        w.save()?;
        match w.u.step {
            BuildStep::Tests => {
                w.write_tests()?;
                w.step(BuildStep::Code)?;
            }
            BuildStep::Code => {
                if w.code()? {
                    return Ok(Came::Commands);
                }
            }
            BuildStep::Checks => {
                let reviewed = || review_settings::of_project(&r.home, &r.project).code;
                let to = match w.check()? {
                    false => BuildStep::Code,
                    true if reviewed() => BuildStep::Review,
                    true => BuildStep::Merge,
                };
                w.step(to)?;
            }
            BuildStep::Review => {
                let to = if w.review()? { BuildStep::Merge } else { BuildStep::Code };
                w.step(to)?;
            }
            BuildStep::Prepare | BuildStep::Merge => {
                let i = get_intent(&r.home, &r.project, &r.name)?;
                let reads = i.construction.is_some_and(|c| c.own.mode == BuildMode::Review);
                let u = &mut *w.u;
                let odd = u.risk.is_some() || u.untested == Some(true) || u.failing.is_some() || u.partly == Some(true);
                if (reads || odd) && (u.approved.is_none() || u.approved != u.head) {
                    return Ok(Came::Read);
                }
                w.go_in()?;
                (w.u.state, w.u.ended) = (State::Done, Some(now()));
                w.save()?;
                for bench in &w.benches {
                    close_worktree(&bench.dir, &bench.cwd)?;
                }
                clear(&w.root)?;
                return Ok(Came::Done);
            }
        }
    }
}
