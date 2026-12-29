//! Where the requirements of a project's intents go, when in one of its repos.

use serde::Serialize;

use crate::{error::*, re, text::len};

/// One of the project's repos, by key, and the folder of each intent in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Documents {
    pub repo: String,
    pub path: String,
}
pub const PATH: &str = "docs/intents/{id}-{slug}";

pub fn fill_path(path: &str, id: &str, slug: &str) -> String {
    path.replace("{id}", id).replace("{slug}", slug)
}

/// A folder inside the repo, with the intent's number: two intents never share one.
pub fn check_template(path: Option<&str>) -> Result<String> {
    let Some(path) = path.filter(|p| !p.is_empty()) else {
        return Ok(PATH.into());
    };
    let path = crate::text::trim(path).trim_end_matches('/');
    let bad = path
        .split('/')
        .any(|p| matches!(p, "" | "." | "..") || p.eq_ignore_ascii_case(".git"));
    if bad || len(path) > 200 || !re!(r"^[\p{L}\p{N} ._/{}-]+$").is_match(path) {
        return invalid(format!("the folder is a path inside the repo, like {PATH}"));
    }
    let rest = path.replacen("{id}", "", 1).replace("{slug}", "");
    if path.matches("{id}").count() != 1 || rest.contains(['{', '}']) {
        return invalid("the folder needs {id} once, the intent's number, and can have {slug}, its name");
    }
    Ok(path.into())
}

/// The project's only repo, or the one for documents when there are several; `repos`: the name and the key of each.
pub fn suggested_repo<'a>(repos: &[(&'a str, &'a str)]) -> Option<(&'a str, &'a str)> {
    if let [only] = repos {
        return Some(*only);
    }
    let docs = |s: &str| re!(r"(?i)(^|[-_./])(docs?|documentation|documentacao)$").is_match(s);
    repos.iter().find(|(name, key)| docs(name) || docs(key)).copied()
}
