//! The log of a construction, which is what the page draws, and the commands Forge finds in a repo with two apps.
#![cfg(unix)]

mod build_tools;
#[path = "build_tools/scene.rs"]
mod scene;

use std::fs;

use forge_engine::flow::{
    checks::suggest,
    flow_state::summary,
    types::{BuildRole, CLOSING, FlowKind, State},
    units::flow_events,
};
use scene::*;
use serde_json::json;

#[test]
fn it_says_everything_that_happened_in_order() {
    scene("log", |s| {
        s.code();
        s.plays(json!({ "tests": [red()], "code": [{ "files": { "sum.txt": "1" } }, sum()] }));
        let r = s.planned(&json!([unit(json!({ "key": "base", "criteria": ["C1", "C2"] }))]));
        s.start(&r, &json!({ "commands": commands() }));
        let all = flow_events(&s.home, P, &r, 0, None);
        let of = |kind| all.iter().filter(move |e| e.kind == kind);
        assert_eq!(of(FlowKind::Back).count(), 1);
        // whoever began ended, and nobody is left at work
        assert_eq!(of(FlowKind::Begin).count(), of(FlowKind::End).count());
        let who: Vec<_> = of(FlowKind::Begin).map(|e| e.role).collect();
        let writers = who
            .iter()
            .filter(|r| matches!(r, BuildRole::Tests | BuildRole::Code))
            .count();
        assert_eq!(writers, 3);
        assert!(all.iter().any(|e| e.tool.as_deref() == Some("write")));
        let last = all.last().unwrap();
        assert_eq!((last.unit.as_str(), last.state), (CLOSING, Some(State::Waiting)));
        assert_eq!(flow_events(&s.home, P, &r, 5, None)[0].n, 5);
        assert!(
            flow_events(&s.home, P, &r, 0, Some("base"))
                .iter()
                .all(|e| e.unit == "base")
        );
        assert!(json!(summary(&all))["turns"].as_u64().unwrap() >= 6);
    });
}

#[test]
fn two_apps_in_one_repo_each_from_its_folder() {
    let root = std::env::temp_dir().join(format!("forge-two-{}", std::process::id()));
    let package =
        json!({ "scripts": { "test": "vitest run", "lint": "eslint ." }, "devDependencies": { "vitest": "1" } });
    build_tools::put(&root.join("web/package.json"), &package.to_string());
    build_tools::put(&root.join("web/package-lock.json"), "{}");
    build_tools::put(&root.join("api/Curso.Api.csproj"), "");
    let expected = json!({
        "prepare": "(cd api && dotnet restore) && (cd web && npm ci)",
        "test": "(cd api && dotnet test) && (cd web && npm run test)",
        "checks": ["(cd web && npm run lint)"],
    });
    assert_eq!(json!(suggest(&root)), expected);
    fs::remove_dir_all(root).unwrap();
}
