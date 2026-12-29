//! The Home of the area the user is in, and what tells that something in it changed.

use std::{collections::HashMap, fs, path::Path};

use jiff::ZonedDateTime;

use super::{
    activity,
    areas::{self, ALL_AREAS, Area},
    compute::{self, HomeData, Summary},
    files, notes,
    project::{self, Raw},
    tasks,
};
use crate::{clock, config, disk, error::Result, flow::signature as flow};

/// A cheap signature of everything the Home reads, for the live updates.
pub fn signature(home: &Path) -> String {
    let mut parts = Vec::new();
    let date = |parts: &mut Vec<String>, name: &str, file: &Path| {
        if let Ok(meta) = fs::metadata(file) {
            parts.push(format!("{name}:{}", clock::mtime(&meta)));
        }
    };
    let scope = |parts: &mut Vec<String>, id: &str, root: &Path| {
        let all = [
            ("tasks", tasks::signature(root)),
            ("notes", notes::signature(root)),
            ("files", files::signature(root)),
            ("activity", activity::signature(root)),
        ];
        let changed = all.into_iter().filter(|(_, s)| !s.is_empty());
        parts.extend(changed.map(|(what, s)| format!("{id}/{what}:{s}")));
    };
    date(&mut parts, "machine", &config::machine_file(home));
    date(&mut parts, "config", &config::config_file(home));
    let dir = home.join("projects");
    for id in disk::names(&dir) {
        let root = dir.join(&id);
        for f in ["pulse.md", "image.webp", "project.yaml", "config.yaml"] {
            date(&mut parts, &format!("{id}/{f}"), &root.join(f));
        }
        scope(&mut parts, &id, &root);
        parts.push(format!("{id}/work:{}", flow::intents(&root)));
    }
    for id in areas::loose_ids(home) {
        if let Ok(root) = areas::scope_root(home, &id) {
            scope(&mut parts, &id, &root);
        }
    }
    parts.join("|")
}

/// The projects of the current area, or of all of them.
pub fn load(home: &Path, now: &ZonedDateTime) -> Result<HomeData> {
    let areas = areas::read(home);
    let current = areas::current(home, &areas);
    let mut list = project::list(home)?;
    list.retain(|p| current == ALL_AREAS || areas::of_project(home, &p.id, &areas) == current);
    Ok(by_area(home, &list, now, false, &areas, &current))
}

/// Each area has its own focus (limit of active projects, cooling, deadline horizon): every area's projects are computed
/// with its own limits, then joined. In one area, `limits` is that area's; across areas the limit is the sum of the areas
/// that have it on, and over it means that any area is over its own.
pub fn by_area(
    home: &Path,
    list: &[Raw],
    now: &ZonedDateTime,
    archived: bool,
    areas: &[Area],
    current: &str,
) -> HomeData {
    let machine = config::machine_name(home);
    let mut groups: HashMap<String, Vec<Raw>> = HashMap::new();
    for p in list {
        let area = areas::of_project(home, &p.id, areas);
        groups.entry(area).or_default().push(p.clone());
    }
    let one = areas.iter().find(|a| a.id == current);
    let limits = one.map_or_else(
        || {
            let on = areas.iter().filter(|a| a.focus.wip_enabled);
            let mut all = areas[0].focus;
            all.wip_limit = Some(on.clone().map(|a| a.focus.wip_limit).sum())
                .filter(|n| *n > 0)
                .unwrap_or(all.wip_limit);
            all.wip_enabled = on.count() > 0;
            let horizons = areas.iter().map(|a| a.focus.deadline_horizon_days);
            all.deadline_horizon_days = horizons.max().unwrap_or(all.deadline_horizon_days);
            all
        },
        |a| a.focus,
    );
    let parts: Vec<HomeData> = areas
        .iter()
        .filter_map(|a| Some(compute::home(groups.get(&a.id)?, &machine, now, a.focus, archived)))
        .collect();
    let sum = |of: fn(&Summary) -> usize| parts.iter().map(|p| of(&p.summary)).sum();
    let summary = Summary {
        active: sum(|s| s.active),
        over_wip: parts.iter().any(|p| p.summary.over_wip),
        due_soon: sum(|s| s.due_soon),
        cooling: sum(|s| s.cooling),
        invalid: sum(|s| s.invalid),
    };
    let rank: HashMap<&str, usize> = list.iter().enumerate().map(|(i, p)| (p.id.as_str(), i)).collect();
    let mut projects: Vec<_> = parts.into_iter().flat_map(|p| p.projects).collect();
    projects.sort_by_key(|p| rank.get(p.id.as_str()).copied());
    HomeData {
        summary,
        projects,
        ..compute::home(&[], &machine, now, limits, archived)
    }
}
