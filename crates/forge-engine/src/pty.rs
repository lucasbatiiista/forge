//! A program in a pseudo-terminal: what it writes comes as bytes, and what is typed goes to it as from a keyboard. On
//! Windows it is a ConPTY.

use std::{
    path::Path,
    sync::{Arc, Mutex, atomic::AtomicBool, atomic::Ordering::Relaxed, mpsc},
    time::Duration,
};

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};

use crate::{
    error::*,
    flow::turn::{Group, Signal, end_soon, held},
    system,
};

/// Until what ignores the hang-up is ended.
const KILL: Duration = Duration::from_secs(2);
/// How long the last output is waited for, when something the program left keeps the terminal open.
const LAST_WORDS: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}
impl From<Size> for PtySize {
    fn from(s: Size) -> Self {
        Self {
            rows: s.rows,
            cols: s.cols,
            ..Self::default()
        }
    }
}

pub struct Start<'a> {
    pub program: &'a str,
    pub args: &'a [String],
    pub cwd: &'a Path,
    /// Beside the entry's; none takes the variable out.
    pub env: &'a [(&'a str, Option<&'a str>)],
    pub size: Size,
}

pub struct Pty {
    group: Arc<Group>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    typed: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    closed: Arc<AtomicBool>,
    ended: AtomicBool,
}

/// Starts it. `data` gets what it writes, piece by piece, and `end` its exit code once, after the last piece; none when a
/// signal ended it. Both run in threads of the terminal, and must not wait for it.
pub fn start(
    how: &Start,
    data: impl FnMut(&[u8]) + Send + 'static,
    end: impl FnOnce(Option<i32>) + Send + 'static,
) -> Result<Arc<Pty>> {
    let failed = |e: &dyn std::fmt::Display| Error::new(Code::Unavailable, format!("the terminal did not start: {e}"));
    let program = system::find_program(how.program).ok_or_else(|| {
        let why = format!("{} is not installed on this machine", how.program);
        Error::new(Code::ToolMissing, why)
    })?;
    let mut command = CommandBuilder::new(program);
    command.env_clear();
    system::env().iter().for_each(|(k, v)| command.env(k, v));
    for (k, v) in how.env {
        match v {
            Some(v) => command.env(k, v),
            None => command.env_remove(k),
        }
    }
    command.args(how.args);
    command.cwd(how.cwd);
    let pair = native_pty_system().openpty(how.size.into()).map_err(|e| failed(&e))?;
    let (mut from, to) = os::ends(&*pair.master).map_err(|e| failed(&e))?;
    let mut child = pair.slave.spawn_command(command).map_err(|e| failed(&e))?;
    // only the program has it now: when it leaves, reading ends
    drop(pair.slave);

    let (typed, keys) = mpsc::channel::<Vec<u8>>();
    let pty = Arc::new(Pty {
        group: Arc::new(Group::new(child.process_id().unwrap_or_default())),
        master: Mutex::new(Some(pair.master)),
        typed: Mutex::new(Some(typed.clone())),
        closed: Arc::default(),
        ended: AtomicBool::new(false),
    });
    let closed = pty.closed.clone();
    system::spawn(move || {
        let mut to = to;
        keys.iter().all(|k| os::write(&mut to, &k, &closed))
    });
    // taken away at the end: nothing comes after it
    let data = Arc::new(Mutex::new(Some(data)));
    let (reading, read) = mpsc::channel::<()>();
    let (closed, tell) = (pty.closed.clone(), data.clone());
    system::spawn(move || {
        let mut piece = [0; 16 * 1024];
        // Windows' console starts by asking where the cursor is, and shows nothing until it knows
        let mut asks = cfg!(windows);
        while let Some(n) = os::read(&mut from, &mut piece, &closed) {
            let (before, after) = match question(&piece[..n]).filter(|_| asks) {
                Some((before, after)) => {
                    asks = false;
                    let _ = typed.send(b"\x1b[1;1R".to_vec());
                    (before, after)
                }
                None => (&piece[..n], &[][..]),
            };
            if let Some(tell) = &mut *held(&tell) {
                [before, after].into_iter().filter(|p| !p.is_empty()).for_each(tell);
            }
        }
        drop(reading);
    });
    let its = pty.clone();
    system::spawn(move || {
        #[cfg(unix)]
        its.group.wait();
        #[cfg(windows)]
        {
            let _ = child.wait();
            // its output ends only when the console is closed, after the last of it was read
            its.close();
        }
        if its.ended.load(Relaxed) {
            its.group.signal(Signal::Kill);
        }
        let _ = read.recv_timeout(LAST_WORDS);
        its.close();
        its.group.over();
        let status = child.wait().ok().filter(|s| s.signal().is_none());
        held(&data).take();
        end(status.map(|s| s.exit_code() as i32));
    });
    Ok(pty)
}

/// What is around the question for the place of the cursor: whoever shows the terminal does not see it, or would answer too.
fn question(piece: &[u8]) -> Option<(&[u8], &[u8])> {
    const ASKS: &[u8] = b"\x1b[6n";
    let at = piece.windows(ASKS.len()).position(|w| w == ASKS)?;
    Some((&piece[..at], &piece[at + ASKS.len()..]))
}

impl Pty {
    pub fn pid(&self) -> u32 {
        self.group.pid()
    }
    /// Typed, as it is. Never waits; nothing when it is closed.
    pub fn write(&self, bytes: &[u8]) {
        if let Some(typed) = &*held(&self.typed) {
            let _ = typed.send(bytes.to_vec());
        }
    }
    pub fn resize(&self, size: Size) {
        if let Some(master) = &*held(&self.master) {
            let _ = master.resize(size.into());
        }
    }
    /// As closing its window does: the program and what it started get the hang-up; what ignores it is ended.
    pub fn end(self: &Arc<Self>) {
        if self.ended.swap(true, Relaxed) {
            return;
        }
        // Windows has no hang-up: closing the console tells the programs in it, and may wait for them
        end_soon(&self.group, cfg!(unix).then_some(Signal::HangUp), KILL);
        let pty = self.clone();
        system::spawn(move || pty.close());
    }
    fn close(&self) {
        self.closed.store(true, Relaxed);
        held(&self.typed).take();
        let master = held(&self.master).take();
        drop(master);
    }
}

/// Reading and writing that end when the terminal is closed, even if a program that was left has it open still.
#[cfg(unix)]
mod os {
    use std::{
        fs::File,
        io::{ErrorKind, Read, Write},
        os::fd::{AsRawFd, BorrowedFd},
        sync::atomic::{AtomicBool, Ordering::Relaxed},
    };

    use portable_pty::MasterPty;

    const LOOK_MS: i32 = 50;

    /// Not the writer of the crate: closing that one types an Enter and an end of file.
    pub fn ends(master: &(dyn MasterPty + Send)) -> std::io::Result<(File, File)> {
        let fd = master
            .as_raw_fd()
            .ok_or_else(|| std::io::Error::other("no descriptor"))?;
        // SAFETY: the descriptor is the master's, open during this call; the flag makes reads and writes not wait
        let own = unsafe {
            let flags = libc::fcntl(fd, libc::F_GETFL);
            if flags < 0 || libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            BorrowedFd::borrow_raw(fd).try_clone_to_owned()?
        };
        let own = File::from(own);
        Ok((own.try_clone()?, own))
    }
    fn wait(file: &File, events: libc::c_short) {
        let mut p = libc::pollfd {
            fd: file.as_raw_fd(),
            events,
            revents: 0,
        };
        // SAFETY: one descriptor that is open
        unsafe { libc::poll(&mut p, 1, LOOK_MS) };
    }
    pub fn read(from: &mut File, piece: &mut [u8], closed: &AtomicBool) -> Option<usize> {
        while !closed.load(Relaxed) {
            match from.read(piece) {
                Ok(0) => return None,
                Ok(n) => return Some(n),
                Err(e) if e.kind() == ErrorKind::WouldBlock => wait(from, libc::POLLIN),
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(_) => return None, // the last program that had it left
            }
        }
        None
    }
    pub fn write(to: &mut File, mut bytes: &[u8], closed: &AtomicBool) -> bool {
        while !bytes.is_empty() && !closed.load(Relaxed) {
            match to.write(bytes) {
                Ok(n) => bytes = &bytes[n..],
                Err(e) if e.kind() == ErrorKind::WouldBlock => wait(to, libc::POLLOUT),
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(_) => return false,
            }
        }
        bytes.is_empty()
    }
}
#[cfg(windows)]
mod os {
    use std::{
        io::{Error, Read, Write},
        sync::atomic::AtomicBool,
    };

    use portable_pty::MasterPty;

    type Source = Box<dyn Read + Send>;
    type Keys = Box<dyn Write + Send>;

    pub fn ends(master: &(dyn MasterPty + Send)) -> std::io::Result<(Source, Keys)> {
        let from = master.try_clone_reader().map_err(Error::other)?;
        Ok((from, master.take_writer().map_err(Error::other)?))
    }
    pub fn read(from: &mut Source, piece: &mut [u8], _closed: &AtomicBool) -> Option<usize> {
        from.read(piece).ok().filter(|n| *n > 0)
    }
    pub fn write(to: &mut Keys, bytes: &[u8], _closed: &AtomicBool) -> bool {
        to.write_all(bytes).and_then(|()| to.flush()).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::question;

    #[test]
    fn the_question_of_the_console_is_found_wherever_it_comes() {
        assert_eq!(question(b"\x1b[?9001h"), None);
        assert_eq!(question(b"\x1b[6n"), Some((&b""[..], &b""[..])));
        // only the first one: another is of the program, and the terminal answers it
        assert_eq!(question(b"a\x1b[6nb\x1b[6n"), Some((&b"a"[..], &b"b\x1b[6n"[..])));
    }
}
