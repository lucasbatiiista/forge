//! A program in a pseudo-terminal, as the user would see it.

use std::{
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

use forge_engine::pty::{Pty, Size, Start, start};

struct Screen {
    pty: Arc<Pty>,
    text: Arc<Mutex<Vec<u8>>>,
    end: mpsc::Receiver<Option<i32>>,
}
/// A line for the system's shell.
fn open(unix: &str, windows: &str) -> Screen {
    let (program, args) = if cfg!(windows) {
        ("cmd", ["/d", "/c", windows])
    } else {
        ("sh", ["-c", unix, ""])
    };
    let text = Arc::new(Mutex::new(Vec::new()));
    let (to, (tell, end)) = (text.clone(), mpsc::channel());
    let how = Start {
        program,
        args: &args.map(String::from),
        cwd: &std::env::temp_dir(),
        env: &[("TERM", Some("xterm-256color")), ("SEEN", Some("yes")), ("HOME", None)],
        size: Size { cols: 91, rows: 21 },
    };
    let pty = start(
        &how,
        move |b| to.lock().unwrap().extend_from_slice(b),
        move |code| tell.send(code).unwrap(),
    );
    Screen {
        pty: pty.unwrap(),
        text,
        end,
    }
}
impl Screen {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.text.lock().unwrap()).into_owned()
    }
    fn until(&self, what: &str) {
        let from = Instant::now();
        while !self.text().contains(what) {
            assert!(
                from.elapsed() < Duration::from_secs(10),
                "no {what:?} in {:?}",
                self.text()
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    /// Once, and nothing comes after it.
    fn code(&self) -> Option<i32> {
        let code = self.end.recv_timeout(Duration::from_secs(15)).expect("an end");
        let size = self.text().len();
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(size, self.text().len());
        assert!(self.end.recv().is_err());
        code
    }
}

#[test]
fn says_what_it_writes_and_how_it_ended() {
    let s = open("echo \"hello $SEEN [$HOME]\"; exit 7", "echo hello %SEEN%& exit 7");
    assert_eq!(s.code(), Some(7));
    assert!(s.text().contains("hello yes"), "{:?}", s.text());
    s.pty.write(b"nobody\r");
    s.pty.resize(Size { cols: 50, rows: 50 });
    s.pty.end();
}

#[test]
fn takes_what_is_typed() {
    let s = open("read line; echo \"got $line\"", "set /p line=& call echo got %^line%");
    std::thread::sleep(Duration::from_millis(300));
    s.pty.write(b"hello there\r");
    s.until("got hello there");
    assert_eq!(s.code(), Some(0));
}

#[test]
fn the_last_of_a_long_output_is_not_lost() {
    let s = open(
        "i=0; while [ $i -lt 3000 ]; do echo line $i; i=$((i+1)); done; printf the-end",
        "(for /l %i in (1,1,500) do @echo line %i)& echo the-end",
    );
    assert_eq!(s.code(), Some(0));
    assert!(s.text().contains("the-end"));
}

#[test]
fn ending_it_ends_it() {
    let s = open("echo ready; sleep 30", "echo ready& ping -n 30 127.0.0.1 >nul");
    s.until("ready");
    let from = Instant::now();
    s.pty.end();
    s.pty.end();
    s.code();
    assert!(from.elapsed() < Duration::from_secs(8));
}

#[test]
fn a_program_that_is_not_there() {
    let size = Size { cols: 80, rows: 24 };
    let cwd = &std::env::temp_dir();
    let how = Start {
        program: "no-such-program",
        args: &[],
        cwd,
        env: &[],
        size,
    };
    let e = start(&how, |_| {}, |_| {}).err().unwrap();
    assert_eq!(e.code.as_str(), "tool-missing");
}

#[cfg(unix)]
mod unix {
    use super::*;

    fn alive(pid: u32) -> bool {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
        forge_engine::system::is_alive(pid) && !stat.contains(") Z ")
    }
    fn until_gone(pid: u32) {
        let from = Instant::now();
        while alive(pid) {
            assert!(from.elapsed() < Duration::from_secs(10), "{pid} goes on");
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    fn child(s: &Screen) -> u32 {
        s.until("child ");
        s.until("ready");
        let text = s.text();
        let at = text.split("child ").nth(1).unwrap();
        at.split_whitespace().next().unwrap().parse().unwrap()
    }

    #[test]
    fn sees_its_size_and_ctrl_c() {
        let s = open(
            "stty size; trap 'stty size' WINCH; trap 'echo stopped; exit 5' INT; echo ready; while :; do sleep 0.05; done",
            "",
        );
        s.until("ready");
        assert!(s.text().contains("21 91"));
        s.pty.resize(Size { cols: 120, rows: 33 });
        s.until("33 120");
        s.pty.write(b"\x03");
        s.until("stopped");
        assert_eq!(s.code(), Some(5));
    }

    #[test]
    fn what_it_started_ends_with_it() {
        let s = open("sleep 333 & echo child $!; echo ready; wait", "");
        let pid = child(&s);
        s.pty.end();
        assert_eq!(s.code(), None, "a signal ended it");
        until_gone(pid);
    }

    #[test]
    fn also_when_they_ignore_the_hang_up() {
        let s = open(
            "trap '' HUP; sleep 333 & echo child $!; echo ready; while :; do sleep 1; done",
            "",
        );
        let (pid, own) = (child(&s), s.pty.pid());
        let from = Instant::now();
        s.pty.end();
        assert_eq!(s.code(), None);
        assert!(from.elapsed() > Duration::from_millis(1500));
        until_gone(pid);
        until_gone(own);
    }

    #[test]
    fn what_goes_on_by_itself_does_not_hold_the_end() {
        let s = open("trap '' HUP; sleep 4 & echo child $!; echo ready; exit 0", "");
        let pid = child(&s);
        let from = Instant::now();
        assert_eq!(s.code(), Some(0));
        assert!(from.elapsed() < Duration::from_secs(2));
        assert!(alive(pid), "nobody asked to end it");
    }

    #[test]
    fn closing_types_nothing() {
        // an Enter of its own would accept whatever the program asks
        let file = std::env::temp_dir().join(format!("forge-pty-{}", std::process::id()));
        let line = format!(
            "trap '' HUP; echo ready; read x && echo \"[$x]\" > '{}'; sleep 0.2",
            file.display()
        );
        let s = open(&line, "");
        s.until("ready");
        s.pty.end();
        s.code();
        assert!(!file.exists());
    }

    #[test]
    fn a_long_paste_goes_whole() {
        let s = open("stty raw -echo; echo ready; head -c 200000 | wc -c", "");
        s.until("ready");
        s.pty.write(&vec![b'x'; 200_000]);
        s.until("200000");
        assert_eq!(s.code(), Some(0));
    }
}
