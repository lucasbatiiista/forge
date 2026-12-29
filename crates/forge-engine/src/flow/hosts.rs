//! GitHub and GitLab through the user's own `gh` and `glab`, for what the construction and the closing do there: a private
//! repo, and the merge or pull request of an intent. Forge asks for no token. Each of these is done by an act of the user.

use std::{
    collections::HashMap,
    path::Path,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::Value;

use super::{
    repo_docs::git_env,
    types::{Host, said},
    units::held,
};
use crate::{
    error::*,
    projects::settings::repo_key,
    re,
    system::{self, Options},
    text::{cut, len, trim},
};

/// What it wrote, or why it did not work.
fn tool(cwd: &Path, host: Host, args: &[&str], input: Option<&str>) -> Result<std::result::Result<String, String>> {
    let (name, tool) = (host.name(), host.tool());
    if !system::has_program(tool) {
        return invalid(format!("{name} needs {tool}, which is not installed on this machine"));
    }
    let env = git_env(&[("GH_PROMPT_DISABLED", "1"), ("NO_PROMPT", "1"), ("NO_COLOR", "1")]);
    let options = Options {
        cwd: Some(cwd),
        input: input.map(str::as_bytes),
        timeout: Some(Duration::from_secs(60)),
        ..Options::default()
    };
    let r = system::with_env(env, || system::run(tool, args, &options));
    let out = trim(&r.out).to_string();
    if r.ok {
        return Ok(Ok(out));
    }
    let why = if r.why.is_empty() { out } else { r.why };
    let start = cut(&why, len(&why).saturating_sub(600)).len();
    Ok(Err(why[start..].into()))
}
fn must(cwd: &Path, host: Host, args: &[&str], input: Option<&str>) -> Result<String> {
    tool(cwd, host, args, input)?.or_else(|why| {
        let why = if why.is_empty() { "it did not say why" } else { &why };
        invalid(format!("{} did not work: {why}", host.tool()))
    })
}

fn site(remote: &str) -> Option<String> {
    repo_key(remote)?.split('/').next().map(Into::into)
}
/// Where a remote is, when it is one of the two: an own GitLab says so in its name.
pub fn host_of(remote: &str) -> Option<Host> {
    let site = site(remote)?;
    if re!(r"(^|\.)github\.").is_match(&site) {
        Some(Host::Github)
    } else {
        re!(r"(^|\.)gitlab\.").is_match(&site).then_some(Host::Gitlab)
    }
}
fn need_host(remote: &str) -> Result<Host> {
    host_of(remote).map_or_else(|| invalid("this repo is not on GitHub or GitLab"), Ok)
}

/// The user is signed in there with the tool; asked again only after a while. `remote`: empty for the public one.
pub fn can_use(host: Host, remote: &str) -> bool {
    type Seen = HashMap<(String, Option<String>), (Instant, bool)>;
    static SEEN: LazyLock<Mutex<Seen>> = LazyLock::new(Mutex::default);
    let site = site(remote).unwrap_or_else(|| format!("{host}.com"));
    let key = (site.clone(), system::var("PATH"));
    let had = held(&SEEN).get(&key).copied();
    if let Some((_, ok)) = had.filter(|(at, _)| at.elapsed() < Duration::from_secs(60)) {
        return ok;
    }
    let asked = tool(
        &std::env::temp_dir(),
        host,
        &["auth", "status", "--hostname", &site],
        None,
    );
    let ok = matches!(asked, Ok(Ok(_)));
    held(&SEEN).insert(key, (Instant::now(), ok));
    ok
}

/// A private repo under the user's account, as the remote of this one. The branch goes up right after.
pub fn create_there(dir: &Path, host: Host, name: &str) -> Result<()> {
    let folder = dir.to_string_lossy();
    let more = match host {
        Host::Github => ["--source", &*folder, "--remote", "origin"],
        Host::Gitlab => ["--remoteName", "origin", "--defaultBranch", "main"],
    };
    let args = [&["repo", "create", name, "--private"], &more[..]].concat();
    must(dir, host, &args, None).map(drop)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestState {
    Open,
    Merged,
    Closed,
}
/// A merge or pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Request {
    pub url: String,
    pub state: RequestState,
}
/// The repo as each tool names it, whatever the way its remote is written.
fn place(host: Host, remote: &str) -> String {
    let key = repo_key(remote).unwrap_or_default();
    match host {
        Host::Github => key,
        Host::Gitlab => format!("https://{key}"),
    }
}
/// `glab` takes the number of one, not its address.
fn number(which: &str) -> &str {
    let found = re!("/merge_requests/([0-9]+)").captures(which);
    found.and_then(|m| m.get(1)).map_or(which, |m| m.as_str())
}

pub struct NewRequest<'a> {
    pub from: &'a str,
    pub into: &'a str,
    pub title: &'a str,
    pub text: &'a str,
}
/// Its address; the one already open for that branch, when there is.
pub fn open_request(dir: &Path, remote: &str, r: &NewRequest) -> Result<String> {
    let host = need_host(remote)?;
    let there = || request_of(dir, remote, r.from);
    if let Some(open) = there()?.filter(|x| x.state == RequestState::Open) {
        return Ok(open.url);
    }
    let at = place(host, remote);
    let out = match host {
        Host::Github => {
            let args = ["pr", "create", "-R", &at, "--base", r.into, "--head", r.from];
            let args = [&args[..], &["--title", r.title, "--body-file", "-"]].concat();
            must(dir, host, &args, Some(r.text))?
        }
        Host::Gitlab => {
            let args = [
                "mr",
                "create",
                "-R",
                &at,
                "--target-branch",
                r.into,
                "--source-branch",
                r.from,
            ];
            let args = [&args[..], &["--title", r.title, "--description", r.text, "--yes"]].concat();
            must(dir, host, &args, None)?
        }
    };
    if let Some(url) = re!(r"https?://\S+").find(&out) {
        return Ok(url.as_str().into());
    }
    match there()?.filter(|x| !x.url.is_empty()) {
        Some(x) => Ok(x.url),
        None => invalid(format!("{} did not say where it opened the merge request", host.tool())),
    }
}

/// By its branch, or by its address.
pub fn request_of(dir: &Path, remote: &str, which: &str) -> Result<Option<Request>> {
    let host = need_host(remote)?;
    let at = place(host, remote);
    let args = match host {
        Host::Github => ["pr", "view", which, "-R", &at, "--json", "url,state"],
        Host::Gitlab => ["mr", "view", number(which), "-R", &at, "--output", "json"],
    };
    let Ok(out) = tool(dir, host, &args, None)? else {
        return Ok(None);
    };
    let Ok(v) = serde_json::from_str::<Value>(&out) else {
        return Ok(None);
    };
    let state = said(v.get("state")).to_lowercase();
    Ok(v.is_object().then(|| Request {
        url: [&v["url"], &v["web_url"]]
            .iter()
            .find_map(|u| u.as_str())
            .unwrap_or_default()
            .into(),
        state: if state == "merged" {
            RequestState::Merged
        } else if state.starts_with("open") {
            RequestState::Open
        } else {
            RequestState::Closed
        },
    }))
}

/// Only what was read: another commit on the branch is refused there.
pub fn merge_request(dir: &Path, remote: &str, url: &str, head: &str) -> Result<()> {
    let host = need_host(remote)?;
    let at = place(host, remote);
    let args = match host {
        Host::Github => vec!["pr", "merge", url, "--merge", "--match-head-commit", head],
        Host::Gitlab => {
            let args = ["mr", "merge", number(url), "-R", &at, "--sha", head];
            [&args[..], &["--auto-merge=false", "--yes"]].concat()
        }
    };
    must(dir, host, &args, None).map(drop)
}
