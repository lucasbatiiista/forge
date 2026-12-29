//! Issues as the start of an intent, read through the user's own `gh` and `glab`: Forge asks for no credential and stores
//! none. Only commands that read are ever run. What an issue says was written by other people: it is material, never
//! instructions.

use std::{path::Path, time::Duration};

use serde_json::{Value, json};

use super::{
    intents::list_intents,
    issue_link::{IssueLink, issue_link},
    types::*,
};
use crate::{
    error::*,
    formats::yaml,
    projects::settings,
    re, system,
    text::{collate, cut, len, one_line, trim},
};

#[derive(Debug, Clone)]
pub struct IssueSnapshot {
    pub kind: Host,
    pub url: String,
    pub number: i64,
    pub title: String,
    pub text: String,
}

const TIMEOUT: Duration = Duration::from_secs(25);
const LIST_MAX: &str = "50";
const NOTES: usize = 100;
const NOTE_PAGES: usize = 5;
/// What an agent can read in one answer; a longer discussion is cut, and says so.
const TEXT_MAX: usize = 100_000;

impl Host {
    /// The program that reaches it.
    pub fn tool(self) -> &'static str {
        match self {
            Self::Github => "gh",
            Self::Gitlab => "glab",
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Github => "GitHub",
            Self::Gitlab => "GitLab",
        }
    }
    fn install(self) -> &'static str {
        match self {
            Self::Github => "https://cli.github.com",
            Self::Gitlab => "https://gitlab.com/gitlab-org/cli#installation",
        }
    }
}

// ---------- links ----------

pub fn parse_issue_link(link: &Value) -> Result<IssueLink> {
    link.as_str().and_then(issue_link).map_or_else(
        || invalid("this is not the link of a GitHub or GitLab issue, like https://github.com/owner/repo/issues/12"),
        Ok,
    )
}
pub fn same_issue(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

// ---------- the tools ----------

struct Ran {
    exit: i32,
    out: String,
    why: String,
}
/// None: it was ended, by its time or by someone.
const CUT: i32 = 124;

/// What a tool is asked, and about what. `trusted`: the server is public or one of the project's repos.
struct Ask<'a> {
    kind: Host,
    host: &'a str,
    what: &'a str,
    trusted: bool,
}

fn run(kind: Host, args: &[&str], trusted: bool) -> Ran {
    let mut env = vec![
        ("NO_COLOR", Some("1")),
        ("GH_PROMPT_DISABLED", Some("1")),
        ("GH_NO_UPDATE_NOTIFIER", Some("1")),
        ("GLAB_CHECK_UPDATE", Some("false")),
        ("NO_PROMPT", Some("1")),
    ];
    if !trusted {
        // They carry a token for whatever server a command names: a link must not send them to a stranger.
        let tokens = [
            "GH_ENTERPRISE_TOKEN",
            "GITHUB_ENTERPRISE_TOKEN",
            "GITLAB_TOKEN",
            "GITLAB_ACCESS_TOKEN",
            "OAUTH_TOKEN",
        ];
        env.extend(tokens.map(|k| (k, None)));
    }
    // a neutral folder: both tools look at the git repo they are in
    let options = system::Options {
        cwd: Some(&std::env::temp_dir()),
        env: &env,
        timeout: Some(TIMEOUT),
        ..system::Options::default()
    };
    let r = system::run(kind.tool(), args, &options);
    Ran {
        exit: r.code.unwrap_or(CUT),
        out: r.out,
        why: r.why,
    }
}
fn is_logged_in(kind: Host, host: &str, trusted: bool) -> bool {
    run(kind, &["auth", "status", "--hostname", host], trusted).exit == 0
}

/// Which of the three is missing: the tool, the login or the access; anything else is passed on as it came.
fn refusal(at: &Ask, r: &Ran) -> Error {
    let Ask { kind, host, what, .. } = at;
    let tool = kind.tool();
    let hinted = |code, message, hint| Error {
        hint: Some(hint),
        ..Error::new(code, message)
    };
    let said = if r.why.is_empty() { trim(&r.out) } else { &r.why };
    let offline = re!("(?i)error connecting|dial tcp|no such host|timeout|timed out|connection refused");
    if r.exit == CUT || offline.is_match(said) {
        let message = format!("could not reach {host}; check the connection and try again");
        return Error::new(Code::Unavailable, message);
    }
    if !is_logged_in(*kind, host, at.trusted) {
        let login = format!("{tool} auth login --hostname {host}");
        let message = format!("{tool} is not logged in to {host}; run: {login}");
        return hinted(Code::NotLoggedIn, message, login);
    }
    if re!("(?i)404|403|401|not found|could not resolve|forbidden|unauthorized|SAML").is_match(said) {
        let check = format!("{tool} auth status --hostname {host}");
        let message = format!(
            "{what} does not exist, or your {} login cannot see it; to check the account, run: {check}",
            kind.name()
        );
        return hinted(Code::NoAccess, message, check);
    }
    let line = said.split('\n').map(trim).find(|l| !l.is_empty());
    let line = line.map_or_else(|| format!("exit {}", r.exit), |l| cut(l, 300).to_string());
    Error::new(Code::Unavailable, format!("{tool} could not read {what}: {line}"))
}

fn need_tool(kind: Host) -> Result<()> {
    if system::has_program(kind.tool()) {
        return Ok(());
    }
    let (name, tool, install) = (kind.name(), kind.tool(), kind.install());
    Err(Error {
        hint: Some(install.into()),
        ..Error::new(
            Code::ToolMissing,
            format!("{name} issues are read with {tool}, which is not installed; see {install}"),
        )
    })
}

fn ask(args: &[&str], at: &Ask) -> Result<Value> {
    let r = run(at.kind, args, at.trusted);
    if r.exit != 0 {
        return Err(refusal(at, &r));
    }
    serde_json::from_str(&r.out).map_err(|_| {
        let tool = at.kind.tool();
        Error::new(
            Code::Unavailable,
            format!("{tool} answered something Forge does not understand; update it"),
        )
    })
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().into()
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn labels(v: &Value) -> Vec<String> {
    let name = |l: &Value| text(if l.is_string() { l } else { &l["name"] });
    list(v).iter().map(name).filter(|l| !l.is_empty()).collect()
}

// ---------- one issue ----------

struct Comment {
    author: String,
    at: String,
    body: String,
}

/// `head`: what goes above its text. `unread`: there are more comments than those.
fn snapshot(
    link: &IssueLink,
    title: &str,
    body: &Value,
    mut head: Value,
    comments: &[Comment],
    unread: bool,
) -> IssueSnapshot {
    let clean = |s: &str| trim(&s.replace("\r\n", "\n").replace('\r', "\n")).to_string();
    let title = Some(one_line(title)).filter(|t| !t.is_empty());
    let title = title.unwrap_or_else(|| format!("#{}", link.number));
    let mut text = clean(body.as_str().unwrap_or_default());
    if len(&text) > TEXT_MAX {
        text = format!("{}\n\n(cut here: the description is longer)", cut(&text, TEXT_MAX));
    }
    if !comments.is_empty() {
        text += &format!("\n\n## Comments ({})", comments.len());
    }
    let mut size = len(&text);
    for (n, c) in comments.iter().enumerate() {
        let author = if c.author.is_empty() { "?" } else { &c.author };
        let part = format!("\n\n### {author} · {}\n\n{}", cut(&c.at, 10), clean(&c.body));
        size += len(&part);
        if size > TEXT_MAX {
            let left = comments.len() - n;
            text += &format!("\n\n({left} more comments were left out; they are in the issue)");
            break;
        }
        text += &part;
    }
    if unread {
        text += "\n\n(the discussion goes on: later comments were left out; they are in the issue)";
    }
    head["url"] = json!(link.url);
    head["title"] = json!(title);
    IssueSnapshot {
        kind: link.kind,
        url: link.url.clone(),
        number: link.number,
        title,
        text: format!("---\n{}\n---\n\n{}\n", trim(&yaml::stringify(&head)), trim(&text)),
    }
}
fn head(state: &Value, author: &Value, created: &Value, all: &Value) -> Value {
    json!({
        "url": "", "title": "", "state": text(state).to_lowercase(), "author": text(author), "created": text(created),
        "labels": labels(all),
    })
}

/// Title, description, labels and comments as they are now; later changes to the issue do not reach it.
pub fn fetch_issue(home: &Path, project: &str, link: &IssueLink) -> Result<IssueSnapshot> {
    need_tool(link.kind)?;
    let repos = settings::read(home, project)?.repos;
    let known = repos.iter().any(|r| r.key.split('/').next() == Some(&link.host));
    let at = Ask {
        kind: link.kind,
        host: &link.host,
        what: &link.url,
        trusted: known || ["github.com", "gitlab.com"].contains(&link.host.as_str()),
    };
    if link.kind == Host::Github {
        let fields = "number,title,body,state,labels,comments,author,createdAt,url";
        let i = ask(&["issue", "view", &link.url, "--json", fields], &at)?;
        // gh answers a pull request too
        if text(&i["url"]).contains("/pull/") {
            return invalid(format!("#{} is a pull request, not an issue", link.number));
        }
        let comment = |c: &Value| Comment {
            author: text(&c["author"]["login"]),
            at: text(&c["createdAt"]),
            body: text(&c["body"]),
        };
        let comments: Vec<Comment> = list(&i["comments"]).iter().map(comment).collect();
        let head = head(&i["state"], &i["author"]["login"], &i["createdAt"], &i["labels"]);
        return Ok(snapshot(link, &text(&i["title"]), &i["body"], head, &comments, false));
    }
    let mut issue = Value::Null;
    let mut comments: Vec<Comment> = Vec::new();
    let mut unread = false;
    for page in 1..=NOTE_PAGES {
        let (size, page) = (NOTES.to_string(), page.to_string());
        let mut args = vec!["issue", "view", &link.url, "--output", "json", "--comments"];
        args.extend(["--per-page", &size, "--page", &page]);
        let got = ask(&args, &at)?;
        let notes = list(&got["Notes"]);
        comments.extend(notes.iter().filter(|n| n["system"] != true).map(|n| Comment {
            author: text(&n["author"]["username"]),
            at: text(&n["created_at"]),
            body: text(&n["body"]),
        }));
        unread = notes.len() == NOTES;
        if issue.is_null() {
            issue = got;
        }
        if !unread {
            break;
        }
    }
    comments.sort_by(|a, b| collate(&a.at, &b.at));
    let i = &issue;
    let head = head(&i["state"], &i["author"]["username"], &i["created_at"], &i["labels"]);
    let title = text(&i["title"]);
    Ok(snapshot(link, &title, &i["description"], head, &comments, unread))
}

// ---------- the open issues of a project ----------

/// By the server's name; one with neither in it belongs to the tool that is logged in there.
fn source_of(host: &str) -> Option<Host> {
    if re!(r"(^|\.)github(?-u:\b)").is_match(host) {
        return Some(Host::Github);
    }
    if re!(r"(^|\.)gitlab(?-u:\b)").is_match(host) {
        return Some(Host::Gitlab);
    }
    let works = |kind: &Host| system::has_program(kind.tool()) && is_logged_in(*kind, host, true);
    [Host::Gitlab, Host::Github].into_iter().find(works)
}

fn open_issues(kind: Host, key: &str, q: &str) -> Result<Vec<IssueItem>> {
    need_tool(kind)?;
    let url = format!("https://{key}");
    let at = Ask {
        kind,
        host: key.split('/').next().unwrap_or_default(),
        what: key,
        trusted: true,
    };
    let search = format!("--search={q}");
    let mut args = vec!["issue", "list", "-R", &url];
    let (number, place, updated) = match kind {
        Host::Github => {
            args.extend(["--state", "open", "--limit", LIST_MAX]);
            args.extend(["--json", "number,title,url,labels,updatedAt"]);
            ("number", "issues", "updatedAt")
        }
        Host::Gitlab => {
            args.extend(["--per-page", LIST_MAX, "--output", "json"]);
            ("iid", "-/issues", "updated_at")
        }
    };
    if !q.is_empty() {
        args.push(&search);
    }
    let one = |i: &Value| {
        let number = i[number].as_i64().unwrap_or(0);
        IssueItem {
            number,
            title: text(&i["title"]),
            url: format!("{url}/{place}/{number}"),
            labels: labels(&i["labels"]),
            updated: text(&i[updated]),
            intent: None,
        }
    };
    Ok(list(&ask(&args, &at)?).iter().map(one).collect())
}

/// The open issues of the project's repos, the latest first; a repo that cannot be read says why, and the others still show.
pub fn list_issues(home: &Path, project: &str, query: Option<&str>) -> Result<Vec<IssueRepo>> {
    let q = one_line(query.unwrap_or_default());
    let q = cut(&q, 200).to_string();
    let repos = settings::read(home, project)?.repos;
    let mut active = list_intents(home, project)?;
    active.retain(|i| i.status == Status::Active && i.invalid.is_none());
    let intent_of = |url: &str| {
        let from = |i: &&IntentView| i.origin.issue().is_some_and(|(_, o)| same_issue(&o.url, url));
        active.iter().find(from).map(|i| i.id.clone())
    };
    let read = |r: settings::Repo| {
        let q = q.clone();
        system::spawn(move || {
            let kind = source_of(r.key.split('/').next().unwrap_or_default())?;
            let (issues, error) = match open_issues(kind, &r.key, &q) {
                Ok(issues) => (issues, None),
                // a repo with its issues turned off has none
                Err(e) if re!("(?i)disabled issues").is_match(&e.message) => (Vec::new(), None),
                Err(e) => (Vec::new(), Some(e)),
            };
            Some(IssueRepo {
                name: r.name,
                kind,
                repo: r.key,
                issues,
                error: error.map(|e| IssueError {
                    code: e.code.as_str(),
                    message: e.message,
                    hint: e.hint,
                }),
            })
        })
    };
    let reading: Vec<_> = repos.into_iter().map(read).collect();
    let mut found: Vec<IssueRepo> = reading.into_iter().filter_map(|t| t.join().ok()?).collect();
    for i in found.iter_mut().flat_map(|r| &mut r.issues) {
        i.intent = intent_of(&i.url);
    }
    Ok(found)
}

/// For the page: the text without its header and hidden comments. The page never loads its images: other people's text
/// would tell their servers who opened it, and when.
pub fn issue_to_show(file: &str) -> String {
    let body = re!(r"(?s)^---\n.*?\n---\n").replace(file, "");
    trim(&re!(r"(?s)<!--.*?-->").replace_all(&body, "")).into()
}
