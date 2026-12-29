//! What of Forge is on this machine: the engine always, and the app and the terminal's command as the user chooses. The
//! programs are of one version, side by side in one folder, so an update replaces all of them. The app is not offered in
//! WSL: Windows has its own.

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use serde::Serialize;

use crate::{
    error::*,
    mcp::{self, Outcome},
    places,
    projects::settings::user_dir,
    system, update,
};

/// The parts that are a choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    App,
    Terminal,
}
impl Part {
    pub const ALL: [Self; 2] = [Self::App, Self::Terminal];
    fn program(self) -> &'static str {
        match self {
            Self::App => "forge-app",
            Self::Terminal => "forge",
        }
    }
    pub fn can_be_here(self) -> bool {
        self == Self::Terminal || !places::is_wsl()
    }
}

/// Where the programs go: `FORGE_INSTALL_DIR`, or the user's own folder for programs.
pub fn folder() -> PathBuf {
    if let Some(dir) = system::var("FORGE_INSTALL_DIR").filter(|d| !d.is_empty()) {
        return dir.into();
    }
    if cfg!(windows) {
        let local = system::var("LOCALAPPDATA").map_or_else(|| user_dir().join("AppData").join("Local"), PathBuf::from);
        local.join("Programs").join("Forge")
    } else {
        user_dir().join(".local").join("bin")
    }
}
pub fn program(folder: &Path, name: &str) -> PathBuf {
    folder.join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub version: &'static str,
    pub folder: PathBuf,
    /// Whether the choice can change: not in a Forge that runs from source.
    pub installed: bool,
    pub app: bool,
    pub app_possible: bool,
    pub terminal: bool,
    /// Whether a terminal finds the programs by name.
    pub in_path: bool,
    pub agents: Vec<Outcome>,
}

pub fn read() -> Setup {
    let folder = folder();
    let has = |p: Part| program(&folder, p.program()).is_file();
    Setup {
        version: update::current_version(),
        installed: update::is_installed(),
        app: has(Part::App),
        app_possible: Part::App.can_be_here(),
        terminal: has(Part::Terminal),
        in_path: in_path(&folder),
        agents: mcp::status(),
        folder,
    }
}

/// Where new programs come from: a folder that has them (the installer's own files, a build), or the release of this
/// version.
pub enum From<'a> {
    Folder(&'a Path),
    Release,
}

/// Puts this engine in its folder; none when it already runs from there.
pub fn put_engine(from: &From) -> Result<Option<PathBuf>> {
    let to = program(&folder(), "forge-core");
    let own = match from {
        From::Folder(dir) => program(dir, "forge-core"),
        From::Release => std::env::current_exe()?,
    };
    let same = own
        .canonicalize()
        .ok()
        .zip(to.canonicalize().ok())
        .is_some_and(|(a, b)| a == b);
    if same {
        return Ok(None);
    }
    update::place(&[(own, to.clone())])?;
    Ok(Some(to))
}

/// Puts these parts beside the engine, in place of older ones: all, or none.
pub fn add(parts: &[Part], from: &From) -> Result<()> {
    if parts.is_empty() {
        return Ok(());
    }
    if parts.iter().any(|p| !p.can_be_here()) {
        return Err(Error::new(
            Code::Unsupported,
            "the app is installed on Windows, not inside WSL",
        ));
    }
    let folder = folder();
    match from {
        From::Folder(dir) => {
            let one = |p: &Part| (program(dir, p.program()), program(&folder, p.program()));
            update::place(&parts.iter().map(one).collect::<Vec<_>>())?;
        }
        From::Release => {
            let names: Vec<&str> = parts.iter().map(|p| p.program()).collect();
            update::fetch(&names, &folder)?;
        }
    }
    if parts.contains(&Part::App) {
        shortcut::make(&folder)?;
    }
    Ok(())
}

/// The program only; nothing of the user's.
pub fn remove(part: Part) -> Result<()> {
    if part == Part::App {
        shortcut::remove();
    }
    take_out(&program(&folder(), part.program()))
}
/// On Windows a program that runs cannot be removed, but it can lose its name.
fn take_out(file: &Path) -> Result<()> {
    if !file.exists() || fs::remove_file(file).is_ok() {
        return Ok(());
    }
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    fs::rename(file, file.with_file_name(format!(".{name}.old1")))?;
    Ok(())
}

/// Everything the installation put on this machine, the agents' settings included. The user's data stays.
pub fn remove_all() -> Result<Vec<Outcome>> {
    let agents = mcp::uninstall(None)?;
    Part::ALL.into_iter().try_for_each(remove)?;
    leave_path(&folder());
    windows::unregister();
    take_out(&program(&folder(), "forge-core"))?;
    Ok(agents)
}

// ---------- found by name ----------

fn in_path(folder: &Path) -> bool {
    let path = system::var("PATH").unwrap_or_default();
    std::env::split_paths(&path).any(|p| p == folder)
}

/// On Windows, in the user's PATH, for the terminals opened from now on. Elsewhere the shell's own files say it, and they
/// are the user's: false, for whoever asked to say what to add.
pub fn enter_path() -> bool {
    let folder = folder();
    in_path(&folder) || windows::path(&folder, true)
}
fn leave_path(folder: &Path) {
    windows::path(folder, false);
}
/// Whether this is Windows' own installation: listed with the other programs, to be removed from there.
pub fn register() {
    windows::register(&folder());
}

mod windows {
    use super::*;

    /// Values go in by the environment, never in the script's text.
    pub fn powershell(script: &str, values: &[(&str, &str)]) -> bool {
        if !cfg!(windows) {
            return false;
        }
        let env: Vec<(&str, Option<&str>)> = values.iter().map(|(k, v)| (*k, Some(*v))).collect();
        let options = system::Options {
            env: &env,
            timeout: Some(Duration::from_secs(30)),
            ..Default::default()
        };
        let script = format!("$ErrorActionPreference = 'Stop'; {script}");
        system::run(
            "powershell.exe",
            &["-NoProfile", "-NonInteractive", "-Command", &script],
            &options,
        )
        .ok
    }

    /// The other entries stay as they are written, `%variables%` included.
    pub fn path(folder: &Path, on: bool) -> bool {
        let script = r"
            $key = Get-Item 'HKCU:\Environment'
            $now = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
            $kept = @($now -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $env:FORGE_DIR })
            if ($env:FORGE_ON) { $kept += $env:FORGE_DIR }
            $new = $kept -join ';'
            if ($new -ne $now) {
                Set-ItemProperty 'HKCU:\Environment' Path $new -Type ExpandString
                [Environment]::SetEnvironmentVariable('FORGE_TOLD', $null, 'User') # tells the programs that are open
            }";
        powershell(
            script,
            &[
                ("FORGE_DIR", &folder.to_string_lossy()),
                ("FORGE_ON", if on { "1" } else { "" }),
            ],
        )
    }

    const KEY: &str = r"HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Forge";
    pub fn register(folder: &Path) {
        let script = r#"
            New-Item $env:FORGE_KEY -Force | Out-Null
            $core = Join-Path $env:FORGE_DIR 'forge-core.exe'
            $app = Join-Path $env:FORGE_DIR 'forge-app.exe'
            $icon = if (Test-Path $app) { $app } else { $core }
            $all = @{
                DisplayName = 'Forge'; DisplayVersion = $env:FORGE_VERSION; Publisher = 'Forge'
                InstallLocation = $env:FORGE_DIR; DisplayIcon = $icon
                UninstallString = '"' + $core + '" setup --remove'
            }
            foreach ($k in $all.Keys) { Set-ItemProperty $env:FORGE_KEY $k $all[$k] }
            Set-ItemProperty $env:FORGE_KEY NoModify 1 -Type DWord
            Set-ItemProperty $env:FORGE_KEY NoRepair 1 -Type DWord"#;
        powershell(
            script,
            &[
                ("FORGE_KEY", KEY),
                ("FORGE_DIR", &folder.to_string_lossy()),
                ("FORGE_VERSION", update::current_version()),
            ],
        );
    }
    pub fn unregister() {
        powershell(
            "if (Test-Path $env:FORGE_KEY) { Remove-Item $env:FORGE_KEY -Recurse }",
            &[("FORGE_KEY", KEY)],
        );
    }
}

/// How the app opens without a terminal.
mod shortcut {
    use super::*;

    const LINK: &str = r"Join-Path ([Environment]::GetFolderPath('Programs')) 'Forge.lnk'";

    fn data() -> PathBuf {
        let own = system::var("XDG_DATA_HOME").filter(|d| !d.is_empty());
        own.map_or_else(|| user_dir().join(".local").join("share"), PathBuf::from)
    }
    fn entry() -> PathBuf {
        data().join("applications").join("forge.desktop")
    }
    fn icon() -> PathBuf {
        data().join("icons/hicolor/128x128/apps/forge.png")
    }
    fn bundle() -> PathBuf {
        user_dir().join("Applications").join("Forge.app")
    }

    pub fn make(folder: &Path) -> Result<()> {
        let app = program(folder, "forge-app");
        let app = app.to_string_lossy();
        let write = |file: &Path, bytes: &[u8]| -> Result<()> {
            fs::create_dir_all(file.parent().unwrap_or(file))?;
            fs::write(file, bytes)?;
            Ok(())
        };
        if cfg!(windows) {
            let script = format!(
                "$l = (New-Object -ComObject WScript.Shell).CreateShortcut(({LINK})); $l.TargetPath = $env:FORGE_APP; $l.Save()"
            );
            if !windows::powershell(&script, &[("FORGE_APP", &app)]) {
                return Err(Error::new(Code::Unavailable, "the shortcut could not be made"));
            }
        } else if cfg!(target_os = "macos") {
            // around the program in its folder, so that an update has one place to change
            let inside = bundle().join("Contents");
            let starts = inside.join("MacOS").join("Forge");
            write(
                &starts,
                format!("#!/bin/sh\nexec '{}'\n", app.replace('\'', r"'\''")).as_bytes(),
            )?;
            #[cfg(unix)]
            fs::set_permissions(&starts, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
            write(
                &inside.join("Resources").join("icon.icns"),
                include_bytes!("setup/icon.icns"),
            )?;
            write(&inside.join("Info.plist"), include_bytes!("setup/Info.plist"))?;
        } else {
            let quoted = app.replace('\\', r"\\").replace('"', r#"\""#).replace('%', "%%");
            write(&icon(), include_bytes!("setup/icon.png"))?;
            let text = format!(
                "[Desktop Entry]\nType=Application\nName=Forge\nExec=\"{quoted}\"\nIcon={}\nTerminal=false\nCategories=Office;Development;\nStartupWMClass=forge-app\n",
                icon().display()
            );
            write(&entry(), text.as_bytes())?;
        }
        Ok(())
    }

    pub fn remove() {
        if cfg!(windows) {
            windows::powershell(&format!("$l = {LINK}; if (Test-Path $l) {{ Remove-Item $l }}"), &[]);
        } else if cfg!(target_os = "macos") {
            let _ = fs::remove_dir_all(bundle());
        } else {
            let _ = (fs::remove_file(entry()), fs::remove_file(icon()));
        }
    }
}
