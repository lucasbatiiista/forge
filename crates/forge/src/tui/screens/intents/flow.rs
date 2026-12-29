//! Where a construction stands, from its log alone: the steps each work unit went through, who is at work and for how
//! long, and what it all took.

use serde::Deserialize;

use crate::text::moment;

/// The closing's lines have this in place of a work unit.
pub const CLOSING: &str = "_closing";

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Event {
    pub n: u64,
    pub at: String,
    pub unit: String,
    pub role: String,
    pub kind: String,
    pub text: String,
    pub title: Option<String>,
    pub tool: Option<String>,
    pub step: Option<String>,
    pub state: Option<String>,
    pub attempt: Option<u32>,
    pub ok: Option<bool>,
    pub seconds: Option<f64>,
    pub tokens: Option<u64>,
    pub repo: Option<String>,
    /// `at` in milliseconds, once `steady` read it.
    #[serde(skip)]
    pub ms: i64,
}

impl Event {
    fn starts(&self) -> bool {
        self.kind == "state" && self.state.as_deref() == Some("running")
    }
}

/// The lines are in the order things happened, and the clock of the machine is not always: it can jump ahead and come
/// back. None is later than the one after it.
pub fn steady(events: &mut [Event]) {
    let mut next = i64::MAX;
    for e in events.iter_mut().rev() {
        let at = moment(&e.at).map_or(next, |at| at.timestamp().as_millisecond());
        next = next.min(at);
        e.ms = next;
    }
}

/// Someone at work, or who was.
#[derive(Debug, Clone, Default)]
pub struct Actor {
    pub role: String,
    pub active: bool,
    pub since: i64,
    /// Of the turns that ended.
    pub seconds: f64,
    pub turns: u32,
    pub tokens: u64,
    pub doing: String,
}

#[derive(Debug, Clone, Default)]
pub struct Step {
    pub name: String,
    /// When it came to it, while it is there.
    since: Option<i64>,
    ms: i64,
    /// What it gave last was wrong.
    pub failed: bool,
}
impl Step {
    pub fn seconds(&self, now: Option<i64>) -> f64 {
        let on = self.since.zip(now).map_or(0, |(since, now)| (now - since).max(0));
        (self.ms + on) as f64 / 1000.0
    }
}

#[derive(Debug, Clone, Default)]
pub struct Trail {
    pub key: String,
    pub step: Option<String>,
    /// Those it went through, in the order they came.
    pub steps: Vec<Step>,
    pub attempt: u32,
    /// The step each thing that failed went back from.
    pub backs: Vec<Option<String>>,
    pub actors: Vec<Actor>,
    last: i64,
}

impl Trail {
    fn new(key: &str) -> Self {
        Self {
            key: key.into(),
            attempt: 1,
            ..Self::default()
        }
    }
    pub fn at(&self, step: &str) -> Option<&Step> {
        self.steps.iter().find(|s| s.name == step)
    }
    fn current(&mut self) -> Option<&mut Step> {
        let step = self.step.as_ref()?;
        self.steps.iter_mut().find(|s| s.name == *step)
    }
    fn leave(&mut self, at: i64) {
        if let Some(s) = self.current()
            && let Some(since) = s.since.take()
        {
            s.ms += at - since;
        }
    }
    /// Nobody of it is at work any more.
    fn rest(&mut self, at: i64) {
        self.leave(at);
        for a in self.actors.iter_mut().filter(|a| a.active) {
            a.active = false;
            a.seconds += (at - a.since) as f64 / 1000.0;
        }
    }
    fn actor(&mut self, role: &str, at: i64) -> &mut Actor {
        let i = self.actors.iter().position(|a| a.role == role).unwrap_or_else(|| {
            self.actors.push(Actor {
                role: role.into(),
                since: at,
                ..Actor::default()
            });
            self.actors.len() - 1
        });
        &mut self.actors[i]
    }

    fn take(&mut self, e: &Event) {
        let at = e.ms;
        // it starts, or goes on after a stop or a crash, which leaves no line of its own: whoever was at work had ended
        if e.starts() {
            self.rest(self.last);
        }
        self.last = at;
        self.attempt = e.attempt.unwrap_or(self.attempt);
        match e.kind.as_str() {
            "step" => {
                self.leave(at);
                self.step = e.step.clone();
                if let Some(name) = &e.step {
                    if self.at(name).is_none() {
                        self.steps.push(Step {
                            name: name.clone(),
                            ..Step::default()
                        });
                    }
                    if let Some(s) = self.current() {
                        s.since = Some(at);
                        s.failed = false;
                    }
                }
            }
            "back" => {
                self.backs.push(self.step.clone());
                if let Some(s) = self.current() {
                    s.failed = true;
                }
            }
            "begin" => {
                let a = self.actor(&e.role, at);
                (a.active, a.since, a.doing) = (true, at, e.text.clone());
            }
            "end" => {
                let a = self.actor(&e.role, at);
                let passed = if a.active { (at - a.since) as f64 / 1000.0 } else { 0.0 };
                a.seconds += e.seconds.unwrap_or(passed);
                a.tokens += e.tokens.unwrap_or(0);
                a.turns += 1;
                a.active = false;
            }
            "tool" => self.actor(&e.role, at).doing.clone_from(&e.text),
            "state" if e.starts() => {
                if let Some(s) = self.current() {
                    s.since.get_or_insert(at);
                }
            }
            "state" => {
                self.rest(at);
                if e.state.as_deref() == Some("blocked")
                    && let Some(s) = self.current()
                {
                    s.failed = true;
                }
            }
            _ => {}
        }
    }
}

/// How each work unit stands after these lines.
pub fn trails(events: &[Event]) -> Vec<Trail> {
    let mut all: Vec<Trail> = Vec::new();
    for e in events.iter().filter(|e| !e.unit.is_empty()) {
        let i = all.iter().position(|t| t.key == e.unit).unwrap_or_else(|| {
            all.push(Trail::new(&e.unit));
            all.len() - 1
        });
        all[i].take(e);
    }
    all
}

/// What it took, in seconds.
#[derive(Debug, Default, PartialEq)]
pub struct Summary {
    /// With someone at work.
    pub working: f64,
    /// Stopped, or waiting for the user.
    pub waiting: f64,
    pub turns: u32,
    pub tokens: u64,
    pub backs: usize,
}

/// A stretch this long with nobody at work is not work.
const LONG_MS: i64 = 15_000;

pub fn summary(events: &[Event]) -> Summary {
    let mut busy: Vec<(&str, &str)> = Vec::new();
    let mut working = 0;
    for (i, e) in events.iter().enumerate() {
        let who = (e.unit.as_str(), e.role.as_str());
        match e.kind.as_str() {
            "begin" if !busy.contains(&who) => busy.push(who),
            "end" => busy.retain(|b| *b != who),
            "state" if !e.starts() => busy.clear(),
            _ => {}
        }
        let Some(next) = events.get(i + 1) else { break };
        let gap = (next.ms - e.ms).max(0);
        let nobody = busy.is_empty() || next.starts() || next.kind == "repo";
        if !(nobody && gap > LONG_MS) {
            working += gap;
        }
    }
    let all = events.first().zip(events.last()).map_or(0, |(a, b)| b.ms - a.ms);
    let trails = trails(events);
    let agents = || trails.iter().flat_map(|t| &t.actors).filter(|a| a.role != "forge");
    Summary {
        working: working as f64 / 1000.0,
        waiting: (all - working).max(0) as f64 / 1000.0,
        turns: agents().map(|a| a.turns).sum(),
        tokens: agents().map(|a| a.tokens).sum(),
        backs: trails.iter().map(|t| t.backs.len()).sum(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_798_027_200_000;
    fn at(s: i64, kind: &str) -> Event {
        let at = jiff::Timestamp::from_millisecond(T0 + s * 1000).unwrap().to_string();
        Event {
            at,
            unit: "u".into(),
            role: "code".into(),
            kind: kind.into(),
            ..Event::default()
        }
    }
    fn state(s: i64, state: &str) -> Event {
        Event {
            state: Some(state.into()),
            ..at(s, "state")
        }
    }
    fn step(s: i64, step: &str) -> Event {
        Event {
            step: Some(step.into()),
            ..at(s, "step")
        }
    }
    fn read(mut events: Vec<Event>) -> Vec<Event> {
        steady(&mut events);
        events
    }

    #[test]
    fn a_clock_that_jumps_ahead_and_comes_back_does_not_make_the_work_longer() {
        let events = read(vec![
            at(0, "begin"),
            at(1, "tool"),
            at(282, "tool"),
            at(3, "tool"),
            at(4, "end"),
        ]);
        let seconds: Vec<i64> = events.iter().map(|e| (e.ms - T0) / 1000).collect();
        assert_eq!(seconds, [0, 1, 3, 3, 4]);
        assert_eq!(summary(&events).working, 4.0);
    }

    #[test]
    fn the_hours_that_wait_for_the_user_are_not_work() {
        let events = read(vec![
            at(0, "begin"),
            at(100, "end"),
            state(101, "waiting"),
            state(7_301, "running"),
            at(7_302, "begin"),
            at(7_400, "end"),
        ]);
        let s = summary(&events);
        assert_eq!((s.waiting, s.turns), (7_200.0, 2));
    }

    #[test]
    fn the_hours_after_forge_ended_in_the_middle_of_a_turn_are_not_work() {
        let events = read(vec![
            state(0, "running"),
            step(1, "code"),
            at(2, "begin"),
            at(10, "tool"),
            state(28_810, "running"),
            step(28_811, "code"),
            at(28_812, "begin"),
            at(28_820, "end"),
        ]);
        let s = summary(&events);
        assert_eq!((s.working, s.waiting), (20.0, 28_800.0));
        let t = &trails(&events)[0];
        assert!(t.at("code").unwrap().seconds(Some(T0 + 28_820_000)) < 20.0);
        assert!(t.actors[0].seconds < 20.0);
    }

    #[test]
    fn the_hours_a_computer_slept_are_not_work() {
        let events = read(vec![state(0, "waiting"), at(28_800, "begin"), at(28_805, "end")]);
        let s = summary(&events);
        assert_eq!((s.working, s.waiting), (5.0, 28_800.0));
    }

    #[test]
    fn what_fails_goes_back_and_each_step_keeps_its_time() {
        let mut back = at(9, "back");
        back.text = "red".into();
        let mut again = step(9, "code");
        again.attempt = Some(2);
        let events = read(vec![
            state(0, "running"),
            step(0, "code"),
            at(1, "begin"),
            at(5, "end"),
            step(6, "checks"),
            back,
            again,
            at(10, "begin"),
        ]);
        let t = &trails(&events)[0];
        assert_eq!((t.step.as_deref(), t.attempt), (Some("code"), 2));
        assert_eq!(t.backs, [Some("checks".to_string())]);
        assert!(t.at("checks").unwrap().failed && !t.at("code").unwrap().failed);
        assert_eq!(t.at("code").unwrap().seconds(Some(T0 + 12_000)), 9.0);
        assert!(t.actors[0].active);
        // blocked, nobody goes on
        let mut events = events;
        events.push(state(12, "blocked"));
        let t = &trails(&read(events))[0];
        assert!(t.at("code").unwrap().failed && !t.actors[0].active);
    }
}
