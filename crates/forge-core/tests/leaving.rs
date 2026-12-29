//! The engine leaves when asked, also while an entry watches something, and the next one comes in.

use std::{
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use forge_protocol::{
    client,
    keeper::{Keeper, Way},
};
use serde_json::json;

#[test]
fn it_leaves_while_a_conversation_is_watched() {
    let place = tempfile::tempdir().unwrap();
    let home = place.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let mut engine = Command::new(env!("CARGO_BIN_EXE_forge-core"))
        .args(["serve", "--home"])
        .arg(&home)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let start = Instant::now();
        while forge_protocol::place::read(&home).is_none() {
            assert!(start.elapsed() < Duration::from_secs(10), "it did not start");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let entry = Keeper::new(Way::Home(home.clone()), "app", None)
            .client()
            .await
            .unwrap();
        entry
            .call("project.create", json!({ "name": "One", "description": "A project" }))
            .await
            .unwrap();
        entry
            .call(
                "project.save-settings",
                json!({ "project": "one", "folder": place.path() }),
            )
            .await
            .unwrap();
        let intent = entry
            .call("intent.create", json!({ "project": "one", "idea": "Something" }))
            .await
            .unwrap();
        let watched = json!({ "project": "one", "intent": intent["ref"] });
        let mut watching = entry.open("conversation.watch", watched, None).await;
        watching.next().await; // it is there
        assert!(client::leave(&home).await);
        let asked = Instant::now();
        while engine.try_wait().unwrap().is_none() {
            assert!(asked.elapsed() < Duration::from_secs(10), "it said it left, and stayed");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
}

/// Whoever deletes `local/` leaves the engine where no entry finds it: it ends, and does not touch what the next one made.
#[cfg(unix)]
#[test]
fn without_its_place_it_ends_and_leaves_the_next_one_alone() {
    let place = tempfile::tempdir().unwrap();
    let home = place.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let start = || {
        Command::new(env!("CARGO_BIN_EXE_forge-core"))
            .args(["serve", "--home"])
            .arg(&home)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap()
    };
    let wait = |what: &str, done: &mut dyn FnMut() -> bool| {
        let since = Instant::now();
        while !done() {
            assert!(since.elapsed() < Duration::from_secs(15), "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let found = |pid: u32| forge_protocol::place::read(&home).is_some_and(|p| p.pid == pid);
    let mut first = start();
    wait("the first starts", &mut || found(first.id()));
    std::fs::remove_dir_all(home.join("local")).unwrap();
    let mut second = start();
    wait("the second starts", &mut || found(second.id()));
    wait("the first ends", &mut || first.try_wait().unwrap().is_some());
    assert!(found(second.id()) && home.join("local/core.sock").exists());
    second.kill().unwrap();
    second.wait().unwrap();
}
