//! Issues: where the user's tokens may go.
#![cfg(unix)]

use std::{env, fs, os::unix::fs::PermissionsExt, process, sync::Arc};

use forge_engine::{
    flow::{intents::start_intent, types::Actor},
    projects::{project, settings},
    system,
};
use serde_json::json;

#[test]
fn tokens_from_the_environment_do_not_go_to_a_server_the_project_does_not_know() {
    let home = env::temp_dir().join(format!("forge-flow-issues-{}", process::id()));
    let _ = fs::remove_dir_all(&home);
    let bin = home.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let script = "#!/bin/sh\necho \"$GH_ENTERPRISE_TOKEN\" >> \"${0%/*}/tokens\"\n\
        echo '{\"url\":\"https://x/a/b/issues/12\",\"title\":\"T\",\"state\":\"OPEN\",\"comments\":[]}'\n";
    fs::write(bin.join("gh"), script).unwrap();
    fs::set_permissions(bin.join("gh"), fs::Permissions::from_mode(0o755)).unwrap();
    project::create(&home, &json!({ "id": "one", "name": "One" })).unwrap();
    settings::write(&home, "one", &json!({ "folder": bin }), &[]).unwrap();

    let mut vars = (*system::env()).clone();
    vars.insert("PATH".into(), bin.display().to_string());
    vars.insert("GH_ENTERPRISE_TOKEN".into(), "secret".into());
    system::with_env(Arc::new(vars), || {
        let start = |link: &str| start_intent(&home, "one", &json!({ "issue": link }), &Actor::new("ui")).unwrap();
        let sent = || fs::read_to_string(bin.join("tokens")).unwrap();
        start("https://github.stranger.dev/a/b/issues/12");
        assert_eq!(sent().trim(), "");
        let repos = json!({ "repos": [{ "name": "x", "remote": "https://github.acme.dev/a/b" }] });
        settings::write(&home, "one", &repos, &[]).unwrap();
        start("https://github.acme.dev/a/b/issues/12");
        assert_eq!(sent().trim(), "secret");
    });
    fs::remove_dir_all(home).unwrap();
}
