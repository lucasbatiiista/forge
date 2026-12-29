//! The screen in a real terminal: what it does there, and that it gives it back as it was.
#![cfg(unix)]

mod common;

use std::{
    fs,
    io::{Read, Write},
    os::unix::fs::PermissionsExt,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use common::{Home, two::Two};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};

struct Screen {
    master: Box<dyn MasterPty + Send>,
    keys: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    said: Arc<Mutex<Vec<u8>>>,
    /// How the terminal was: echo, and lines edited by the system.
    before: (bool, bool),
}

const SIZE: PtySize = PtySize {
    rows: 30,
    cols: 100,
    pixel_width: 0,
    pixel_height: 0,
};

impl Screen {
    fn open(home: &Home, more: &[(&str, &str)]) -> Self {
        let pair = native_pty_system().openpty(SIZE).expect("a terminal");
        let before = modes(&*pair.master);
        let mut command = CommandBuilder::new(env!("CARGO_BIN_EXE_forge"));
        for (name, value) in home.environment() {
            command.env(name, value);
        }
        command.env("TERM", "xterm-256color");
        command.cwd(home.path()); // else it is HOME, which is not there
        command.env("FORGE_IDLE_MS", "3000"); // the screen itself keeps it running
        for (name, value) in more {
            command.env(name, value);
        }
        let child = pair.slave.spawn_command(command).expect("forge");
        drop(pair.slave);
        let said = Arc::new(Mutex::new(Vec::new()));
        let (mut from, to) = (pair.master.try_clone_reader().expect("a reader"), said.clone());
        std::thread::spawn(move || {
            let mut piece = [0; 4096];
            while let Ok(n) = from.read(&mut piece) {
                if n == 0 {
                    return;
                }
                to.lock().unwrap().extend(&piece[..n]);
            }
        });
        let keys = pair.master.take_writer().expect("a writer");
        let mut screen = Self {
            master: pair.master,
            keys,
            child,
            said,
            before,
        };
        screen.sees("Acme Portal");
        screen
    }
    fn press(&mut self, keys: &str) {
        self.keys.write_all(keys.as_bytes()).expect("written");
        self.keys.flush().expect("written");
    }
    fn all(&self) -> String {
        String::from_utf8_lossy(&self.said.lock().unwrap()).into_owned()
    }
    /// Waits until this is written, from here on.
    fn sees(&mut self, text: &str) {
        let start = Instant::now();
        while !self.all().contains(text) {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "never {text}: {:?}",
                self.all()
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        self.said.lock().unwrap().clear();
    }
    fn pid(&self) -> i32 {
        self.child.process_id().expect("a pid") as i32
    }
    fn signal(&self, signal: i32) {
        // SAFETY: a signal to the program this test started
        unsafe { libc::kill(self.pid(), signal) };
    }
    fn state(&self) -> char {
        let pid = self.pid().to_string();
        let said = std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", &pid])
            .output();
        let said = String::from_utf8(said.expect("ps").stdout).unwrap_or_default();
        said.trim_start().chars().next().unwrap_or('?')
    }
    /// Everything it changed is as before.
    fn is_given_back(&self) {
        until("the terminal back", || modes(&*self.master) == self.before);
        let all = self.all();
        for off in ["\x1b[?1049l", "\x1b[?2004l", "\x1b[?1000l", "\x1b[?1006l", "\x1b[?25h"] {
            assert!(all.contains(off), "{off:?} is not in {all:?}");
        }
    }
    fn ends(&mut self) -> u32 {
        let start = Instant::now();
        loop {
            if let Some(status) = self.child.try_wait().expect("a status") {
                return status.exit_code();
            }
            assert!(start.elapsed() < Duration::from_secs(10), "it goes on: {}", self.all());
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn modes(master: &dyn MasterPty) -> (bool, bool) {
    let fd = master.as_raw_fd().expect("a descriptor");
    // SAFETY: tcgetattr fills the struct of a descriptor that is open
    let flags = unsafe {
        let mut t: libc::termios = std::mem::zeroed();
        assert_eq!(libc::tcgetattr(fd, &mut t), 0);
        t.c_lflag
    };
    (flags & libc::ECHO != 0, flags & libc::ICANON != 0)
}

fn until(what: &str, is: impl Fn() -> bool) {
    let start = Instant::now();
    while !is() {
        assert!(start.elapsed() < Duration::from_secs(8), "never: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn has(dir: &Path, text: &str) -> bool {
    fs::read_dir(dir).into_iter().flatten().flatten().any(|e| {
        let path = e.path();
        if path.is_dir() {
            has(&path, text)
        } else {
            fs::read_to_string(&path).is_ok_and(|t| t.contains(text))
        }
    })
}

#[test]
fn a_task_is_created_and_the_terminal_given_back() {
    let home = Home::demo();
    let mut s = Screen::open(&home, &[]);
    assert_eq!(modes(&*s.master), (false, false));
    s.press("3n");
    s.sees("New task");
    // a paste is text, not keys
    s.press("\x1b[200~Ação q\x1b[201~\x13");
    s.sees("Created");
    assert!(has(&home.path().join("projects"), "Ação q"));
    s.press("q");
    assert_eq!(s.ends(), 0);
    s.is_given_back();
}

#[test]
fn a_signal_gives_the_terminal_back() {
    let home = Home::demo();
    for signal in [libc::SIGTERM, libc::SIGHUP] {
        let mut s = Screen::open(&home, &[]);
        s.signal(signal);
        assert_eq!(s.ends(), 128 + signal as u32);
        s.is_given_back();
    }
}

#[test]
fn it_stops_and_goes_on() {
    let home = Home::demo();
    let mut s = Screen::open(&home, &[]);
    s.press("\x1a");
    until("stopped", || s.state() == 'T');
    s.is_given_back();
    s.said.lock().unwrap().clear();
    s.signal(libc::SIGCONT);
    s.sees("Acme Portal");
    assert_eq!(modes(&*s.master), (false, false));
    s.press("2");
    s.sees("Projects");
    s.press("\x03");
    assert_eq!(s.ends(), 0);
    s.is_given_back();
}

#[test]
fn the_editor_of_the_user_writes_a_note() {
    let home = Home::demo();
    let editor = home.path().join("my editor");
    fs::write(
        &editor,
        "#!/bin/sh\necho ready\nread line\nprintf %s \"$line\" >> \"$1\"\n",
    )
    .unwrap();
    fs::set_permissions(&editor, fs::Permissions::from_mode(0o755)).unwrap();
    let mut s = Screen::open(&home, &[("VISUAL", &editor.to_string_lossy())]);
    s.press("5n");
    s.sees("New note");
    s.press("Outside\x13");
    s.sees("saved");
    s.press("\x05");
    s.sees("ready");
    s.press("from-outside\n"); // the keys are all the editor's
    until("drawn again", || s.all().contains("not saved"));
    s.sees("mfrom-outside"); // where the text is
    s.press("\x13");
    until("the file", || has(&home.path().join("projects"), "from-outside"));
    s.press("\x1b");
}

#[test]
fn it_follows_the_size_of_the_terminal() {
    let home = Home::demo();
    let mut s = Screen::open(&home, &[]);
    for (cols, rows) in [(60, 18), (30, 5), (120, 40)] {
        s.master.resize(PtySize { rows, cols, ..SIZE }).expect("resized");
        s.sees(if cols < 40 { "larger" } else { "Portal" });
    }
    s.press("q");
    assert_eq!(s.ends(), 0);
    s.is_given_back();
}

#[test]
fn it_finds_the_engine_again() {
    let home = Home::demo();
    let mut s = Screen::open(&home, &[]);
    let place = forge_protocol::place::read(home.path()).expect("the engine");
    // SAFETY: the engine of this test's home
    unsafe { libc::kill(place.pid as i32, libc::SIGKILL) };
    s.sees("engine stopped");
    // it is there again, and tells what changes
    until("another engine", || {
        forge_protocol::place::read(home.path()).is_some_and(|p| p.pid != place.pid)
    });
    std::thread::sleep(Duration::from_millis(500));
    home.data(&[
        "task",
        "create",
        "acme-portal",
        "--title",
        "Elsewhere",
        "--column",
        "doing",
    ]);
    s.sees("Elsewhere");
    s.press("q");
    assert_eq!(s.ends(), 0);
}

#[cfg(target_os = "linux")]
#[test]
fn nothing_is_done_while_nothing_happens() {
    let home = Home::demo();
    let s = Screen::open(&home, &[]);
    std::thread::sleep(Duration::from_millis(1500));
    let used = || {
        let stat = fs::read_to_string(format!("/proc/{}/stat", s.pid())).unwrap();
        let after = stat.rsplit(") ").next().unwrap().to_string();
        let n = |i: usize| after.split(' ').nth(i).unwrap().parse::<u64>().unwrap();
        n(11) + n(12)
    };
    s.said.lock().unwrap().clear();
    let before = used();
    std::thread::sleep(Duration::from_secs(3));
    assert!(used() - before <= 1, "{} ticks", used() - before);
    assert_eq!(s.all(), "", "it draws with nothing new");
}

#[test]
fn it_goes_to_another_machine_and_comes_back() {
    let two = Two::new();
    two.data(&["machines", "add", "box", "--name", "Desk"]);
    two.data(&[
        "--machine",
        "desk",
        "project",
        "create",
        "--name",
        "Loja",
        "--description",
        "Uma",
    ]);
    let home = Home::demo();
    let reached = two.reached();
    let reached: Vec<(&str, &str)> = reached.iter().map(|(n, v)| (*n, v.as_str())).collect();
    let mut s = Screen::open(&home, &reached);
    s.press("@");
    s.sees("Desk");
    s.press("\x1b[B\r");
    s.sees("Loja");
    s.press("3n");
    s.sees("New task");
    s.press("\x1b[200~De longe\x1b[201~\x13");
    s.sees("Created");
    assert!(has(&two.home_there().join("projects"), "De longe"));
    s.press("1@");
    s.sees("Desk");
    s.press("\x1b[A\r");
    s.sees("Acme Portal");
    s.press("q");
    assert_eq!(s.ends(), 0);
    s.is_given_back();
}
