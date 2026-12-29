//! The terminal, taken when the screen opens and given back as it was: when it closes, on a panic, on a signal, and while
//! the program is stopped or the user's editor is open.

use std::{
    env, fs,
    io::{self, BufWriter, Stdout, Write},
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

use crossterm::{
    cursor::Show,
    event::{DisableBracketedPaste, EnableBracketedPaste},
    execute, queue,
    terminal::{
        BeginSynchronizedUpdate, Clear, ClearType, EndSynchronizedUpdate, EnterAlternateScreen, LeaveAlternateScreen,
        disable_raw_mode, enable_raw_mode,
    },
};
use ratatui::{Terminal, backend::CrosstermBackend};

use super::App;
use crate::{lang::tv, text::line};

pub type Screen = Terminal<CrosstermBackend<BufWriter<Stdout>>>;

static TAKEN: AtomicBool = AtomicBool::new(false);

// clicks and the wheel, without every move of the mouse: nothing here follows it, and each would wake the program
#[cfg(unix)]
const MOUSE_ON: crossterm::style::Print<&str> = crossterm::style::Print("\x1b[?1000h\x1b[?1006h");
#[cfg(unix)]
const MOUSE_OFF: crossterm::style::Print<&str> = crossterm::style::Print("\x1b[?1006l\x1b[?1000l");
#[cfg(windows)]
const MOUSE_ON: crossterm::event::EnableMouseCapture = crossterm::event::EnableMouseCapture;
#[cfg(windows)]
const MOUSE_OFF: crossterm::event::DisableMouseCapture = crossterm::event::DisableMouseCapture;

pub fn take() -> io::Result<()> {
    TAKEN.store(true, Ordering::SeqCst);
    enable_raw_mode()?;
    execute!(io::stdout(), EnterAlternateScreen, MOUSE_ON, EnableBracketedPaste)
}

/// As it was. Every way out comes here; done twice, the second does nothing.
pub fn give_back() {
    if !TAKEN.swap(false, Ordering::SeqCst) {
        return;
    }
    let _ = execute!(
        io::stdout(),
        EndSynchronizedUpdate,
        DisableBracketedPaste,
        MOUSE_OFF,
        LeaveAlternateScreen,
        Show
    );
    let _ = disable_raw_mode();
}

pub fn open() -> io::Result<Screen> {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |why| {
        give_back(); // first: what the panic says is seen
        before(why);
        std::process::exit(101); // one in a task would leave the rest going on without its terminal
    }));
    take()?;
    new()
}

fn new() -> io::Result<Screen> {
    Terminal::new(CrosstermBackend::new(BufWriter::new(io::stdout())))
}

/// Everything is drawn again. `Terminal::clear` would ask the terminal where its cursor is, and wait for the answer.
pub fn redraw(screen: &mut Screen) -> io::Result<()> {
    execute!(io::stdout(), Clear(ClearType::All))?;
    *screen = new()?;
    Ok(())
}

pub fn draw(screen: &mut Screen, app: &mut App) -> io::Result<()> {
    // the terminal shows it all at once: no flicker
    queue!(screen.backend_mut(), BeginSynchronizedUpdate)?;
    screen.draw(|f| app.draw(f))?;
    execute!(screen.backend_mut(), EndSynchronizedUpdate)?;
    screen.backend_mut().flush()
}

/// Taken again after another program had it: nothing of what was drawn is there.
pub fn again(screen: &mut Screen) -> io::Result<()> {
    take()?;
    redraw(screen)
}

/// The program stops here until it is continued.
pub fn pause() {
    #[cfg(unix)]
    // SAFETY: a signal to this same program
    unsafe {
        libc::raise(libc::SIGSTOP);
    }
}

/// Stops here, as any program does on Ctrl+Z, and goes on when the shell says so.
#[cfg(unix)]
pub fn stop(screen: &mut Screen) -> io::Result<()> {
    give_back();
    pause();
    again(screen)
}
#[cfg(not(unix))]
pub fn stop(_screen: &mut Screen) -> io::Result<()> {
    Ok(()) // Windows has no such thing
}

/// The user's editor and its arguments.
fn editor() -> Vec<String> {
    let said = ["VISUAL", "EDITOR"]
        .iter()
        .find_map(|v| env::var(v).ok().filter(|e| !e.trim().is_empty()));
    match said {
        // a path with spaces, or a program with arguments
        Some(e) if PathBuf::from(&e).is_file() => vec![e],
        Some(e) => words(&e),
        None if cfg!(windows) => vec!["notepad".into()],
        None => {
            let path = env::var_os("PATH").unwrap_or_default();
            let has = |name: &&str| env::split_paths(&path).any(|d| d.join(name).is_file());
            vec![["nano", "vi", "vim"].into_iter().find(has).unwrap_or("vi").into()]
        }
    }
}

fn words(s: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut quote = None;
    let mut inside = false;
    for c in s.chars() {
        match (quote, c) {
            (Some(q), _) if q == c => quote = None,
            (None, '"' | '\'') => {
                quote = Some(c);
                if !inside {
                    out.push(String::new());
                    inside = true;
                }
            }
            (None, c) if c.is_whitespace() => inside = false,
            _ => {
                if !inside {
                    out.push(String::new());
                    inside = true;
                }
                out.last_mut().expect("one").push(c);
            }
        }
    }
    out
}

/// The text after the user's editor closes. What went wrong comes with the place where the text is, if it is anywhere.
pub async fn edit(text: &str) -> Result<String, String> {
    let file = env::temp_dir().join(format!("forge-{}-{}.md", std::process::id(), stamp()));
    let failed = |why: String| tv("editor.failed", &[("why", &line(&why))]);
    let mut how = fs::OpenOptions::new();
    how.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        how.mode(0o600); // only the user reads it
    }
    let made = how.open(&file).and_then(|mut f| f.write_all(text.as_bytes()));
    made.map_err(|e| failed(e.to_string()))?;
    let command = editor();
    let status = tokio::process::Command::new(&command[0])
        .args(&command[1..])
        .arg(&file)
        .status()
        .await;
    let read = fs::read_to_string(&file);
    match (status, read) {
        (Ok(s), Ok(new)) if s.success() => {
            let _ = fs::remove_file(&file);
            // most editors end the last line; that is not a change of the user
            let new = match new.strip_suffix('\n') {
                Some(same) if !text.ends_with('\n') => same.strip_suffix('\r').unwrap_or(same).to_string(),
                _ => new,
            };
            Ok(new)
        }
        (status, read) => {
            let why = match status {
                Ok(s) => format!("{}: {s}", command[0]),
                Err(e) => format!("{}: {e}", command[0]),
            };
            // with something written there, it stays
            if read.is_ok_and(|r| r != text) {
                return Err(tv("editor.kept", &[("why", &line(&why)), ("file", &file.display())]));
            }
            let _ = fs::remove_file(&file);
            Err(failed(why))
        }
    }
}

fn stamp() -> u128 {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    now.map_or(0, |d| d.as_nanos())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_editor_can_have_arguments() {
        assert_eq!(words("code --wait"), ["code", "--wait"]);
        assert_eq!(words("'/a b/vim' -c \"set x\""), ["/a b/vim", "-c", "set x"]);
    }
}
