//! Updates: releases are GitHub Releases of the code repository, tagged `v<version>`, with the programs of every system and
//! a SHA256SUMS file. An installation is one folder with one version of its programs, so all of them are replaced, or none.
//! A private repository is reached with the `gh` sign-in or GITHUB_TOKEN; a public one needs nothing.

use std::{
    cell::OnceCell,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, PoisonError},
    time::Duration,
};

use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use ureq::{Agent, Body, http::Response};

use crate::{
    clock,
    config::{self, config_file, write_section},
    disk,
    error::*,
    re, system,
};

/// The engine always; the terminal and the app where the user has them.
pub const PROGRAMS: [&str; 3] = ["forge-core", "forge", "forge-app"];

pub fn current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
/// Whether this one came from a release or an install script, which build with FORGE_COMPILED=1; from source, updating is
/// up to git.
pub fn is_installed() -> bool {
    option_env!("FORGE_COMPILED") == Some("1")
}

/// What a program's file is called in a release: "forge-core-linux-x64", "forge-windows-x64.exe". None: not built for
/// this system.
pub fn asset_name(program: &str) -> Option<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        os @ ("linux" | "windows") => os,
        _ => return None,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" if os != "windows" => "arm64",
        _ => return None,
    };
    Some(format!("{program}-{os}-{arch}{}", std::env::consts::EXE_SUFFIX))
}

/// By number: 0.10.0 comes after 0.9.1.
pub fn is_newer(version: &str, than: &str) -> bool {
    let parts = |v: &str| {
        let mut n = v.split(['.', '-']).map(|x| x.parse::<u64>().unwrap_or(0));
        [(); 3].map(|()| n.next().unwrap_or(0))
    };
    parts(version) > parts(than)
}

// ---------- GitHub ----------

#[derive(Debug, Clone, Deserialize)]
pub struct Asset {
    pub name: String,
    /// Its address in the API, which is how a private repository gives it.
    pub url: String,
    pub browser_download_url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Release {
    #[serde(rename = "tag_name")]
    pub tag: String,
    #[serde(rename = "html_url")]
    pub page: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    pub assets: Vec<Asset>,
}
impl Release {
    /// None for what is not a version of Forge: the releases from when it was one program are tagged `core-v…`.
    pub fn version(&self) -> Option<&str> {
        let version = self.tag.strip_prefix('v')?;
        re!(r"^[0-9]+\.[0-9]+\.[0-9]+$").is_match(version).then_some(version)
    }
}

struct Github {
    api: String,
    repo: String,
    agent: Agent,
    token: OnceCell<Option<String>>,
}

fn unreachable<T>(why: impl Into<String>) -> Result<T> {
    Err(Error::new(Code::Unreachable, why))
}

impl Github {
    fn new() -> Self {
        let var = |name: &str, otherwise: &str| system::var(name).unwrap_or_else(|| otherwise.into());
        let config = Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects_will_error(false)
            .user_agent("forge-cli")
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_recv_response(Some(Duration::from_secs(30)));
        Self {
            api: var("FORGE_RELEASE_API", "https://api.github.com"),
            repo: var("FORGE_RELEASE_REPO", "lucasbatiiista/forge"),
            agent: config.build().into(),
            token: OnceCell::new(),
        }
    }

    fn token(&self) -> Option<&str> {
        let ask = || {
            let set = ["GITHUB_TOKEN", "GH_TOKEN"].into_iter().filter_map(system::var);
            set.into_iter().find(|t| !t.is_empty()).or_else(|| {
                let options = system::Options {
                    timeout: Some(Duration::from_secs(3)),
                    ..Default::default()
                };
                let gh = system::run("gh", &["auth", "token"], &options);
                Some(gh.out.trim().to_string()).filter(|t| gh.ok && !t.is_empty())
            })
        };
        self.token.get_or_init(ask).as_deref()
    }

    /// `redirects`: how many to follow.
    fn get(&self, url: &str, accept: &str, token: Option<&str>, redirects: u32, most: u64) -> Option<Response<Body>> {
        let mut request = self.agent.get(url).header("Accept", accept);
        if let Some(token) = token {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
        let config = request.config().max_redirects(redirects);
        config
            .timeout_global(Some(Duration::from_secs(most)))
            .build()
            .call()
            .ok()
    }

    /// `what`: the address inside the repository's releases.
    fn releases<T: serde::de::DeserializeOwned>(&self, what: &str) -> Result<T> {
        let url = format!("{}/repos/{}/releases{what}", self.api, self.repo);
        let ask = |token| match self.get(&url, "application/vnd.github+json", token, 5, 10) {
            Some(answer) => Ok(answer),
            None => unreachable("GitHub did not answer"),
        };
        let mut answer = ask(None)?;
        // a private repository, or too many questions without a name
        if [403, 404].contains(&answer.status().as_u16())
            && let Some(token) = self.token()
        {
            answer = ask(Some(token))?;
        }
        match answer.status().as_u16() {
            200..300 => {}
            404 => {
                return not_found(format!(
                    "no releases reachable at {} (private? sign in with `gh auth login`)",
                    self.repo
                ));
            }
            status => return unreachable(format!("GitHub answered {status}")),
        }
        let read = answer.body_mut().read_json();
        read.or_else(|_| unreachable("GitHub did not answer"))
    }

    fn latest(&self) -> Result<Release> {
        let list: Vec<Release> = self.releases("?per_page=30")?;
        let release = list
            .into_iter()
            .find(|r| !r.draft && !r.prerelease && r.version().is_some());
        release.map_or_else(|| not_found(format!("no v* release at {}", self.repo)), Ok)
    }

    /// Writes it to `to` and returns its SHA-256.
    fn download(&self, asset: &Asset, to: &mut impl Write) -> Result<String> {
        const ANY: &str = "application/octet-stream";
        const LONG: u64 = 300;
        let get = |url: &str, token, redirects| self.get(url, ANY, token, redirects, LONG);
        let mut answer = get(&asset.browser_download_url, None, 10);
        if answer.as_ref().is_some_and(|a| !a.status().is_success())
            && let Some(token) = self.token()
        {
            // a private repository: the API sends to a signed address, which must not get the token
            answer = get(&asset.url, Some(token), 0);
            let next = answer.as_ref().and_then(|a| a.headers().get("location")?.to_str().ok());
            if let Some(next) = next.map(str::to_string) {
                answer = get(&next, None, 10);
            }
        }
        let broken = || Error::new(Code::Unreachable, format!("{}: download failed", asset.name));
        let mut answer = answer.ok_or_else(broken)?;
        if !answer.status().is_success() {
            let status = answer.status().as_u16();
            return unreachable(format!("{}: download answered {status}", asset.name));
        }
        let mut from = answer.body_mut().as_reader();
        let mut hash = Sha256::new();
        let mut part = vec![0; 64 * 1024];
        loop {
            match from.read(&mut part).map_err(|_| broken())? {
                0 => return Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect()),
                n => {
                    hash.update(&part[..n]);
                    to.write_all(&part[..n])?;
                }
            }
        }
    }
}

/// The newest published release.
pub fn latest_release() -> Result<Release> {
    Github::new().latest()
}

// ---------- installing ----------

/// A program with its new version waiting beside it; what is not used in the end goes away.
struct Swap {
    program: PathBuf,
    new: PathBuf,
    /// The version before, until all of them are in place.
    old: Option<PathBuf>,
    /// There was none before.
    fresh: bool,
}
impl Drop for Swap {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.new);
    }
}
impl Swap {
    fn make(&mut self) -> io::Result<()> {
        if !self.program.exists() {
            self.fresh = true;
            return fs::rename(&self.new, &self.program);
        }
        let name = self.program.file_name().unwrap_or_default().to_string_lossy();
        // on Windows, one that still runs since the last update keeps its name
        let old = (1..100)
            .map(|n| self.program.with_file_name(format!(".{name}.old{n}")))
            .find(|p| fs::remove_file(p).is_ok() || !p.exists())
            .ok_or(io::ErrorKind::AlreadyExists)?;
        if cfg!(windows) {
            // a running program cannot be replaced there, but it can be renamed
            fs::rename(&self.program, &old)?;
        } else {
            // the program is never missing: the new one takes its name in one step
            fs::hard_link(&self.program, &old).or_else(|_| fs::copy(&self.program, &old).map(|_| ()))?;
        }
        self.old = Some(old);
        fs::rename(&self.new, &self.program)
    }
    fn undo(&mut self) {
        if self.fresh && !self.new.exists() {
            let _ = fs::remove_file(&self.program);
        }
        if let Some(old) = self.old.take() {
            let _ = fs::rename(&old, &self.program);
            // still there when both names are the same file, which a rename leaves as they are
            let _ = fs::remove_file(old);
        }
    }
}

/// Puts each program in its place: all, or none. `fill` writes one, by its number, into a file.
fn put(programs: Vec<PathBuf>, mut fill: impl FnMut(usize, &mut File) -> Result<()>) -> Result<Vec<PathBuf>> {
    let mut swaps = Vec::new();
    for (n, program) in programs.into_iter().enumerate() {
        let folder = program.parent().unwrap_or(&program).to_path_buf();
        let write = |e: io::Error| match e.kind() {
            io::ErrorKind::PermissionDenied => Error::new(Code::NoAccess, format!("cannot write {}", folder.display())),
            _ => e.into(),
        };
        let name = program.file_name().unwrap_or_default().to_string_lossy();
        let new = folder.join(format!(".{name}-{}.new", std::process::id()));
        fs::create_dir_all(&folder).map_err(write)?;
        swaps.push(Swap {
            program: program.clone(),
            new: new.clone(),
            old: None,
            fresh: false,
        });
        let mut file = File::create(&new).map_err(write)?;
        fill(n, &mut file)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o755)).map_err(write)?;
        }
        file.sync_all().map_err(write)?;
    }
    if let Err(e) = swaps.iter_mut().try_for_each(Swap::make) {
        swaps.iter_mut().rev().for_each(Swap::undo);
        return Err(match e.kind() {
            io::ErrorKind::PermissionDenied => Error::new(Code::NoAccess, "cannot write the folder of the programs"),
            _ => e.into(),
        });
    }
    let done = swaps.iter_mut().map(|s| {
        // the running one stays on Windows, until the next update
        let _ = s.old.take().map(fs::remove_file);
        s.program.clone()
    });
    Ok(done.collect())
}

/// Copies programs, each from the first path to the second.
pub fn place(pairs: &[(PathBuf, PathBuf)]) -> Result<Vec<PathBuf>> {
    let programs = pairs.iter().map(|(_, to)| to.clone()).collect();
    put(programs, |n, file| {
        let from = &pairs[n].0;
        let missing = |_| Error::new(Code::NotFound, format!("{} is not there", from.display()));
        io::copy(&mut File::open(from).map_err(missing)?, file)?;
        Ok(())
    })
}

/// Downloads these programs, checks each against SHA256SUMS, and only then puts them in the folder.
fn download(release: &Release, names: &[&str], folder: &Path) -> Result<Vec<PathBuf>> {
    let github = Github::new();
    let asset = |name: &str| release.assets.iter().find(|a| a.name == name);
    let Some(sums) = asset("SHA256SUMS") else {
        return not_found(format!("no SHA256SUMS in {}", release.tag));
    };
    let mut wanted = Vec::new();
    for name in names {
        let Some(asset) = asset_name(name).and_then(|n| asset(&n)) else {
            let (os, arch) = (std::env::consts::OS, std::env::consts::ARCH);
            return not_found(format!("no {name} for {os}-{arch} in {}", release.tag));
        };
        wanted.push((folder.join(format!("{name}{}", std::env::consts::EXE_SUFFIX)), asset));
    }
    let mut text = Vec::new();
    github.download(sums, &mut text)?;
    let text = String::from_utf8_lossy(&text);
    put(wanted.iter().map(|(p, _)| p.clone()).collect(), |n, file| {
        let asset = wanted[n].1;
        let got = github.download(asset, file)?;
        let mut lines = text.lines().map(|l| l.split_whitespace());
        let want = lines
            .find_map(|mut l| Some((l.next()?, l.next()?)).filter(|(_, n)| n.trim_start_matches('*') == asset.name));
        if want.is_some_and(|(sum, _)| sum.eq_ignore_ascii_case(&got)) {
            return Ok(());
        }
        Err(Error::new(
            Code::BadAnswer,
            format!("{} does not match SHA256SUMS", asset.name),
        ))
    })
}

/// A release's version of every program that `folder` has. Returns those replaced.
pub fn install(release: &Release, folder: &Path) -> Result<Vec<PathBuf>> {
    let is_there = |name: &&str| folder.join(format!("{name}{}", std::env::consts::EXE_SUFFIX)).is_file();
    let names: Vec<&str> = PROGRAMS.into_iter().filter(is_there).collect();
    if names.is_empty() {
        return not_found(format!("no program of Forge in {}", folder.display()));
    }
    download(release, &names, folder)
}

/// More programs of this same version.
pub fn fetch(names: &[&str], folder: &Path) -> Result<Vec<PathBuf>> {
    let release = Github::new().releases(&format!("/tags/v{}", current_version()))?;
    download(&release, names, folder)
}

#[derive(Debug, Clone, Serialize)]
pub struct Updated {
    pub current: String,
    pub latest: String,
    pub newer: bool,
    pub page: String,
    pub updated: bool,
    /// The programs with a new version: those that run have to start again to be it.
    pub replaced: Vec<PathBuf>,
}

/// The whole update: the newest release, and its programs in place of these. One at a time: who asks meanwhile, or again
/// before Forge restarts, gets the same answer. `starting` hears the version before the download.
pub fn apply(starting: impl FnOnce(&str)) -> Result<Updated> {
    // asked before anything is replaced: after it, Linux says that this program was deleted
    static FOLDER: LazyLock<Option<PathBuf>> =
        LazyLock::new(|| Some(std::env::current_exe().ok()?.parent()?.to_path_buf()));
    static DONE: Mutex<Option<Updated>> = Mutex::new(None);
    if !is_installed() {
        return Err(Error::new(
            Code::Unsupported,
            "this forge runs from source: update it with git",
        ));
    }
    let Some(folder) = FOLDER.as_deref() else {
        return not_found("the folder of this program is not known");
    };
    let mut done = DONE.lock().unwrap_or_else(PoisonError::into_inner);
    let release = latest_release()?;
    let latest = release.version().unwrap_or_default();
    if let Some(before) = done.as_ref().filter(|d| d.latest == latest) {
        return Ok(before.clone());
    }
    let mut out = Updated {
        current: current_version().into(),
        latest: latest.into(),
        newer: is_newer(latest, current_version()),
        page: release.page.clone(),
        updated: false,
        replaced: Vec::new(),
    };
    if out.newer {
        starting(latest);
        out.replaced = install(&release, folder)?;
        out.updated = true;
        *done = Some(out.clone());
    }
    Ok(out)
}

// ---------- the check now and then ----------

/// Minutes between two checks.
pub const INTERVALS: [i64; 6] = [30, 60, 360, 720, 1440, 10080];

/// `[updates]` in `config.toml` (it syncs).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    pub check: bool,
    pub interval_minutes: i64,
}

fn interval(v: &Value) -> Option<i64> {
    INTERVALS.into_iter().find(|n| v.as_f64() == Some(*n as f64))
}

pub fn prefs(home: &Path) -> Prefs {
    let file = &config::read(&config_file(home))["updates"];
    Prefs {
        check: file["check"] != false,
        interval_minutes: interval(&file["interval_minutes"]).unwrap_or(1440),
    }
}

/// Changes what the patch has.
pub fn write_prefs(home: &Path, patch: &Value) -> Result<Prefs> {
    let now = prefs(home);
    let check = patch.get("check").map_or(Some(now.check), Value::as_bool);
    let minutes = patch
        .get("intervalMinutes")
        .map_or(Some(now.interval_minutes), interval);
    let (Some(check), Some(interval_minutes)) = (check, minutes) else {
        return invalid("Invalid update preferences.");
    };
    let body = format!("check = {check}\ninterval_minutes = {interval_minutes}");
    write_section(&config_file(home), "updates", &body)?;
    Ok(Prefs {
        check,
        interval_minutes,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    #[serde(flatten)]
    pub prefs: Prefs,
    pub current: &'static str,
    pub compiled: bool,
    pub latest: Option<String>,
    pub newer: bool,
    pub page: Option<String>,
    pub checked_at: Option<String>,
    pub error: Option<String>,
}

/// The last check, in `local/update.json`. A failure is remembered too, so a machine without network does not try again
/// each time someone looks.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Check {
    checked_at: i64,
    latest: Option<String>,
    page: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

/// What Settings and the "new version" notice show. It asks GitHub when `force`, or when the automatic check is on, this
/// Forge can update and the last check is old.
pub fn status(home: &Path, force: bool) -> Status {
    let prefs = prefs(home);
    let file = home.join("local").join("update.json");
    let now = clock::now().timestamp().as_millisecond();
    let mut last: Option<Check> = serde_json::from_str(&disk::text(&file)).ok();
    // found when Forge was one program: its releases are not versions of this one
    last = last.filter(|c| !c.page.as_ref().is_some_and(|p| p.contains("/core-v")));
    // one from the future was written before the clock stepped back
    let fresh = 0..=prefs.interval_minutes * 60_000;
    let is_due = last.as_ref().is_none_or(|c| !fresh.contains(&(now - c.checked_at)));
    if force || prefs.check && is_installed() && is_due {
        let mut check = last.unwrap_or_default();
        check.checked_at = now;
        check.error = None;
        match latest_release() {
            Ok(release) => {
                check.latest = release.version().map(Into::into);
                check.page = Some(release.page);
            }
            Err(e) => check.error = Some(e.message),
        }
        // a home that cannot be written still gets its answer
        let _ = fs::create_dir_all(home.join("local"))
            .and_then(|()| fs::write(&file, format!("{}\n", serde_json::json!(check))));
        last = Some(check);
    }
    let at = |c: &Check| Some(clock::iso_utc(Timestamp::from_millisecond(c.checked_at).ok()?));
    let checked_at = last.as_ref().and_then(at);
    let last = last.unwrap_or_default();
    Status {
        prefs,
        current: current_version(),
        compiled: is_installed(),
        newer: last.latest.as_ref().is_some_and(|v| is_newer(v, current_version())),
        latest: last.latest,
        page: last.page,
        checked_at,
        error: last.error,
    }
}
