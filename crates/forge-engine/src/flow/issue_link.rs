//! The link of an issue, on github.com, gitlab.com or a company's own server. Its format tells which tool reads it.

use url::{Position, Url};

use super::types::Host;
use crate::{re, text::trim};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssueLink {
    pub kind: Host,
    pub host: String,
    pub repo: String,
    pub number: i64,
    pub url: String,
}

pub fn issue_link(link: &str) -> Option<IssueLink> {
    let u = Url::parse(trim(link)).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some_and(|p| !p.is_empty()) {
        return None;
    }
    let host = u[Position::BeforeHost..Position::AfterPort].to_lowercase();
    let lab = re!(
        r"^/([A-Za-z0-9_.][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_.][A-Za-z0-9_.-]*)+)/-/(?:issues|work_items)/([0-9]{1,10})/?$"
    );
    let hub = re!(r"^/([A-Za-z0-9_.][A-Za-z0-9_.-]*/[A-Za-z0-9_.][A-Za-z0-9_.-]*)/issues/([0-9]{1,10})/?$");
    let (kind, m, other, place) = match lab.captures(u.path()) {
        Some(m) => (Host::Gitlab, m, "github.com", "-/issues"),
        None => (Host::Github, hub.captures(u.path())?, "gitlab.com", "issues"),
    };
    if host == other {
        return None;
    }
    let (repo, number) = (m[1].to_string(), m[2].parse().ok()?);
    Some(IssueLink {
        kind,
        url: format!("https://{host}/{repo}/{place}/{number}"),
        host,
        repo,
        number,
    })
}
