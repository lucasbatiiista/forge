//! Where the user's data is on this machine, and taking it to another folder. The data is copied and checked, the new
//! folder becomes the one Forge uses, and this engine leaves; only then the next one, which already runs there, takes the
//! old copy away. Whatever stops it in the middle, one whole copy is left.

use std::{
    collections::BTreeMap,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, PoisonError},
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};

use forge_protocol::{home, place};
use serde::{Deserialize, Serialize};

use crate::{error::*, places, projects::settings::expand, sync, system, work};

/// In the new folder: what came, and from where.
const ARRIVED: &str = "local/moved.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Moving,
    Moved,
}
static STAGES: LazyLock<Mutex<BTreeMap<PathBuf, Stage>>> = LazyLock::new(Mutex::default);

fn stage(home: &Path) -> Option<Stage> {
    let all = STAGES.lock().unwrap_or_else(PoisonError::into_inner);
    all.get(home).copied()
}
fn set_stage(home: &Path, stage: Option<Stage>) {
    let mut all = STAGES.lock().unwrap_or_else(PoisonError::into_inner);
    match stage {
        Some(s) => all.insert(home.into(), s),
        None => all.remove(home),
    };
}
/// Nothing begins by itself from here on.
pub fn is_moving(home: &Path) -> bool {
    stage(home).is_some()
}
/// This engine has nothing else to do.
pub fn has_moved(home: &Path) -> bool {
    stage(home) == Some(Stage::Moved)
}
/// What an action would write now would stay in the old folder.
pub fn can_act(home: &Path, reads: bool) -> Result<()> {
    match stage(home) {
        None => Ok(()),
        Some(Stage::Moving) if reads => Ok(()),
        Some(_) => Err(Error::new(
            Code::Unavailable,
            "the data of Forge is being moved or cleared: try again in a moment",
        )),
    }
}

static CALLS: LazyLock<Mutex<BTreeMap<PathBuf, usize>>> = LazyLock::new(Mutex::default);
/// A call that may write, for as long as it runs: the move waits for the ones that began before it.
pub struct Call(PathBuf);
impl Call {
    pub fn begin(home: &Path) -> Self {
        let mut all = CALLS.lock().unwrap_or_else(PoisonError::into_inner);
        *all.entry(home.into()).or_default() += 1;
        Self(home.into())
    }
}
impl Drop for Call {
    fn drop(&mut self) {
        let mut all = CALLS.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(n) = all.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                all.remove(&self.0);
            }
        }
    }
}
fn calls(home: &Path) -> usize {
    let all = CALLS.lock().unwrap_or_else(PoisonError::into_inner);
    all.get(home).copied().unwrap_or(0)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataFolder {
    pub path: PathBuf,
    /// Where it is when nobody chooses.
    pub usual: PathBuf,
    /// Set from outside (`FORGE_HOME`, Forge Dev): it does not change here.
    pub fixed: bool,
    pub manager: Option<&'static str>,
}

/// `forced`: the entry was started with a folder of its own.
pub fn read(home: &Path, forced: bool) -> DataFolder {
    DataFolder {
        path: home.into(),
        usual: home::default_home().with_file_name(home::folder_name()),
        fixed: forced || !home::chosen().is_ok_and(|c| home::same(&c, home)),
        manager: places::manager(),
    }
}

/// What choosing a folder would do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Target {
    pub path: PathBuf,
    /// Forge's data is already there: it can be used, and nothing is moved.
    pub existing: bool,
}

/// A folder with another name needs more than a `projects` or a `config.toml`, which many folders have: the user's own
/// must never be taken for one of Forge's.
fn has_data(folder: &Path, name: &str) -> bool {
    let (config, projects) = (folder.join("config.toml").is_file(), folder.join("projects"));
    if folder.file_name().is_some_and(|n| n == name) {
        return config || projects.is_dir();
    }
    let used = folder.join("local/core.lock").is_file() || folder.join("activity").is_dir();
    let one = || {
        crate::disk::folders(&projects)
            .iter()
            .any(|p| projects.join(p).join("project.yaml").is_file())
    };
    config && used && one()
}

/// As the disk has it, for the part that exists: links and `..` do not hide that two folders are the same.
fn real(path: &Path) -> PathBuf {
    let path = system::normal(path);
    let there = path.ancestors().find_map(|a| a.canonicalize().ok().map(|r| (a, r)));
    let Some((above, real)) = there else { return path };
    let rest = path.strip_prefix(above).unwrap_or(Path::new(""));
    let whole = if rest.as_os_str().is_empty() {
        real
    } else {
        real.join(rest)
    };
    // Windows' long form, which other programs do not take
    let text = whole.to_string_lossy();
    match (text.strip_prefix(r"\\?\UNC\"), text.strip_prefix(r"\\?\")) {
        (Some(share), _) => format!(r"\\{share}").into(),
        (_, Some(plain)) => plain.into(),
        _ => whole,
    }
}

/// Windows and WSL reach each other's files, but not each other's engine: two would write at the same time.
fn of_the_other_system(path: &Path, windows: bool, wsl: bool) -> bool {
    let p = path.to_string_lossy().to_lowercase();
    if windows {
        return p.starts_with(r"\\wsl$\") || p.starts_with(r"\\wsl.localhost\");
    }
    let mut drive = p.strip_prefix("/mnt/").unwrap_or_default().split('/');
    wsl && drive
        .next()
        .is_some_and(|d| d.len() == 1 && d.as_bytes()[0].is_ascii_lowercase())
}

/// The folder chosen is where `.forge` goes (`.forge-dev` in Forge Dev), unless it is itself one.
pub fn target(home: &Path, given: &str) -> Result<Target> {
    target_as(home, given, home::folder_name())
}
fn target_as(home: &Path, given: &str, name: &str) -> Result<Target> {
    let given = expand(given.trim());
    if !given.is_absolute() {
        return invalid("use a full path to the folder");
    }
    let given = real(&given);
    if given.exists() && !given.is_dir() {
        return invalid(format!("{} is not a folder on this machine", given.display()));
    }
    let itself = given.file_name().is_some_and(|n| n == name) || has_data(&given, name);
    let path = if itself { given } else { given.join(name) };
    if of_the_other_system(&path, cfg!(windows), places::is_wsl()) {
        return Err(Error::new(
            Code::Unsupported,
            "Windows and WSL cannot share one folder of data: turn sync on in both to have the same data",
        ));
    }
    home::check(&path).or_else(invalid)?; // Forge Dev and the real data
    let now = real(home);
    if path == now {
        return invalid("the data is already in this folder");
    }
    if system::holds(&now, &path) || system::holds(&path, &now) {
        return invalid("the new folder and the current one cannot be inside each other");
    }
    let existing = has_data(&path, name);
    let taken = path.exists() && !fs::read_dir(&path).is_ok_and(|mut d| d.next().is_none());
    if taken && !existing {
        return invalid(format!("{} already has other files", path.display()));
    }
    Ok(Target { path, existing })
}

// ---------- the move ----------

/// A file, or a link, with how it was when it was copied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Item {
    path: String,
    size: u64,
    changed: u128,
}
#[derive(Debug, Serialize, Deserialize)]
struct Arrived {
    from: PathBuf,
    items: Vec<Item>,
}

fn item(file: &Path, path: String) -> io::Result<Item> {
    let meta = fs::symlink_metadata(file)?;
    let changed = meta.modified()?.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    Ok(Item {
        path,
        size: meta.len(),
        changed,
    })
}

/// What belongs to the engine that runs, not to the user.
fn is_engines(path: &str) -> bool {
    path.starts_with("local/core.") || path == ARRIVED
}

/// Every folder, and every file and link, by its path with "/".
fn walk(root: &Path, at: &str, folders: &mut Vec<String>, items: &mut Vec<Item>) -> io::Result<()> {
    for entry in fs::read_dir(root.join(at))? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name
            .to_str()
            .ok_or_else(|| io::Error::other(format!("{} has a name that is not text", entry.path().display())))?;
        let path = if at.is_empty() {
            name.into()
        } else {
            format!("{at}/{name}")
        };
        let kind = entry.file_type()?;
        if is_engines(&path) {
        } else if kind.is_dir() {
            folders.push(path.clone());
            walk(root, &path, folders, items)?;
        } else if kind.is_file() || kind.is_symlink() {
            items.push(item(&entry.path(), path)?);
        }
    }
    Ok(())
}

fn copy_link(from: &Path, to: &Path) -> io::Result<()> {
    let goes = fs::read_link(from)?;
    #[cfg(unix)]
    return std::os::unix::fs::symlink(goes, to);
    #[cfg(windows)]
    if from.is_dir() {
        std::os::windows::fs::symlink_dir(goes, to)
    } else {
        std::os::windows::fs::symlink_file(goes, to)
    }
}

fn copy_file(from: &Path, to: &Path) -> io::Result<u64> {
    let mut read = File::open(from)?;
    let meta = read.metadata()?;
    let mut write = File::create_new(to)?;
    let size = io::copy(&mut read, &mut write)?;
    write.set_modified(meta.modified()?)?; // git and the screens look at it
    write.sync_data()?; // the other copy is going away
    fs::set_permissions(to, meta.permissions())?;
    Ok(size)
}

fn copy_all(from: &Path, to: &Path) -> io::Result<()> {
    let (mut folders, mut items) = (Vec::new(), Vec::new());
    walk(from, "", &mut folders, &mut items)?;
    fs::create_dir_all(to)?;
    fs::set_permissions(to, fs::metadata(from)?.permissions())?;
    for f in &folders {
        fs::create_dir(to.join(f))?;
        fs::set_permissions(to.join(f), fs::metadata(from.join(f))?.permissions())?;
    }
    let changed = |path: &str| io::Error::other(format!("{path} changed meanwhile: try again"));
    for i in &items {
        let (old, new) = (from.join(&i.path), to.join(&i.path));
        if old.is_symlink() {
            copy_link(&old, &new)?;
        } else if copy_file(&old, &new)? != i.size {
            return Err(changed(&i.path));
        }
    }
    // another program may write there too: an editor, git
    let (mut folders, mut now) = (Vec::new(), Vec::new());
    walk(from, "", &mut folders, &mut now)?;
    let by_path = |mut all: Vec<Item>| {
        all.sort_by(|a, b| a.path.cmp(&b.path));
        all
    };
    let (items, now) = (by_path(items), by_path(now));
    if let Some((a, _)) = items.iter().zip(&now).find(|(a, b)| a != b) {
        return Err(changed(&a.path));
    }
    if items.len() != now.len() {
        return Err(io::Error::other("a file appeared or went away meanwhile: try again"));
    }
    fs::create_dir_all(to.join("local"))?;
    let arrived = Arrived {
        from: from.into(),
        items,
    };
    fs::write(to.join(ARRIVED), serde_json::to_vec(&arrived)?)
}

/// While it lives, nobody else writes in this home. Undone when what needed it does not end.
pub struct Alone<'a>(&'a Path);
impl Alone<'_> {
    /// It is done: this engine has nothing else to do, and the next one starts from what is there.
    pub fn leave(self) {
        set_stage(self.0, Some(Stage::Moved));
    }
}
impl Drop for Alone<'_> {
    fn drop(&mut self) {
        if !has_moved(self.0) {
            set_stage(self.0, None);
        }
    }
}

/// For what changes the data as a whole: refused while an agent works, and it waits for what is being saved. The one who
/// asks is itself a call.
pub fn alone(home: &Path) -> Result<Alone<'_>> {
    can_act(home, false)?;
    set_stage(home, Some(Stage::Moving));
    let alone = Alone(home);
    let busy = |what: &str| Err(Error::new(Code::Unavailable, what));
    if work::is_going() {
        return busy("an agent is working or a terminal is open: try again when that ends");
    }
    // no turn is taken before these: a sync at work waits for one
    if !sync::wait_idle(home, Duration::from_secs(60)) {
        return busy("the sync is still running: try again when it ends");
    }
    let start = Instant::now();
    while calls(home) > 1 {
        if start.elapsed() > Duration::from_secs(10) {
            return busy("something is still being saved: try again when it ends");
        }
        thread::sleep(Duration::from_millis(20));
    }
    Ok(alone)
}

/// Takes the data to another folder, or uses the one already there. After it this engine must leave.
pub fn change(home: &Path, forced: bool, given: &str, use_existing: bool) -> Result<Target> {
    if read(home, forced).fixed {
        return Err(Error::new(
            Code::Unsupported,
            "this Forge was started with a folder of its own (FORGE_HOME): it does not change here",
        ));
    }
    let to = target(home, given)?;
    if to.existing && !use_existing {
        return Err(Error::new(
            Code::Exists,
            format!(
                "{} already has data of Forge: choose another folder, or say that it is to be used as it is",
                to.path.display()
            ),
        ));
    }
    let alone = alone(home)?;
    let _turn = crate::actions::reading();
    if !to.existing {
        // git keeps the whole path of each one
        if fs::read_dir(home.join("local/worktrees")).is_ok_and(|mut d| d.next().is_some()) {
            return Err(Error::new(
                Code::Unavailable,
                "a construction still has its folder in local/worktrees: finish or stop it first",
            ));
        }
        bring(home, &to.path)?;
    }
    if let Err(e) = home::choose(&to.path) {
        if !to.existing {
            let _ = fs::remove_dir_all(&to.path);
        }
        return Err(e.into());
    }
    alone.leave();
    Ok(to)
}

/// All of it or nothing appears there.
fn bring(home: &Path, to: &Path) -> Result<()> {
    let above = to.parent().unwrap_or(to);
    fs::create_dir_all(above)?;
    let part = above.join(format!(".forge-moving-{}", std::process::id()));
    let done = copy_all(home, &part).and_then(|()| {
        if to.exists() {
            fs::remove_dir(to)?; // empty
        }
        fs::rename(&part, to)
    });
    if done.is_err() {
        let _ = fs::remove_dir_all(&part);
    }
    Ok(done?)
}

// ---------- the old copy ----------

fn take_out(file: &Path) -> io::Result<()> {
    #[cfg(windows)]
    if let Ok(meta) = fs::symlink_metadata(file)
        && meta.permissions().readonly()
    {
        let mut can = meta.permissions();
        #[allow(clippy::permissions_set_readonly_false)] // Windows has only this one
        can.set_readonly(false);
        fs::set_permissions(file, can)?;
    }
    fs::remove_file(file)
}

/// Called by an engine that starts: takes away the copy its data came from, once the engine that was there left. What
/// changed there since stays, and so does whatever did not come. True when nothing is left to do.
pub fn finish(home: &Path, most: Duration) -> bool {
    let note = home.join(ARRIVED);
    let Ok(text) = fs::read(&note) else { return true };
    let Ok(arrived) = serde_json::from_slice::<Arrived>(&text) else {
        return false;
    };
    let old = &arrived.from;
    if old.is_dir() && !home::same(old, home) {
        let start = Instant::now();
        let lock = loop {
            match place::lock(old) {
                Ok(Some(lock)) => break lock,
                _ if start.elapsed() >= most => return false,
                _ => thread::sleep(Duration::from_millis(100)),
            }
        };
        for i in &arrived.items {
            let file = old.join(&i.path);
            if item(&file, i.path.clone()).is_ok_and(|now| now == *i) {
                let _ = take_out(&file);
            }
        }
        drop(lock);
        for name in crate::disk::names(&old.join("local")) {
            if name.starts_with("core.") {
                let _ = fs::remove_file(old.join("local").join(name));
            }
        }
        let _ = fs::remove_file(old.join(ARRIVED));
        remove_empty(old);
    }
    fs::remove_file(note).is_ok()
}

fn remove_empty(folder: &Path) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            remove_empty(&entry.path());
        }
    }
    let _ = fs::remove_dir(folder); // refused when something is in it
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, path: &str, text: &str) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    #[test]
    fn the_folder_goes_inside_the_one_chosen() {
        let place = tempfile::tempdir().unwrap();
        let place = real(place.path());
        let home = place.join("home");
        write(&home, "config.toml", "");
        let to = |p: &str| target_as(&home, &place.join(p).to_string_lossy(), ".forge");
        let at = |p: &str, existing| Target {
            path: place.join(p),
            existing,
        };
        assert_eq!(to("new").unwrap(), at("new/.forge", false));
        assert_eq!(to("new/.forge").unwrap(), at("new/.forge", false));
        write(&place, "used/a.txt", "");
        assert_eq!(to("used").unwrap(), at("used/.forge", false));
        write(&place, "other/.forge/config.toml", "");
        assert_eq!(to("other").unwrap(), at("other/.forge", true));
        assert_eq!(to("other/.forge").unwrap(), at("other/.forge", true));
        write(&place, "taken/.forge/a.txt", "");
        // the user's own folder has things with the same names
        write(&place, "me/projects/other/project.yaml", "");
        write(&place, "me/config.toml", "");
        assert_eq!(to("me").unwrap(), at("me/.forge", false));
        write(&place, "clone/config.toml", "");
        write(&place, "clone/projects/one/project.yaml", "");
        write(&place, "clone/activity/2026-01-01-a.jsonl", "");
        assert_eq!(to("clone").unwrap(), at("clone", true));
        for refused in ["taken", "home", "home/projects", "used/a.txt"] {
            assert!(to(refused).is_err(), "{refused}");
        }
        assert!(target(&home, "a/b").is_err());
        let dev = |p: &str| target_as(&home, &place.join(p).to_string_lossy(), ".forge-dev").unwrap();
        assert_eq!(dev("new"), at("new/.forge-dev", false));
        assert_eq!(dev("other"), at("other/.forge-dev", false), "beside the user's");
        assert_eq!(dev("new/.forge-dev"), at("new/.forge-dev", false));
    }

    #[test]
    fn windows_and_wsl_do_not_share_it() {
        let of = |p: &str, windows, wsl| of_the_other_system(Path::new(p), windows, wsl);
        assert!(of(r"\\wsl.localhost\Ubuntu\home\me\.forge", true, false));
        assert!(of(r"\\wsl$\Ubuntu\home", true, false));
        assert!(!of(r"D:\Data\.forge", true, false));
        assert!(of("/mnt/c/Users/me/.forge", false, true));
        assert!(!of("/mnt/data/.forge", false, true));
        assert!(!of("/mnt/c/.forge", false, false));
    }

    #[test]
    fn the_old_copy_goes_except_what_changed_there() {
        let place = tempfile::tempdir().unwrap();
        let place = real(place.path());
        let (old, new) = (place.join("old"), place.join("disk/.forge"));
        write(&old, "config.toml", "a = 1");
        write(&old, "projects/one/project.yaml", "name: One");
        write(&old, ".git/objects/aa/bb", "object");
        write(&old, "local/core.json", "{}");
        fs::create_dir_all(old.join("projects/empty")).unwrap();
        let object = old.join(".git/objects/aa/bb");
        let mut only_read = fs::metadata(&object).unwrap().permissions();
        only_read.set_readonly(true);
        fs::set_permissions(&object, only_read).unwrap();

        bring(&old, &new).unwrap();
        assert!(!new.join("local/core.json").exists());
        assert!(new.join("projects/empty").is_dir());
        assert!(
            fs::metadata(new.join(".git/objects/aa/bb"))
                .unwrap()
                .permissions()
                .readonly()
        );
        assert_eq!(
            fs::metadata(new.join("config.toml")).unwrap().modified().unwrap(),
            fs::metadata(old.join("config.toml")).unwrap().modified().unwrap()
        );
        assert_eq!(
            fs::read_dir(place.join("disk")).unwrap().count(),
            1,
            "nothing half made"
        );

        write(&old, "config.toml", "a = 1234");
        write(&old, "late.md", "came later");
        assert!(finish(&new, Duration::from_secs(5)));
        assert_eq!(fs::read_to_string(new.join("config.toml")).unwrap(), "a = 1");
        let mut left = crate::disk::names(&old);
        left.sort();
        assert_eq!(left, ["config.toml", "late.md"]);
        assert!(!new.join(ARRIVED).exists());
        take_out(&new.join(".git/objects/aa/bb")).unwrap(); // for the folder of the test to go on Windows
    }

    #[test]
    fn an_old_folder_in_use_stays_for_the_next_time() {
        let place = tempfile::tempdir().unwrap();
        let (old, new) = (place.path().join("old"), place.path().join("new"));
        write(&old, "config.toml", "");
        bring(&old, &new).unwrap();
        let lock = place::lock(&old).unwrap();
        assert!(!finish(&new, Duration::from_millis(50)));
        assert!(old.join("config.toml").exists());
        drop(lock);
        assert!(finish(&new, Duration::from_secs(5)));
        assert!(!old.exists());
    }
}
