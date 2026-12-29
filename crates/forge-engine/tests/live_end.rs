//! The engine leaves with agents at work: it ends them, and what they were doing goes on later. Alone in its process, since
//! it ends everything there is.
#![cfg(unix)]

mod live_place;

use std::time::Duration;

use forge_engine::{
    flow::{live, terminal, types::LiveState},
    work,
};
use live_place::*;
use serde_json::json;

#[test]
fn the_agents_end_with_it() {
    with_place("end", |p| {
        let (r, deaf, t) = (&p.create(), &p.create(), &p.create());
        assert!(!work::is_going());
        p.start(r, json!({})).unwrap();
        p.rest(r);
        until("it rests", || !work::is_going());
        p.start(r, json!({ "message": "WAIT" })).unwrap();
        p.start(r, json!({ "message": "more" })).unwrap();
        p.start(deaf, json!({ "message": "DEAF" })).unwrap();
        p.program("engine", "#!/bin/sh\nexec sleep 60\n");
        terminal::start_terminal(&p.home, P, t, &json!({})).unwrap();
        until("both run", || p.calls().len() == 3);
        assert!(work::is_going());
        assert!(work::end_all(Duration::from_secs(10)));
        for call in p.calls() {
            until("it ended", || !is_alive(call.pid));
        }
        for r in [r, deaf] {
            assert_eq!(p.view(r).state, LiveState::Interrupted);
            assert!(live::saved_run(&p.home, P, r).unwrap().session.is_some());
            assert!(p.texts(r, "note").is_empty());
        }
        assert_eq!(p.calls().len(), 3);
        // the terminal gave its intent back
        let v = p.view(t);
        assert!(v.terminal.is_none() && v.chosen.as_deref() == Some("claude-code"));
    });
}
