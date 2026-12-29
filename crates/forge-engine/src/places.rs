//! The system's own windows: its file manager and its folder dialog. On WSL both are those of Windows.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};

use crate::{
    error::*,
    projects::settings::user_dir,
    system::{self, Options, has_program},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum On {
    Windows,
    Wsl,
    Mac,
    Linux,
}

pub fn is_wsl() -> bool {
    cfg!(target_os = "linux")
        && (system::var("WSL_DISTRO_NAME").is_some()
            || fs::read_to_string("/proc/version").is_ok_and(|v| v.to_lowercase().contains("microsoft")))
}

/// Whoever asks is at another computer: a window would open where nobody sees it. The engine says it in the environment of
/// the entry, so what the entry's agents ask is told apart too.
pub fn is_away() -> bool {
    system::var(AWAY).is_some()
}
pub const AWAY: &str = "FORGE_AWAY";

fn on() -> On {
    if cfg!(windows) {
        On::Windows
    } else if cfg!(target_os = "macos") {
        On::Mac
    } else if is_wsl() {
        On::Wsl
    } else {
        On::Linux
    }
}

/// `wslpath`: the same folder as the other system writes it.
fn across(way: &str, path: &str) -> Option<String> {
    let ran = system::run("wslpath", &[way, path], &Options::default());
    Some(ran.out.trim_end_matches(['\r', '\n']).to_string()).filter(|p| ran.ok && !p.is_empty())
}

/// A program of Windows complains about a folder of WSL.
fn neutral(on: On) -> Option<&'static Path> {
    Some(Path::new("/mnt/c")).filter(|p| on == On::Wsl && p.exists())
}

// ---------- the file manager ----------

/// Which one shows files here, for the app to call it by its name.
pub fn manager() -> Option<&'static str> {
    if is_away() {
        return None;
    }
    match on() {
        On::Mac => Some("finder"),
        On::Windows => Some("explorer"),
        On::Wsl if has_program("explorer.exe") && has_program("wslpath") => Some("explorer"),
        _ => has_program("xdg-open").then_some("files"),
    }
}

/// Shows a folder, or a file selected in its folder; never opens the file, which could run it.
fn reveal_command(manager: &str, windows: bool, path: &str, folder: bool) -> (&'static str, Vec<String>) {
    let above = |cut: char| path.rfind(cut).map_or(path, |i| &path[..i.max(1)]).to_string();
    match manager {
        "finder" if folder => ("open", vec![path.into()]),
        "finder" => ("open", vec!["-R".into(), path.into()]),
        "explorer" => {
            let program = if windows { "explorer" } else { "explorer.exe" };
            // a comma would end the path in Explorer's own arguments: then only the folder opens
            let args = match (folder, path.contains(',')) {
                (true, _) => vec![path.into()],
                (false, true) => vec![above('\\')],
                (false, false) => vec!["/select,".into(), path.into()],
            };
            (program, args)
        }
        // no common way to select a file on Linux
        _ => ("xdg-open", vec![if folder { path.into() } else { above('/') }]),
    }
}

pub fn reveal(path: &Path, folder: bool) -> Result<()> {
    if is_away() {
        return invalid("it would open on the screen of the other computer");
    }
    let path = path.to_string_lossy();
    let on = on();
    let shown = match manager() {
        Some("explorer") if on == On::Wsl => across("-w", &path),
        Some(_) => Some(path.into_owned()),
        None => None,
    };
    let (Some(shown), Some(manager)) = (shown, manager()) else {
        return invalid("no file manager was found on this machine");
    };
    let (program, args) = reveal_command(manager, on == On::Windows, &shown, folder);
    let mut command = system::command(program);
    if let Some(dir) = neutral(on) {
        command.current_dir(dir);
    }
    let child = command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        return invalid("no file manager was found on this machine");
    };
    // Explorer always leaves with an error code: only waited for, so nothing of it stays behind
    std::thread::spawn(move || child.wait());
    Ok(())
}

// ---------- the folder dialog ----------

/// The current Explorer window, not the old tree. The texts arrive as base64 and the answer leaves as base64, so no
/// character of a path is quoted on the way. A hidden topmost window owns the dialog, so it opens over the others.
const POWERSHELL: &str = include_str!("pick-folder.ps1");

struct Dialog {
    program: &'static str,
    args: Vec<String>,
    in_base64: bool,
}

fn dialog(on: On, title: &str, start: &str) -> Option<Dialog> {
    let plain = |program, args: &[&str]| {
        Some(Dialog {
            program,
            args: args.iter().map(ToString::to_string).collect(),
            in_base64: false,
        })
    };
    match on {
        On::Mac => plain(
            "osascript",
            &[
                "-e",
                "on run a",
                "-e",
                "activate",
                "-e",
                "POSIX path of (choose folder with prompt (item 1 of a) default location (POSIX file (item 2 of a)))",
                "-e",
                "end run",
                title,
                start,
            ],
        ),
        On::Windows | On::Wsl if has_program("powershell.exe") => {
            let script = POWERSHELL
                .replace("__TITLE__", &BASE64.encode(title))
                .replace("__START__", &BASE64.encode(start));
            let wide: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
            let args = ["-NoProfile", "-STA", "-EncodedCommand", &BASE64.encode(wide)].map(str::to_string);
            Some(Dialog {
                program: "powershell.exe",
                args: args.into(),
                in_base64: true,
            })
        }
        On::Windows => None,
        _ if has_program("zenity") => {
            let (title, start) = (format!("--title={title}"), format!("--filename={start}/"));
            plain("zenity", &["--file-selection", "--directory", &title, &start])
        }
        _ if has_program("kdialog") => plain("kdialog", &["--title", title, "--getexistingdirectory", start]),
        _ => None,
    }
}

pub fn can_pick() -> bool {
    if is_away() {
        return false;
    }
    dialog(on(), "", "").is_some()
}

/// None: closed without choosing. One dialog at a time.
pub fn pick_folder(title: &str, start: Option<&Path>) -> Result<Option<PathBuf>> {
    static OPEN: AtomicBool = AtomicBool::new(false);
    struct Closed;
    impl Drop for Closed {
        fn drop(&mut self) {
            OPEN.store(false, Ordering::SeqCst);
        }
    }
    let failed = |why: &str| Err(Error::new(Code::Unsupported, why));
    if OPEN.swap(true, Ordering::SeqCst) {
        return failed("a folder dialog is already open");
    }
    let _closed = Closed;
    let on = on();
    let home = user_dir();
    let start = start
        .filter(|p| p.is_dir())
        .unwrap_or(&home)
        .to_string_lossy()
        .into_owned();
    let start = if on == On::Wsl {
        across("-w", &start).unwrap_or(start)
    } else {
        start
    };
    let Some(d) = dialog(on, title, &start) else {
        return failed("this system has no folder dialog");
    };
    let args: Vec<&str> = d.args.iter().map(String::as_str).collect();
    let options = Options {
        cwd: neutral(on),
        timeout: Some(Duration::from_secs(60 * 60)), // the user may leave it open
        ..Options::default()
    };
    let ran = system::run(d.program, &args, &options);
    let answer = ran.out.trim_end_matches(['\r', '\n']);
    let path = if d.in_base64 {
        let bytes = BASE64.decode(answer.trim()).unwrap_or_default();
        String::from_utf8(bytes).unwrap_or_default()
    } else {
        answer.to_string()
    };
    if path.is_empty() {
        // the others leave with an error code when canceled
        if d.in_base64 && !ran.ok {
            return failed("the folder dialog could not open");
        }
        return Ok(None);
    }
    if on != On::Wsl {
        return Ok(Some(path.into()));
    }
    match across("-u", &path) {
        Some(here) => Ok(Some(here.into())),
        None => failed("this folder cannot be reached from here"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_shown_and_never_opened() {
        let of = |m, w, p, f| {
            let (program, args) = reveal_command(m, w, p, f);
            format!("{program} {}", args.join(" "))
        };
        assert_eq!(of("finder", false, "/a/b.txt", false), "open -R /a/b.txt");
        assert_eq!(
            of("explorer", false, r"C:\a\b.txt", false),
            r"explorer.exe /select, C:\a\b.txt"
        );
        assert_eq!(of("explorer", true, r"C:\a\b,c.txt", false), r"explorer C:\a");
        assert_eq!(of("explorer", true, r"C:\a", true), r"explorer C:\a");
        assert_eq!(of("files", false, "/a/b.txt", false), "xdg-open /a");
        assert_eq!(of("files", false, "/b.txt", false), "xdg-open /");
    }
}
