//! The agent's terminal inside the app, with a stand-in for what it runs.
#![cfg(unix)]

mod live_place;

use std::{
    fs,
    sync::{Arc, Mutex},
};

use forge_engine::flow::{
    agents, intents, live,
    terminal::{self, Watching, end_terminal_of, resize, start_terminal, stop, write},
    types::{LiveState, TerminalEvent},
};
use live_place::*;
use serde_json::{Value, json};

const ENGINE: &str = r#"#!/bin/sh
echo "agent $$ in $(pwd) home $FORGE_HOME size $(stty size) for $* as $TERM$CLAUDECODE"
trap 'echo interrupted' INT
trap 'echo size $(stty size)' WINCH
sleep 3333 &
echo "left $!"
while :; do
  read line || continue
  [ "$line" = bye ] && { echo leaving; kill %1; exit 7; }
  echo "got <$line>"
done
"#;

/// What a page has: the text so far, and what else it was told.
#[derive(Default)]
struct Seen {
    bytes: Vec<u8>,
    first: Option<bool>,
    events: Vec<TerminalEvent>,
}
struct Page {
    seen: Arc<Mutex<Seen>>,
    _watching: Watching,
}
impl Page {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.seen.lock().unwrap().bytes).into_owned()
    }
    fn sees(&self, what: &str) {
        until(what, || self.text().contains(what));
    }
    fn told(&self) -> Vec<TerminalEvent> {
        until("it is told", || !self.seen.lock().unwrap().events.is_empty());
        self.seen.lock().unwrap().events.clone()
    }
    fn number(&self, after: &str) -> u32 {
        self.sees(after);
        until("a whole line", || self.text().contains("left "));
        let text = self.text();
        let digits = text.split_once(after).unwrap().1;
        digits
            .split(|c: char| !c.is_ascii_digit())
            .next()
            .unwrap()
            .parse()
            .unwrap()
    }
}
fn open(p: &Place, r: &str, input: Value) -> Value {
    json!(start_terminal(&p.home, P, r, &input).unwrap())
}
fn page(p: &Place, id: &Value) -> Page {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let to = seen.clone();
    let watching = terminal::watch(&p.home, id, move |e| {
        let mut s = to.lock().unwrap();
        match e {
            TerminalEvent::All { data, first } => {
                s.bytes = data;
                s.first = Some(first);
            }
            TerminalEvent::Data { data } => s.bytes.extend(data),
            e => s.events.push(e),
        }
    });
    Page {
        seen,
        _watching: watching.unwrap(),
    }
}
fn with_engine(name: &str, f: impl FnOnce(&Place)) {
    with_place(name, |p| {
        p.program("engine", ENGINE);
        f(p);
    });
}

#[test]
fn takes_what_is_typed_and_is_there_for_a_page_that_comes_back() {
    with_engine("typed", |p| {
        let r = &p.create();
        let id = open(p, r, json!({ "agent": "claude-code", "cols": 91, "rows": 21 }));
        let a = page(p, &id);
        a.sees("size 21 91");
        a.sees(&format!("in {} home {}", p.root.display(), p.home.display()));
        a.sees(&format!(
            "continue {r} --project {P} --agent claude-code as xterm-256color\r\n"
        ));
        let v = p.view(r);
        assert_eq!(json!(v.terminal), id);
        assert!(v.can_terminal && v.chosen.as_deref() == Some("claude-code:terminal"));
        let typed = |text: &str| write(&p.home, &id, &json!(text)).unwrap();
        typed("olá, você\r");
        a.sees("got <olá, você>");
        resize(&p.home, &id, &json!(120), &json!(33)).unwrap();
        a.sees("size 33 120");
        typed("\u{3}");
        a.sees("interrupted");
        // opening again is the same one; the newest page shows it, from the start
        assert_eq!(open(p, r, json!({})), id);
        let b = page(p, &id);
        b.sees("interrupted");
        assert!(b.text().contains("got <olá, você>"));
        assert_eq!(a.told(), [TerminalEvent::Taken]);
        // only the first page answers what the agent asked when it started
        assert_eq!(
            (a.seen.lock().unwrap().first, b.seen.lock().unwrap().first),
            (Some(true), Some(false))
        );
        // nobody watching: it goes on
        drop(b);
        typed("alone\r");
        let c = page(p, &id);
        c.sees("got <alone>");
        typed("bye\r");
        let end = TerminalEvent::End {
            code: Some(7),
            stopped: false,
        };
        assert_eq!(c.told(), [end]);
        let v = p.view(r);
        assert!(v.terminal.is_none() && v.chosen.as_deref() == Some("claude-code"));
    });
}

#[test]
fn ending_it_leaves_nothing_running() {
    with_engine("ending", |p| {
        let r = &p.create();
        let id = open(p, r, json!({}));
        let a = page(p, &id);
        let all = [a.number("agent "), a.number("left ")];
        assert!(all.iter().all(|pid| is_alive(*pid)));
        stop(&p.home, &id).unwrap();
        assert!(matches!(a.told()[0], TerminalEvent::End { stopped: true, .. }));
        until("all end", || !all.iter().any(|pid| is_alive(*pid)));
        assert_eq!(write(&p.home, &id, &json!("x")).unwrap_err().code.as_str(), "not-found");
    });
}

#[test]
fn it_and_the_chat_never_work_at_the_same_time_and_canceling_ends_it() {
    with_engine("both", |p| {
        let r = &p.create();
        let refused = |why: &str| {
            let e = start_terminal(&p.home, P, r, &json!({})).unwrap_err();
            assert!(e.message.contains(why), "{e}");
        };
        p.start(r, json!({ "message": "WAIT" })).unwrap();
        refused("stop it first");
        live::stop_live(&p.home, P, r).unwrap();
        assert_eq!(p.rest(r).state, LiveState::Stopped);
        let id = open(p, r, json!({}));
        let e = p.start(r, json!({})).unwrap_err();
        assert!(e.message.contains("in the terminal of this page"), "{e}");
        // the chat takes it back
        live::choose_for(&p.home, P, r, &json!("claude-code")).unwrap();
        let v = p.view(r);
        assert!(v.terminal.is_none() && v.chosen.as_deref() == Some("claude-code"));
        let again = open(p, r, json!({}));
        assert_ne!(again, id);
        let a = page(p, &again);
        let pid = a.number("agent ");
        intents::cancel_intent(&p.home, P, r, &ui()).unwrap();
        end_terminal_of(&p.home, P, r); // what the action does
        until("it ends", || !is_alive(pid));
        refused("canceled");
    });
}

#[test]
fn many_entries_open_one() {
    with_engine("one", |p| {
        let r = &p.create();
        let ids = Mutex::new(Vec::new());
        std::thread::scope(|s| {
            for _ in 0..6 {
                s.spawn(|| {
                    let id = forge_engine::system::with_env(p.env.clone(), || open(p, r, json!({})));
                    ids.lock().unwrap().push(id);
                });
            }
        });
        let ids = ids.into_inner().unwrap();
        assert!(ids.iter().all(|id| *id == ids[0]), "{ids:?}");
        assert_eq!(p.view(r).chosen.as_deref(), Some("claude-code:terminal"));
    });
}

#[test]
fn one_that_ends_at_once_or_does_not_start_gives_the_intent_back() {
    with_place("at-once", |p| {
        let r = &p.create();
        p.program("engine", "#!/bin/sh\nexit 3\n");
        open(p, r, json!({}));
        until("it is over", || p.view(r).terminal.is_none());
        until("the chat has it", || p.view(r).chosen.as_deref() == Some("claude-code"));
        fs::remove_file(p.root.join("bin/engine")).unwrap();
        let _ = start_terminal(&p.home, P, r, &json!({}));
        until("it is over", || {
            p.view(r).terminal.is_none() && !forge_engine::work::is_going()
        });
        p.start(r, json!({})).unwrap();
        p.rest(r);
    });
}

#[test]
fn a_window_of_its_own_takes_its_place() {
    with_engine("window", |p| {
        let r = &p.create();
        open(p, r, json!({}));
        let launcher = "[launcher]\ndefault = \"custom\"\ncommand = \"touch {cwd}/opened-{intent}\"\n";
        let file = p.home.join("local/machine.toml");
        fs::write(&file, fs::read_to_string(&file).unwrap() + launcher).unwrap();
        let opened = agents::open_agent(&p.home, P, r, &json!("claude-code")).unwrap();
        assert!(opened.opened && opened.command.contains(&format!("continue {r} --project {P}")));
        assert!(p.root.join(format!("opened-{}", &r[..4])).exists());
        assert!(p.view(r).terminal.is_none());
        until("it ended", || !forge_engine::work::is_going());
        assert_eq!(p.view(r).chosen.as_deref(), Some("claude-code:terminal"));
    });
}

#[test]
fn only_who_has_its_id_uses_it_and_up_to_some_at_once() {
    with_engine("many", |p| {
        let all: Vec<String> = (0..5).map(|_| p.create()).collect();
        let id = open(p, &all[0], json!({}));
        for guess in [json!("guess"), Value::Null, json!(7)] {
            assert!(write(&p.home, &guess, &json!("x")).is_err() && stop(&p.home, &guess).is_err());
            assert!(resize(&p.home, &guess, &json!(1), &json!(1)).is_err());
            assert!(terminal::watch(&p.home, &guess, |_| {}).is_err());
        }
        assert!(write(&p.home, &id, &json!(5)).is_err());
        assert!(write(&p.home, &id, &json!("x".repeat(200_001))).is_err());
        assert!(write(&p.root, &id, &json!("x")).is_err()); // of another home
        let size = resize(&p.home, &id, &json!(3), &json!("x")).unwrap();
        assert_eq!((size.cols, size.rows), (20, 28));
        for r in &all[1..4] {
            open(p, r, json!({}));
        }
        let e = start_terminal(&p.home, P, &all[4], &json!({})).unwrap_err();
        assert!(e.message.contains("already open"), "{e}");
        assert_eq!(json!(p.view(&all[0]).terminal), id);
    });
}
