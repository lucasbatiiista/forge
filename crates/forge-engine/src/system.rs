//! The programs of the user's machine that Forge runs, and where systems differ. The engine serves many entries at once, so
//! what a program sees is the environment of the entry that asked, never the engine's own: it is found, and signed in, as in
//! the user's own terminal.

use std::{
    cell::RefCell,
    collections::BTreeMap,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, LazyLock, Mutex, PoisonError},
    thread,
    time::{Duration, Instant},
};

use crate::maker;

pub type Env = Arc<BTreeMap<String, String>>;

static OWN: LazyLock<Env> = LazyLock::new(|| {
    let text = |s: std::ffi::OsString| s.into_string().ok();
    Arc::new(
        std::env::vars_os()
            .filter_map(|(k, v)| Some((text(k)?, text(v)?)))
            .collect(),
    )
});
thread_local! {
    static ENV: RefCell<Env> = RefCell::new(OWN.clone());
}

/// Runs something with the environment of whoever asked for it.
pub fn with_env<T>(env: Env, run: impl FnOnce() -> T) -> T {
    struct Restore(Env);
    impl Drop for Restore {
        fn drop(&mut self) {
            ENV.set(self.0.clone());
        }
    }
    let _restore = Restore(ENV.replace(env));
    run()
}
pub fn env() -> Env {
    ENV.with_borrow(Clone::clone)
}
/// A variable of that environment; on Windows whatever its case.
pub fn var(name: &str) -> Option<String> {
    let env = env();
    if cfg!(windows) {
        let found = env.iter().find(|(k, _)| k.eq_ignore_ascii_case(name));
        let added = ADDED.lock().unwrap_or_else(PoisonError::into_inner);
        return found.map(|(k, v)| match added.as_deref() {
            Some(added) if k.eq_ignore_ascii_case("PATH") => format!("{v};{added}"),
            _ => v.clone(),
        });
    }
    env.get(name).cloned()
}

/// On Windows a program that runs does not see what an installer adds to the PATH: it is read again here, so that a tool
/// installed now works without closing Forge.
static ADDED: Mutex<Option<String>> = Mutex::new(None);
pub fn look_again() {
    if !cfg!(windows) {
        return;
    }
    let script = "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')";
    // by its place: the PATH is what may be wrong
    let root = var("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let shell = format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe");
    let options = Options {
        timeout: Some(Duration::from_secs(10)),
        ..Options::default()
    };
    let ran = run(&shell, &["-NoProfile", "-NonInteractive", "-Command", script], &options);
    let now = ran.out.trim();
    if ran.ok && !now.is_empty() {
        *ADDED.lock().unwrap_or_else(PoisonError::into_inner) = Some(now.into());
    }
}

/// A thread that goes on for the same agent and with the same environment. Never `std::thread::spawn` in the engine: what
/// it creates would lose its author.
pub fn spawn<T: Send + 'static>(run: impl FnOnce() -> T + Send + 'static) -> thread::JoinHandle<T> {
    let (agent, env) = (maker::agent_now(), env());
    thread::spawn(move || maker::as_agent(agent.as_deref(), || with_env(env, run)))
}

/// Where a program is, by the PATH of the entry.
pub fn find_program(name: &str) -> Option<PathBuf> {
    let path = var("PATH")?;
    let endings = if cfg!(windows) {
        var("PATHEXT").unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".into())
    } else {
        String::new()
    };
    let names: Vec<String> = if cfg!(windows) && Path::new(name).extension().is_none() {
        endings
            .split(';')
            .filter(|e| !e.is_empty())
            .map(|e| format!("{name}{e}"))
            .collect()
    } else {
        vec![name.to_string()]
    };
    if Path::new(name).components().count() > 1 {
        return is_program(Path::new(name)).then(|| name.into());
    }
    std::env::split_paths(&path)
        .flat_map(|dir| names.iter().map(move |n| dir.join(n)).collect::<Vec<_>>())
        .find(|p| is_program(p))
}
pub fn has_program(name: &str) -> bool {
    find_program(name).is_some()
}
fn is_program(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    path.is_file()
}

/// A program with the entry's environment, in a process group of its own so that `end_tree` reaches what it starts; no
/// window on Windows. The caller sets its folder, its pipes and more variables. One that is not installed fails on `spawn`.
pub fn command(name: &str) -> Command {
    let mut c = Command::new(find_program(name).unwrap_or_else(|| name.into()));
    c.env_clear().envs(env().iter());
    #[cfg(windows)]
    if let Some(path) = var("PATH") {
        c.env("PATH", path);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

/// Ends a program started with `command`, and what it started. `gently`: it may close by itself (SIGTERM); Windows has
/// nothing alike.
pub fn end_tree(pid: u32, gently: bool) {
    #[cfg(unix)]
    {
        // SAFETY: only sends a signal; a negative pid is the group `command` made
        unsafe {
            let signal = if gently { libc::SIGTERM } else { libc::SIGKILL };
            if libc::kill(-(pid as i32), signal) != 0 {
                libc::kill(pid as i32, signal);
            }
        }
    }
    #[cfg(windows)]
    {
        let _ = gently;
        let mut c = command("taskkill");
        c.args(["/T", "/F", "/PID", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let _ = c.status();
    }
}

/// Whether a process of this machine runs.
pub fn is_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // SAFETY: signal 0 only asks
        let found = unsafe { libc::kill(pid as i32, 0) } == 0;
        found || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(windows)]
    {
        let out = run(
            "tasklist",
            &["/NH", "/FO", "CSV", "/FI", &format!("PID eq {pid}")],
            &Options::default(),
        );
        out.out.contains(&format!("\"{pid}\""))
    }
}

#[derive(Default)]
pub struct Options<'a> {
    pub cwd: Option<&'a Path>,
    /// Beside the entry's; none takes the variable out.
    pub env: &'a [(&'a str, Option<&'a str>)],
    pub input: Option<&'a [u8]>,
    pub timeout: Option<Duration>,
}

#[derive(Debug, Clone, Default)]
pub struct Ran {
    pub ok: bool,
    pub code: Option<i32>,
    pub out: String,
    pub why: String,
    pub timed_out: bool,
}

/// A short program run to its end; one that is not installed fails like any other.
pub fn run(name: &str, args: &[&str], options: &Options) -> Ran {
    let mut c = command(name);
    c.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    c.stdin(if options.input.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    if let Some(cwd) = options.cwd {
        c.current_dir(cwd);
    }
    for (k, v) in options.env {
        match v {
            Some(v) => c.env(k, v),
            None => c.env_remove(k),
        };
    }
    let mut child = match c.spawn() {
        Ok(child) => child,
        Err(e) => {
            return Ran {
                why: e.to_string(),
                ..Ran::default()
            };
        }
    };
    let input = options.input.map(<[u8]>::to_vec);
    let stdin = child.stdin.take();
    let writer = thread::spawn(move || {
        if let (Some(mut to), Some(input)) = (stdin, input) {
            let _ = to.write_all(&input);
        }
    });
    let (out, err) = (child.stdout.take(), child.stderr.take());
    let read = |from: Option<Box<dyn Read + Send>>| {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut from) = from {
                let _ = from.read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let out = read(out.map(|x| Box::new(x) as _));
    let err = read(err.map(|x| Box::new(x) as _));
    let (code, timed_out) = wait(&mut child, options.timeout);
    if timed_out {
        end_tree(child.id(), false);
        let _ = child.wait();
    }
    let _ = writer.join();
    Ran {
        ok: code == Some(0),
        code,
        out: out.join().unwrap_or_default(),
        why: err.join().unwrap_or_default().trim().to_string(),
        timed_out,
    }
}

fn wait(child: &mut Child, timeout: Option<Duration>) -> (Option<i32>, bool) {
    let Some(timeout) = timeout else {
        return (child.wait().ok().and_then(|s| s.code()), false);
    };
    let started = Instant::now();
    let mut pause = Duration::from_millis(1);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return (status.code(), false),
            Err(_) => return (None, false),
            Ok(None) if started.elapsed() >= timeout => return (None, true),
            Ok(None) => thread::sleep(pause),
        }
        pause = (pause * 2).min(Duration::from_millis(20));
    }
}

/// `path` as seen from `folder`, always with "/": it is shown, compared and kept in files that go to other systems. ".."
/// where it is outside; the path itself on another disk.
pub fn within(folder: &Path, path: &Path) -> String {
    let same = |a: &Component, b: &Component| {
        if cfg!(windows) {
            a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
        } else {
            a == b
        }
    };
    let (from, to) = (normal(folder), normal(path));
    let (from, to): (Vec<_>, Vec<_>) = (from.components().collect(), to.components().collect());
    let shared = from.iter().zip(&to).take_while(|(a, b)| same(a, b)).count();
    if shared == 0 {
        return path.to_string_lossy().replace('\\', "/");
    }
    let up = std::iter::repeat_n("..".to_string(), from.len() - shared);
    up.chain(
        to[shared..]
            .iter()
            .map(|c| c.as_os_str().to_string_lossy().into_owned()),
    )
    .collect::<Vec<_>>()
    .join("/")
}
/// Whether a path is this folder or something in it.
pub fn holds(folder: &Path, path: &Path) -> bool {
    let r = within(folder, path);
    !Path::new(&r).is_absolute() && r != ".." && !r.starts_with("../")
}
/// Without "." and "..", and without asking the disk.
pub fn normal(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in std::path::absolute(path).unwrap_or_else(|_| path.into()).components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths() {
        let w = |a: &str, b: &str| within(Path::new(a), Path::new(b));
        assert_eq!(w("/a/b", "/a/b/c/d.md"), "c/d.md");
        assert_eq!(w("/a/b", "/a/b"), "");
        assert_eq!(w("/a/b", "/a/c"), "../c");
        assert!(holds(Path::new("/a/b"), Path::new("/a/b/../b/x")));
        assert!(holds(Path::new("/a/b"), Path::new("/a/b/..x")));
        assert!(!holds(Path::new("/a/b"), Path::new("/a/bc")));
    }

    #[cfg(unix)]
    #[test]
    fn programs() {
        let sh = |script: &str, options: &Options| run("sh", &["-c", script], options);
        let echoed = sh(
            "cat; echo no >&2; exit 3",
            &Options {
                input: Some(b"yes"),
                ..Options::default()
            },
        );
        assert_eq!(
            (echoed.out.as_str(), echoed.why.as_str(), echoed.code),
            ("yes", "no", Some(3))
        );
        assert!(!run("no-such-program", &[], &Options::default()).ok);
        let env = Arc::new(BTreeMap::from([
            ("PATH".to_string(), "/usr/bin:/bin".to_string()),
            ("X".into(), "1".into()),
        ]));
        let seen = with_env(env, || {
            spawn(|| run("sh", &["-c", "echo $X"], &Options::default()).out)
                .join()
                .unwrap()
        });
        assert_eq!(seen, "1\n");
        // what it started ends with it
        let started = Instant::now();
        let slow = sh(
            "sleep 20 & sleep 20",
            &Options {
                timeout: Some(Duration::from_millis(50)),
                ..Options::default()
            },
        );
        assert!(slow.timed_out && started.elapsed() < Duration::from_secs(5));
    }
}
