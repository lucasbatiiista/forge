//! What the log of a construction says of how it went.

use serde::{Serialize, Serializer};

use super::types::{BuildRole, FlowEvent, FlowKind, State};
use crate::{clock, formats::from_f64};

fn millis(e: &FlowEvent) -> i64 {
    clock::parse(&e.at).unwrap_or(0)
}

/// The lines are in the order things happened, and the clock of the machine is not always: it can jump ahead and come back
/// (a virtual machine does). None is later than the one after it.
pub fn steady(mut events: Vec<FlowEvent>) -> Vec<FlowEvent> {
    let mut next = i64::MAX;
    for e in events.iter_mut().rev() {
        let Some(at) = clock::parse(&e.at) else { continue };
        if at <= next {
            next = at;
        } else if let Ok(at) = jiff::Timestamp::from_millisecond(next) {
            e.at = clock::iso_utc(at);
        }
    }
    events
}

/// Seconds as JavaScript writes them: 4, never 4.0.
fn short<S: Serializer>(n: &f64, s: S) -> Result<S::Ok, S::Error> {
    from_f64(*n).serialize(s)
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Summary {
    /// Seconds with someone at work.
    #[serde(serialize_with = "short")]
    pub working: f64,
    /// Seconds stopped, or waiting for the user.
    #[serde(serialize_with = "short")]
    pub waiting: f64,
    /// Of agents.
    pub turns: u64,
    pub tokens: u64,
    /// Times something failed and went back.
    pub backs: usize,
    pub checks: Checks,
    pub roles: Vec<RoleSum>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Checks {
    pub passed: usize,
    pub failed: usize,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct RoleSum {
    pub role: BuildRole,
    #[serde(serialize_with = "short")]
    pub seconds: f64,
    pub turns: u64,
    pub tokens: u64,
}

pub fn summary(events: &[FlowEvent]) -> Summary {
    let working = working(events);
    let span = events
        .first()
        .zip(events.last())
        .map_or(0, |(a, z)| millis(z) - millis(a));
    let roles = roles(events);
    let agents = || roles.iter().filter(|r| r.role != BuildRole::Forge);
    let checks = |ok: bool| {
        let of = |e: &&FlowEvent| e.kind == FlowKind::Check && (e.ok != Some(false)) == ok;
        events.iter().filter(of).count()
    };
    Summary {
        working,
        waiting: (span as f64 / 1000.0 - working).max(0.0),
        turns: agents().map(|r| r.turns).sum(),
        tokens: agents().map(|r| r.tokens).sum(),
        backs: events
            .iter()
            .filter(|e| e.kind == FlowKind::Back && !e.unit.is_empty())
            .count(),
        checks: Checks {
            passed: checks(true),
            failed: checks(false),
        },
        roles,
    }
}

/// Hours can go by with nobody at work, waiting for the user or stopped: a stretch like that is not work.
fn working(events: &[FlowEvent]) -> f64 {
    const LONG_MS: i64 = 15_000;
    let mut busy: Vec<(&str, BuildRole)> = Vec::new();
    let mut ms = 0;
    for (n, e) in events.iter().enumerate() {
        let who = (e.unit.as_str(), e.role);
        match e.kind {
            FlowKind::Begin if !busy.contains(&who) => busy.push(who),
            FlowKind::End => busy.retain(|w| *w != who),
            FlowKind::State if e.state != Some(State::Running) => busy.clear(),
            _ => {}
        }
        let Some(next) = events.get(n + 1) else { break };
        let gap = (millis(next) - millis(e)).max(0);
        let starts =
            next.kind == FlowKind::Repo || (next.kind == FlowKind::State && next.state == Some(State::Running));
        if !((busy.is_empty() || starts) && gap > LONG_MS) {
            ms += gap;
        }
    }
    ms as f64 / 1000.0
}

/// Someone at work on a unit, or who was.
struct Work<'a> {
    unit: &'a str,
    /// When it began, while it is at work.
    since: Option<i64>,
    sum: RoleSum,
}

fn roles(events: &[FlowEvent]) -> Vec<RoleSum> {
    let mut all: Vec<Work> = Vec::new();
    // each unit, and when something was last said of it
    let mut units: Vec<(&str, i64)> = Vec::new();
    for e in events.iter().filter(|e| !e.unit.is_empty()) {
        let at = millis(e);
        let unit = units.iter().position(|(u, _)| *u == e.unit).unwrap_or_else(|| {
            units.push((&e.unit, at));
            units.len() - 1
        });
        if let Some(state) = e.state.filter(|_| e.kind == FlowKind::State) {
            // it starts, or goes on after a stop or a crash, which leaves no line of its own: whoever was at work had ended
            let ended = if state == State::Running { units[unit].1 } else { at };
            for w in all.iter_mut().filter(|w| w.unit == e.unit) {
                w.sum.seconds += w.since.take().map_or(0.0, |since| (ended - since) as f64 / 1000.0);
            }
        }
        units[unit].1 = at;
        if !matches!(e.kind, FlowKind::Begin | FlowKind::End | FlowKind::Tool) {
            continue;
        }
        let who = all.iter().position(|w| w.unit == e.unit && w.sum.role == e.role);
        let who = who.unwrap_or_else(|| {
            all.push(Work {
                unit: &e.unit,
                since: None,
                sum: RoleSum {
                    role: e.role,
                    ..RoleSum::default()
                },
            });
            all.len() - 1
        });
        let w = &mut all[who];
        if e.kind == FlowKind::Begin {
            w.since = Some(at);
        } else if e.kind == FlowKind::End {
            let spent = w.since.take().map_or(0.0, |since| (at - since) as f64 / 1000.0);
            w.sum.seconds += e.seconds.unwrap_or(spent);
            w.sum.tokens += e.tokens.unwrap_or(0);
            w.sum.turns += 1;
        }
    }
    let mut out: Vec<RoleSum> = Vec::new();
    for (unit, _) in &units {
        for Work { sum, .. } in all.iter().filter(|w| w.unit == *unit) {
            match out.iter_mut().find(|r| r.role == sum.role) {
                Some(r) => {
                    r.seconds += sum.seconds;
                    r.turns += sum.turns;
                    r.tokens += sum.tokens;
                }
                None => out.push(sum.clone()),
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::types::FlowStep;

    const T0: i64 = 1_798_027_200_000;

    fn at(s: i64, kind: FlowKind) -> FlowEvent {
        FlowEvent {
            at: clock::iso_utc(jiff::Timestamp::from_millisecond(T0 + s * 1000).unwrap()),
            unit: "u".into(),
            role: BuildRole::Code,
            kind,
            ..FlowEvent::default()
        }
    }
    fn state(s: i64, state: State) -> FlowEvent {
        FlowEvent {
            state: Some(state),
            ..at(s, FlowKind::State)
        }
    }

    #[test]
    fn a_clock_that_jumps_ahead_and_comes_back_does_not_make_the_work_longer() {
        use FlowKind::{Begin, End, Tool};
        let events = steady(vec![at(0, Begin), at(1, Tool), at(282, Tool), at(3, Tool), at(4, End)]);
        let seconds: Vec<i64> = events.iter().map(|e| (millis(e) - T0) / 1000).collect();
        assert_eq!(seconds, [0, 1, 3, 3, 4]);
        assert_eq!(summary(&events).working, 4.0);
    }

    #[test]
    fn the_hours_with_nobody_at_work_are_not_work() {
        use FlowKind::{Begin, End, Step, Tool};
        let s = summary(&[
            at(0, Begin),
            at(100, End),
            state(101, State::Waiting),
            state(7_301, State::Running),
            at(7_302, Begin),
            at(7_400, End),
        ]);
        assert_eq!((s.waiting, s.turns), (7_200.0, 2));

        // Forge ended in the middle of a turn
        let step = |s| FlowEvent {
            step: Some(FlowStep::Code),
            ..at(s, Step)
        };
        let s = summary(&[
            state(0, State::Running),
            step(1),
            at(2, Begin),
            at(10, Tool),
            state(28_810, State::Running),
            step(28_811),
            at(28_812, Begin),
            at(28_820, End),
        ]);
        assert_eq!((s.working, s.waiting), (20.0, 28_800.0));
        assert_eq!(s.roles[0].seconds, 16.0);
        assert!(summary(&[]).roles.is_empty());
    }
}
