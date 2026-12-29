use std::path::Path;

use forge_engine::{
    error::Result,
    flow::review_settings,
    projects::{documents, settings, validity},
};
use serde_json::{Value, json};

pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    answer(home, op, a).transpose()
}

fn answer(home: &Path, op: &str, a: &Value) -> Result<Option<Value>> {
    let s = |i: usize| a[i].as_str().unwrap_or_default();
    let agents = ["claude-code", "codex"];
    Ok(Some(match op {
        "settings" => json!(settings::read(home, s(0))?),
        "settings.write" => json!(settings::write(home, s(0), &a[1], &agents)?),
        "repo.key" => json!(
            a.as_array()
                .into_iter()
                .flatten()
                .map(|r| settings::repo_key(r.as_str().unwrap_or_default()))
                .collect::<Vec<_>>()
        ),
        "repos.detect" => json!(settings::detect_repos(&a[0], s(1))?),
        "suggested" => {
            let list: Vec<(&str, &str)> = a[0]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| Some((r["name"].as_str()?, r["key"].as_str()?)))
                .collect();
            json!(documents::suggested_repo(&list).map(|(name, _)| name))
        }
        "ttl" => json!(validity::read(home)),
        "ttl.write" => json!(validity::write(home, &a[0])?),
        "review" => json!(review_settings::read(home)),
        "review.write" => json!(review_settings::write(home, &a[0], &agents)?),
        "review.of" => json!(review_settings::of_project(home, s(0))),
        _ => return Ok(None),
    }))
}
