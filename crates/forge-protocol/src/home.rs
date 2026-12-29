//! Which folder holds the user's data.

use std::{
    env, fs, io,
    path::{Path, PathBuf, absolute},
};

fn user() -> PathBuf {
    env::home_dir().unwrap_or_default()
}
pub fn default_home() -> PathBuf {
    user().join(".forge")
}

/// The file that says where the data is, when the user chose another place. Always in the same folder of the user's,
/// whatever the environment says: an app opened from the desktop and a terminal must not open different data.
fn own_pointer() -> PathBuf {
    settings().join("data-folder")
}
/// What is of this computer and not of the data: it stays when the data moves, and it never syncs.
pub(crate) fn settings() -> PathBuf {
    if cfg!(windows) {
        user().join("AppData").join("Roaming").join("Forge")
    } else {
        user().join(".config").join("forge")
    }
}
/// A build made for development, that was not told to use the user's real data.
pub fn is_development() -> bool {
    let told = |name: &str| env::var(name).as_deref() == Ok("1");
    (cfg!(debug_assertions) || told("FORGE_DEV")) && !told("FORGE_LIVE")
}

/// For a program that a development build of another system started: from here on it is one too, with the data of Forge
/// Dev. Only at the start of a program, before anything else runs.
pub fn use_development() -> Result<(), String> {
    let set = |name: &str| env::var_os(name).is_some_and(|v| !v.is_empty());
    // SAFETY: nothing else runs yet
    unsafe { env::set_var("FORGE_DEV", "1") };
    if set("FORGE_HOME") || set("FORGE_DATA_FILE") {
        return Ok(());
    }
    let (file, folder) = (user().join(".forge-dev-folder"), user().join(".forge-dev"));
    // SAFETY: as above
    unsafe { env::set_var("FORGE_DATA_FILE", &file) };
    if !file.exists() {
        fs::create_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
        fs::write(&file, format!("{}\n", folder.display())).map_err(|e| format!("{}: {e}", file.display()))?;
    }
    Ok(())
}

/// Forge Dev has one of its own (`FORGE_DATA_FILE`, from `forge-dev`), so moving its data never touches the user's.
fn given_pointer() -> Option<PathBuf> {
    env::var_os("FORGE_DATA_FILE")
        .filter(|f| !f.is_empty())
        .map(PathBuf::from)
}
/// How the folder of the data is called: Forge Dev's is never taken for the user's.
pub fn folder_name() -> &'static str {
    if given_pointer().is_some() {
        ".forge-dev"
    } else {
        ".forge"
    }
}
pub fn pointer() -> PathBuf {
    given_pointer().unwrap_or_else(own_pointer)
}

fn pointed(file: &Path) -> Result<Option<PathBuf>, String> {
    let said = match fs::read_to_string(file) {
        Ok(said) => said,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", file.display())),
    };
    let folder = PathBuf::from(said.trim_end_matches(['\r', '\n']));
    if folder.is_absolute() {
        Ok(Some(folder))
    } else {
        Err(format!("{} does not have the full path of a folder", file.display()))
    }
}

/// Where the user keeps the data on this machine. A folder that is gone (a disk that is not connected) is an error: an
/// empty Forge in its place would look like everything was lost.
pub fn chosen() -> Result<PathBuf, String> {
    let Some(folder) = pointed(&pointer())? else {
        return Ok(default_home());
    };
    if folder.is_dir() {
        return Ok(folder);
    }
    Err(format!(
        "the folder with your data, {}, is not there: connect its disk, or correct {}",
        folder.display(),
        pointer().display()
    ))
}

/// From here on the data is there. Whole or not at all: an entry may be reading it.
pub fn choose(folder: &Path) -> io::Result<()> {
    let file = pointer();
    if given_pointer().is_none() && same(folder, &default_home()) {
        return match fs::remove_file(file) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    let text = folder
        .to_str()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "its path is not text"))?;
    fs::create_dir_all(file.parent().unwrap_or(&file))?;
    let part = file.with_extension(format!("{}.part", std::process::id()));
    fs::write(&part, format!("{text}\n"))?;
    fs::rename(part, file)
}

pub fn same(a: &Path, b: &Path) -> bool {
    let real = |p: &Path| {
        p.canonicalize()
            .or_else(|_| absolute(p))
            .unwrap_or_else(|_| p.to_path_buf())
    };
    real(a) == real(b)
}

/// `FORGE_HOME`, or where the user keeps the data (`~/.forge`, unless they moved it). A build made for development never
/// opens the real folder unless it is told to (`FORGE_LIVE=1`, which `forge-dev --live` sets).
pub fn home() -> Result<PathBuf, String> {
    let home = match env::var_os("FORGE_HOME").filter(|h| !h.is_empty()) {
        Some(home) => PathBuf::from(home),
        None => chosen()?,
    };
    let home = absolute(&home).unwrap_or(home);
    check(&home)?;
    Ok(home)
}

pub fn check(home: &Path) -> Result<(), String> {
    let real =
        || same(home, &default_home()) || pointed(&own_pointer()).is_ok_and(|p| p.is_some_and(|p| same(home, &p)));
    if is_development() && real() {
        return Err(format!(
            "this is a development build and {} is your real data: use forge-dev, with --live to open it",
            home.display()
        ));
    }
    Ok(())
}
