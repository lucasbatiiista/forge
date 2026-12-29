//! The Home, computed when read (D179, D184): groups, order, signals and summary. The clock comes from outside.

use jiff::ZonedDateTime;
use serde::Serialize;
use serde_json::{Map, Value};

use super::{project::Raw, pulse::Status};
use crate::{
    clock::{self, days_between},
    config::Limits,
    text::collate,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Signal {
    Cooling { days: i64 },
    Overdue { days: i64 },
    DueSoon { days: i64 },
    InvalidPulse { reason: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct LastSession {
    pub at: String,
    pub source: &'static str,
    pub days: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    pub id: String,
    pub name: String,
    pub status: Status,
    pub headline: String,
    pub deadline: Option<String>,
    pub waiting_on: Option<String>,
    pub summary: String,
    pub summary_at: Option<String>,
    pub summary_machine: Option<String>,
    /// The agent that created it; none: the user.
    pub made_by: Option<String>,
    pub last_session: Option<LastSession>,
    pub signals: Vec<Signal>,
    pub contributions: Map<String, Value>,
    /// How its summary stands, for whoever shows it: `summary_run::in_list`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary_state: Option<super::summary_run::State>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Machine {
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub active: usize,
    pub over_wip: bool,
    pub due_soon: usize,
    pub cooling: usize,
    pub invalid: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct HomeData {
    pub machine: Machine,
    pub now: String,
    pub limits: Limits,
    pub summary: Summary,
    pub projects: Vec<ProjectView>,
    pub unavailable: Vec<&'static str>,
}

fn overdue(v: &ProjectView) -> i64 {
    v.signals
        .iter()
        .find_map(|s| {
            if let Signal::Overdue { days } = s {
                Some(*days)
            } else {
                None
            }
        })
        .unwrap_or(-1)
}
fn last(v: &ProjectView) -> i64 {
    v.last_session.as_ref().and_then(|s| clock::parse(&s.at)).unwrap_or(0)
}

/// `archived`: the Projects screen lists the archived ones too; the Home does not.
pub fn home(projects: &[Raw], machine: &str, now: &ZonedDateTime, limits: Limits, archived: bool) -> HomeData {
    let mut views: Vec<ProjectView> = Vec::new();
    for raw in projects {
        let p = &raw.pulse;
        let status = p.status.unwrap_or(Status::Active);
        if status == Status::Archived && !archived {
            continue;
        }
        let mut signals = Vec::new();
        if let Some(reason) = &p.invalid {
            signals.push(Signal::InvalidPulse { reason: reason.clone() });
        }
        let mut last_session = None;
        if let Some(updated) = &p.updated
            && let Some(at) = clock::parse(updated).and_then(clock::local)
        {
            let days = days_between(at.date(), now.date()).max(0);
            last_session = Some(LastSession {
                at: updated.clone(),
                source: "pulse",
                days,
            });
            if status == Status::Active && days >= limits.cooling_days {
                signals.push(Signal::Cooling { days });
            }
        }
        if let Some(deadline) = p
            .deadline
            .as_deref()
            .filter(|d| clock::is_day(d))
            .and_then(|d| d.parse().ok())
            && status != Status::Paused
            && status != Status::Archived
        {
            let left = days_between(now.date(), deadline);
            if left < 0 {
                signals.push(Signal::Overdue { days: -left });
            } else if left <= limits.deadline_horizon_days {
                signals.push(Signal::DueSoon { days: left });
            }
        }
        views.push(ProjectView {
            id: raw.id.clone(),
            name: p.name.clone().unwrap_or_else(|| raw.id.clone()),
            status,
            headline: p.headline.clone(),
            deadline: p.deadline.clone(),
            waiting_on: p.waiting_on.clone(),
            summary: p.summary.clone(),
            summary_at: p.summary_at.clone(),
            summary_machine: p.summary_machine.clone(),
            made_by: p.made_by.clone(),
            last_session,
            signals,
            contributions: Map::new(),
            summary_state: None,
        });
    }
    views.sort_by(|a, b| {
        let active = || {
            if a.status != Status::Active {
                return std::cmp::Ordering::Equal;
            }
            // the one without a deadline comes last
            let deadline = |v: &ProjectView| (v.deadline.is_none(), v.deadline.clone());
            overdue(b)
                .cmp(&overdue(a))
                .then_with(|| deadline(a).cmp(&deadline(b)))
                .then_with(|| last(b).cmp(&last(a)))
        };
        a.status
            .cmp(&b.status)
            .then_with(active)
            .then_with(|| collate(&a.name, &b.name))
    });
    let active = views.iter().filter(|v| v.status == Status::Active).count();
    let with = |is: fn(&Signal) -> bool| views.iter().filter(|v| v.signals.iter().any(is)).count();
    HomeData {
        machine: Machine {
            name: machine.to_string(),
        },
        now: clock::iso_local(now),
        limits,
        summary: Summary {
            active,
            over_wip: limits.wip_enabled && active as i64 > limits.wip_limit,
            due_soon: with(|s| matches!(s, Signal::DueSoon { .. } | Signal::Overdue { .. })),
            cooling: with(|s| matches!(s, Signal::Cooling { .. })),
            invalid: with(|s| matches!(s, Signal::InvalidPulse { .. })),
        },
        projects: views,
        // not faked (D190, D191)
        unavailable: vec!["unclosed-session", "flow", "memory", "library", "sync"],
    }
}
