//! Two machines and the repository between them, all in temporary folders.
#![cfg(unix)]

use std::{
    collections::BTreeMap,
    fs,
    net::TcpListener,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{
        Arc, LazyLock,
        atomic::{AtomicU32, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use forge_engine::{
    actions::writing,
    error::Code,
    projects::{files::SYNC_MAX, project, tasks},
    sync::{self, Auto, Keep},
    system::{self, with_env},
};
use serde_json::json;

struct Box {
    root: PathBuf,
}
impl Drop for Box {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// A `git` that can do something before the real one: what $HOOK says. Made once, before any other program starts.
static GIT: LazyLock<PathBuf> = LazyLock::new(|| {
    let bin = Path::new(env!("CARGO_TARGET_TMPDIR")).join("sync-git");
    fs::create_dir_all(&bin).unwrap();
    let git = system::find_program("git").expect("git").display().to_string();
    let script = format!("#!/bin/sh\n[ -f \"$HOOK\" ] && . \"$HOOK\"\nexec {git} \"$@\"\n");
    fs::write(bin.join("git"), script).unwrap();
    fs::set_permissions(bin.join("git"), fs::Permissions::from_mode(0o755)).unwrap();
    bin
});

/// Without the git settings of whoever runs the tests.
fn boxed(test: impl FnOnce(&Box)) {
    static N: AtomicU32 = AtomicU32::new(0);
    let bin = GIT.display();
    let n = N.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!("forge-sync-{}-{n}", std::process::id()));
    let made = Box { root: root.clone() };
    fs::create_dir_all(&root).unwrap();
    let env = BTreeMap::from([
        ("PATH".into(), format!("{bin}:/usr/bin:/bin")),
        ("HOOK".into(), root.join("hook").display().to_string()),
        ("HOME".into(), root.display().to_string()),
        ("GIT_CONFIG_GLOBAL".into(), "/dev/null".into()),
        ("GIT_CONFIG_NOSYSTEM".into(), "1".into()),
        // Forge called from a hook of another repository
        ("GIT_DIR".into(), "/nowhere".into()),
    ]);
    with_env(Arc::new(env), || {
        made.git(&root, &["init", "-q", "--bare", "-b", "main", "remote.git"]);
        test(&made);
    });
}

impl Box {
    fn home(&self, name: &str) -> PathBuf {
        let home = self.root.join(name);
        fs::create_dir_all(home.join("local")).unwrap();
        fs::write(
            home.join("local/machine.toml"),
            format!("[machine]\nname = \"{name}\"\n"),
        )
        .unwrap();
        home
    }
    fn on(&self, name: &str) -> PathBuf {
        let home = self.home(name);
        sync::enable(&home, &self.remote()).unwrap();
        home
    }
    fn remote(&self) -> serde_json::Value {
        json!(self.root.join("remote.git"))
    }
    fn git(&self, at: &Path, args: &[&str]) -> String {
        let options = system::Options {
            cwd: Some(at),
            env: &[("GIT_DIR", None)],
            ..Default::default()
        };
        let ran = system::run("git", args, &options);
        assert!(ran.ok, "git {args:?}: {}", ran.why);
        ran.out
    }
    fn tracked(&self, at: &Path) -> Vec<String> {
        self.git(at, &["ls-files", "-z"]).split('\0').map(Into::into).collect()
    }
    fn commits(&self) -> String {
        self.git(&self.root.join("remote.git"), &["rev-list", "--all", "--count"])
    }
    /// What `git` does first: shell, with the arguments of the call.
    fn hook(&self, script: &str) {
        fs::write(
            self.root.join("hook"),
            script.replace("ROOT", &self.root.display().to_string()),
        )
        .unwrap();
    }
}

fn until(what: &str, is: impl Fn() -> bool) {
    let started = Instant::now();
    while !is() {
        assert!(started.elapsed() < Duration::from_secs(20), "never: {what}");
        thread::sleep(Duration::from_millis(5));
    }
}
fn write(home: &Path, path: &str, text: &str) {
    let file = home.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, text).unwrap();
}
fn text(home: &Path, path: &str) -> String {
    fs::read_to_string(home.join(path)).unwrap_or_default()
}

#[test]
fn each_project_goes_by_its_level() {
    boxed(|b| {
        let (one, two) = (b.on("one"), b.on("two"));
        for (id, level) in [("all", "full"), ("some", "index"), ("mine", "none")] {
            write(&one, &format!("projects/{id}/pulse.md"), "x");
            write(&one, &format!("projects/{id}/notes/a.md"), "x");
            write(&one, &format!("projects/{id}/config.yaml"), &format!("sync: {level}\n"));
        }
        let status = sync::run(&one, None).unwrap().status;
        assert!(status.enabled && status.last.unwrap().ok);
        assert_eq!((status.changes, status.ahead), (0, 0));
        sync::run(&two, None).unwrap();
        assert_eq!(text(&two, "projects/all/notes/a.md"), "x");
        assert_eq!(text(&two, "projects/some/pulse.md"), "x");
        for gone in ["projects/some/notes", "projects/mine"] {
            assert!(!two.join(gone).exists(), "{gone}");
        }
        assert!(b.tracked(&two).iter().all(|f| !f.starts_with("local/")));
        // a level that goes down stops being sent, and its files stay here
        write(&one, "projects/all/config.yaml", "sync: index\n");
        assert!(sync::run(&one, None).unwrap().sent);
        assert!(one.join("projects/all/notes/a.md").exists());
        assert!(!b.tracked(&one).contains(&"projects/all/notes/a.md".into()));
        assert!(b.tracked(&one).contains(&"projects/all/pulse.md".into()));
        // a renamed project keeps its own
        project::rename(&one, "mine", &json!("ours")).unwrap();
        assert!(text(&one, ".gitignore").contains("projects/ours/\n"));
        assert_eq!(sync::status(&one).unwrap().changes, 1);
    });
}

#[test]
fn what_one_writes_the_other_gets_and_nothing_new_makes_no_commit() {
    boxed(|b| {
        let (one, two) = (b.on("one"), b.on("two"));
        sync::run(&one, None).unwrap(); // the second one joined
        write(&one, "notes/ação.md", "one");
        write(&two, "notes/two.md", "two");
        assert_eq!(sync::status(&one).unwrap().changes, 1);
        let sent = sync::run(&one, None).unwrap();
        assert!(sent.sent && !sent.received && !sent.status.running);
        let both = sync::run(&two, None).unwrap();
        assert!(both.sent && both.received);
        assert!(sync::run(&one, None).unwrap().received);
        assert_eq!(
            (text(&one, "notes/two.md"), text(&two, "notes/ação.md")),
            ("two".into(), "one".into())
        );
        let commits = b.commits();
        for home in [&one, &two, &one] {
            let again = sync::run(home, None).unwrap();
            assert!(!again.sent && !again.received);
        }
        assert_eq!(b.commits(), commits);
    });
}

#[test]
fn a_conflict_loses_nothing_and_the_user_picks_a_side() {
    for (keep, kept) in [(Keep::Mine, "from two"), (Keep::Theirs, "from one")] {
        boxed(|b| {
            let one = b.home("one");
            write(&one, "notes/a, b.md", "first\n");
            sync::enable(&one, &b.remote()).unwrap();
            let two = b.on("two");
            write(&one, "notes/a, b.md", "from one\n");
            sync::run(&one, None).unwrap();
            write(&two, "notes/a, b.md", "from two\n");
            write(&two, "notes/other.md", "kept");
            let e = sync::run(&two, None).unwrap_err();
            assert_eq!((e.code, e.hint.as_deref()), (Code::Conflict, Some("notes/a, b.md")));
            assert_eq!(text(&two, "notes/a, b.md"), "from two\n");
            let status = sync::status(&two).unwrap();
            assert_eq!((status.changes, status.ahead), (0, 1));
            let last = status.last.unwrap();
            assert_eq!((last.ok, last.conflict), (false, vec!["notes/a, b.md".to_string()]));
            assert!(!Auto::new(&two).is_due());
            let done = sync::run(&two, Some(keep)).unwrap();
            assert!(done.received && done.status.last.unwrap().conflict.is_empty());
            assert_eq!(text(&two, "notes/a, b.md"), format!("{kept}\n"));
            sync::run(&one, None).unwrap();
            assert_eq!(text(&one, "notes/a, b.md"), format!("{kept}\n"));
            assert_eq!(text(&one, "notes/other.md"), "kept");
        });
    }
}

#[test]
fn turning_it_on_joins_what_the_remote_has_or_leaves_nothing_behind() {
    boxed(|b| {
        let one = b.home("one");
        write(&one, "notes/a.md", "one");
        sync::enable(&one, &b.remote()).unwrap();
        assert_eq!(sync::enable(&one, &b.remote()).unwrap_err().code, Code::Exists);
        assert!(one.join(".git").exists());
        let two = b.home("two");
        write(&two, "notes/b.md", "two");
        sync::enable(&two, &b.remote()).unwrap();
        assert_eq!(
            (text(&two, "notes/a.md"), text(&two, "notes/b.md")),
            ("one".into(), "two".into())
        );

        let three = b.home("three");
        write(&three, "notes/a.md", "three");
        let e = sync::enable(&three, &b.remote()).unwrap_err();
        assert_eq!((e.code, e.hint.as_deref()), (Code::Conflict, Some("notes/a.md")));
        for bad in [json!("/no/such/place"), json!("nothing")] {
            sync::enable(&three, &bad).unwrap_err();
        }
        assert_eq!(text(&three, "notes/a.md"), "three");
        assert!(!three.join(".git").exists() && !three.join(".gitignore").exists());
        assert!(!sync::status(&three).unwrap().enabled);
        assert_eq!(sync::run(&three, None).unwrap_err().message, "sync is not on");
    });
}

#[test]
fn a_file_too_big_for_git_stays_on_its_machine() {
    boxed(|b| {
        let one = b.home("one");
        write(&one, "projects/p/pulse.md", "x");
        let big = "x".repeat(SYNC_MAX as usize + 1);
        write(&one, "projects/p/files/big [1].glb", &big);
        write(&one, "projects/p/files/big 1.glb", "small");
        write(&one, "files/loose.glb", &big);
        sync::enable(&one, &b.remote()).unwrap();
        let two = b.on("two");
        fs::write(
            one.join(".git/info/exclude"),
            format!("mine\n{}after", text(&one, ".git/info/exclude")),
        )
        .unwrap();
        // one that grew stops being sent, without going away from the other machine's own copy of it
        write(&one, "files/grows.bin", "x");
        sync::run(&one, None).unwrap();
        write(&one, "files/grows.bin", &big);
        sync::run(&one, None).unwrap();
        sync::run(&two, None).unwrap();
        let sent: Vec<String> = b.tracked(&two).into_iter().filter(|f| f.contains("files/")).collect();
        assert_eq!(sent, ["projects/p/files/big 1.glb"]);
        assert_eq!(text(&one, "files/grows.bin").len(), big.len());
        let exclude = text(&one, ".git/info/exclude");
        assert!(exclude.starts_with("mine\n") && exclude.contains("/projects/p/files/big \\[1\\].glb\n"));
        assert!(exclude.contains("after\n") && exclude.matches("# forge: end").count() == 1);
        let commits = b.commits();
        for home in [&one, &two, &one, &two] {
            sync::run(home, None).unwrap();
        }
        assert_eq!(b.commits(), commits);
    });
}

#[test]
fn nobody_waits_for_the_network() {
    boxed(|b| {
        let (one, two) = (b.on("one"), b.on("two"));
        write(&two, "notes/two.md", "two");
        sync::run(&two, None).unwrap();
        // the network answers when the test lets it
        b.hook("for a in \"$@\"; do case $a in fetch|push) touch ROOT/at-$a; while [ ! -f ROOT/go-$a ]; do sleep 0.02; done;; esac; done");
        let mut auto = Auto::new(&one);
        let working = {
            let one = one.clone();
            system::spawn(move || sync::run(&one, None).unwrap())
        };
        let create = |title: &str| {
            let _turn = writing();
            tasks::create(&one, "_general", &json!({ "title": title })).unwrap();
        };
        until("the fetch", || b.root.join("at-fetch").exists());
        assert!(sync::is_running(&one) && !sync::wait_idle(&one, Duration::from_millis(20)));
        create("During the fetch");
        fs::write(b.root.join("go-fetch"), "").unwrap();
        until("the push", || b.root.join("at-push").exists());
        create("During the push");
        fs::write(b.root.join("go-push"), "").unwrap();
        let done = working.join().unwrap();
        assert!(done.sent && done.received);
        assert_eq!(done.status.changes, 2, "the last task, and the day's activity");
        // the first went, the second waits, and it is known to wait
        assert!(!auto.is_due());
        thread::sleep(Duration::from_millis(10_100));
        assert!(auto.is_due());
        sync::run(&two, None).unwrap();
        let has = |home: &Path, f: &str| home.join("tasks").join(f).exists();
        assert!(has(&two, "during-the-fetch.md") && !has(&two, "during-the-push.md"));
        sync::run(&one, None).unwrap();
        sync::run(&two, None).unwrap();
        assert!(has(&two, "during-the-push.md") && has(&one, "during-the-push.md"));
    });
}

#[test]
fn what_an_agent_writes_right_before_the_rebase_goes_too() {
    boxed(|b| {
        let one = b.home("one");
        write(&one, "projects/p/work/0001-a/intent.yaml", "a");
        sync::enable(&one, &b.remote()).unwrap();
        let two = b.on("two");
        write(&two, "notes/two.md", "two");
        sync::run(&two, None).unwrap();
        b.hook(
            "case \"$*\" in *rebase*) if [ ! -f ROOT/once ]; then touch ROOT/once; echo late > ROOT/one/projects/p/work/0001-a/intent.yaml; fi;; esac",
        );
        let done = sync::run(&one, None).unwrap();
        assert!(done.sent && done.received);
        assert_eq!(text(&one, "projects/p/work/0001-a/intent.yaml"), "late\n");
        sync::run(&two, None).unwrap();
        assert_eq!(text(&two, "projects/p/work/0001-a/intent.yaml"), "late\n");
    });
}

#[test]
fn without_the_network_the_commit_waits() {
    boxed(|b| {
        let (one, two) = (b.on("one"), b.on("two"));
        write(&one, "notes/a.md", "a");
        let (there, away) = (b.root.join("remote.git"), b.root.join("away.git"));
        fs::rename(&there, &away).unwrap();
        assert_eq!(sync::run(&one, None).unwrap_err().code, Code::Unavailable);
        let status = sync::status(&one).unwrap();
        assert_eq!((status.changes, status.ahead), (0, 1));
        let last = status.last.unwrap();
        assert!(!last.ok && last.message.is_some() && last.conflict.is_empty());
        fs::rename(&away, &there).unwrap();
        sync::run(&one, None).unwrap();
        sync::run(&two, None).unwrap();
        assert_eq!(text(&two, "notes/a.md"), "a");
    });
}

#[test]
fn an_engine_that_ended_in_the_middle_of_a_rebase() {
    boxed(|b| {
        let one = b.home("one");
        write(&one, "notes/a.md", "first");
        sync::enable(&one, &b.remote()).unwrap();
        let two = b.on("two");
        write(&one, "notes/a.md", "one");
        sync::run(&one, None).unwrap();
        write(&two, "notes/a.md", "two");
        sync::run(&two, None).unwrap_err();
        let env = system::Options {
            cwd: Some(&two),
            env: &[("GIT_DIR", None)],
            ..Default::default()
        };
        assert!(!system::run("git", &["rebase", "-q", "origin/main"], &env).ok);
        // while it is there, a sync changes nothing
        let halfway = text(&two, "notes/a.md");
        assert!(sync::run(&two, None).unwrap_err().message.contains("halfway"));
        assert_eq!(text(&two, "notes/a.md"), halfway);
        Auto::new(&two);
        assert_eq!(text(&two, "notes/a.md"), "two");
        sync::run(&two, Some(Keep::Mine)).unwrap();
        sync::run(&one, None).unwrap();
        assert_eq!(text(&one, "notes/a.md"), "two");
    });
}

#[test]
fn credentials_in_the_address_never_show() {
    boxed(|b| {
        // it takes the call and hangs up
        let nobody = TcpListener::bind("127.0.0.1:0").unwrap();
        let place = nobody.local_addr().unwrap();
        thread::spawn(move || nobody.incoming().for_each(drop));
        let secret = format!("https://user:secret@{place}/a.git");
        let one = b.on("one");
        b.git(&one, &["remote", "set-url", "origin", &secret]);
        let shown = format!("https://{place}/a.git");
        assert_eq!(sync::status(&one).unwrap().remote.unwrap(), shown);
        let e = sync::run(&one, None).unwrap_err();
        assert!(e.message.contains(&shown) && !e.message.contains("secret"), "{e}");
        assert!(!text(&one, "local/sync.json").contains("secret"));
        let e = sync::enable(&b.home("two"), &json!(secret)).unwrap_err();
        assert!(!e.message.contains("secret"), "{e}");
    });
}

#[test]
fn without_git_it_says_that_it_is_on() {
    boxed(|b| {
        let one = b.on("one");
        with_env(Arc::new(BTreeMap::from([("PATH".into(), "/nowhere".into())])), || {
            let status = sync::status(&one).unwrap();
            assert!(status.enabled && status.remote.is_none());
            assert_eq!(sync::run(&one, None).unwrap_err().code, Code::ToolMissing);
            assert!(!Auto::new(&one).is_due());
        });
    });
}

#[test]
fn preferences_that_are_refused() {
    boxed(|b| {
        let one = b.home("one");
        let no = |patch| sync::write_prefs(&one, &patch).unwrap_err().message;
        assert_eq!(no(json!({})), "nothing to update");
        assert_eq!(no(json!(null)), "nothing to update");
        assert_eq!(no(json!({ "auto": "yes" })), "auto must be a boolean");
        assert_eq!(
            no(json!({ "intervalMinutes": "5" })),
            "intervalMinutes must be a number"
        );
        assert_eq!(
            no(json!({ "auto": false, "intervalMinutes": 0 })),
            "interval must be between 1 and 120 minutes"
        );
        assert!(sync::prefs(&one).auto);
    });
}
