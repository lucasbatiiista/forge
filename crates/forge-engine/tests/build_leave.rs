//! The engine ends in the middle of a construction, killed or told to leave, and another one goes on from the last step
//! written. Each engine is a process: this same program, told which part it plays.
#![cfg(unix)]

mod build_tools;
#[path = "build_tools/scene.rs"]
mod scene;

use std::{
    path::Path,
    process::{Child, Command},
    time::{Duration, Instant},
};

use forge_engine::{
    flow::{
        build::start_build,
        types::{BuildStep, State},
    },
    work,
};
use scene::*;
use serde_json::json;

const PART: &str = "FORGE_TEST_PART";
const ROOT: &str = "FORGE_TEST_ROOT";

fn engine(s: &Scene, part: &str) -> Child {
    let mut c = Command::new(std::env::current_exe().unwrap());
    c.args(["--exact", "an_engine", "--nocapture"]);
    c.env(PART, part).env(ROOT, &s.root).spawn().unwrap()
}
/// Not a test by itself: what the others start.
#[test]
fn an_engine() {
    let (Ok(part), Ok(root)) = (std::env::var(PART), std::env::var(ROOT)) else {
        return;
    };
    let s = Scene::at(Path::new(&root), true);
    s.run(|| {
        let r = s.planned_one();
        let started = start_build(&s.home, P, &r, &json!({ "commands": commands() }), &ui()).unwrap();
        if part == "leaves" {
            until(|| !s.roles().is_empty());
            let from = Instant::now();
            assert!(work::end_all(Duration::from_secs(5)));
            assert!(from.elapsed() < Duration::from_secs(3));
            assert!(!work::is_going());
        }
        started.wait();
    });
}

fn cut(name: &str, end: impl Fn(&Scene)) {
    scene(name, |s| {
        s.code();
        let before = s.mine();
        s.plays(json!({ "tests": [red()], "code": [{ "wait": true }, base(), sum()] }));
        let r = s.planned(&two());
        end(s);
        let i = s.intent(&r);
        assert_eq!(i.stage.state, State::Pending);
        assert!(!i.construction.unwrap().running);
        let u = s.unit(&r, "base");
        assert_eq!((u.step, u.attempt), (BuildStep::Code, 1));
        assert!(engine(s, "goes on").wait().unwrap().success());
        let c = s.intent(&r).construction.unwrap();
        assert_eq!((c.done, c.total, c.running), (2, 2, false));
        assert_eq!(s.unit(&r, "base").attempt, 1);
        assert_eq!(s.mine(), before);
    });
}
#[test]
fn killed_it_shows_as_stopped_and_goes_on() {
    cut("killed", |s| {
        let mut p = engine(s, "is killed");
        let from = Instant::now();
        while s.roles().is_empty() && from.elapsed().as_secs() < 15 {
            std::thread::sleep(Duration::from_millis(20));
        }
        p.kill().unwrap();
        p.wait().unwrap();
        assert_eq!(s.roles(), ["code"]);
    });
}
#[test]
fn told_to_leave_it_stops_soon_and_goes_on() {
    cut("leaves", |s| assert!(engine(s, "leaves").wait().unwrap().success()));
}
