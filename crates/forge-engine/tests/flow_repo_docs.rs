//! Documents in a repo: nothing of the user's moves, no hook runs, no `GIT_*` of someone else counts, and what another
//! machine sees before the commits arrive.
#![cfg(unix)]

use std::{
    env, fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{self, Command},
    sync::Arc,
};

use forge_engine::{
    error::Result,
    flow::{
        intents::{create_intent, get_intent, start_stage},
        prd::{decide_doc, read_doc, submit_doc},
        rounds::close_interview,
        types::{Actor, DocKind, DocView, IntentView},
    },
    projects::{project, settings},
    system,
};
use serde_json::json;

const P: &str = "one";
const PRD: &str = "# P\n\n## 1. Problem\n\nA.\n\n## 2. Who\n\nB.\n\n## 3. Goals\n\nC.\n\n## 4. What\n\n- **R1 · Total**\n  \
    - **C1** · It shows.\n\n## 5. Out\n\nD.\n\n## 6. Risks\n\nE.\n\n## 7. Open\n\nF.\n";

fn git(dir: &Path, args: &[&str]) -> String {
    let mut c = Command::new("git");
    for (k, _) in env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("GIT_")) {
        c.env_remove(k);
    }
    let out = c.arg("-C").arg(dir).args(args).output().unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}
fn branch(name: &str) -> String {
    format!("feat/{name}/intent")
}

/// A home, a repo and its remote.
struct Place {
    root: PathBuf,
    home: PathBuf,
    repo: PathBuf,
}
impl Place {
    fn new(name: &str) -> Self {
        let root = env::temp_dir().join(format!("forge-flow-repo-{}-{name}", process::id()));
        let _ = fs::remove_dir_all(&root);
        let (home, repo) = (root.join("home"), root.join("repo"));
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        identity(&repo);
        for f in ["a.txt", "b.txt"] {
            fs::write(repo.join(f), "one\n").unwrap();
        }
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "first"]);
        git(&root, &["clone", "-q", "--bare", "repo", "bare.git"]);
        git(&repo, &["remote", "add", "origin", "../bare.git"]);
        git(&repo, &["fetch", "-q"]);
        project::create(&home, &json!({ "id": P, "name": "One" })).unwrap();
        let place = Self { root, home, repo };
        place.uses(&place.home, &place.repo);
        place
    }
    fn uses(&self, home: &Path, repo: &Path) {
        let repos = json!([{ "name": "docs", "remote": "https://example.com/a/docs", "path": repo }]);
        settings::write(home, P, &json!({ "repos": repos, "folder": repo }), &[]).unwrap();
        settings::write(home, P, &json!({ "documents": { "repo": "docs" } }), &[]).unwrap();
    }
    /// An intent at its requirements.
    fn writing(&self) -> String {
        let (ui, agent) = (Actor::new("ui"), Actor::new("claude-code"));
        let input = json!({ "title": "See the month", "profile": "feature", "type": "feat" });
        let name = create_intent(&self.home, P, &input, &ui, None).unwrap().intent.name;
        start_stage(&self.home, P, &name, &agent).unwrap();
        close_interview(&self.home, P, &name, &agent).unwrap();
        start_stage(&self.home, P, &name, &agent).unwrap();
        name
    }
}
impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn identity(repo: &Path) {
    git(repo, &["config", "user.name", "Dev"]);
    git(repo, &["config", "user.email", "dev@example.com"]);
}
fn submit(home: &Path, name: &str, text: &str, base: i64) -> Result<IntentView> {
    let input = json!({ "text": text, "base": base });
    submit_doc(home, P, name, DocKind::Prd, &input, &Actor::new("claude-code"))
}
fn approve(home: &Path, name: &str, version: i64) {
    decide_doc(
        home,
        P,
        name,
        DocKind::Prd,
        &json!({ "version": version }),
        &Actor::new("ui"),
    )
    .unwrap();
}
fn doc(home: &Path, name: &str) -> DocView {
    get_intent(home, P, name).unwrap().requirements.unwrap()
}

#[test]
fn a_version_is_a_commit_and_nothing_of_the_user_moves() {
    let at = Place::new("still");
    let repo = &at.repo;
    git(repo, &["checkout", "-qb", "feat/mine"]);
    git(repo, &["commit", "-q", "--allow-empty", "-m", "mine"]);
    fs::write(repo.join("a.txt"), "staged\n").unwrap();
    git(repo, &["add", "a.txt"]);
    fs::write(repo.join("b.txt"), "not staged\n").unwrap();
    fs::write(repo.join("c.txt"), "untracked\n").unwrap();
    let see = || {
        let files = ["a.txt", "b.txt", "c.txt", ".git/index", ".git/HEAD"].map(|f| fs::read(repo.join(f)).unwrap());
        (
            files,
            git(repo, &["rev-parse", "feat/mine", "main"]),
            repo.join("docs").exists(),
        )
    };
    let before = see();
    let name = at.writing();
    submit(&at.home, &name, PRD, 0).unwrap();
    submit(&at.home, &name, &PRD.replace("It shows.", "It shows the total."), 1).unwrap();
    approve(&at.home, &name, 2);
    assert!(see() == before);

    // from the default branch, not from the one the user is on, by who the repo says, and not sent anywhere
    let b = branch(&name);
    assert_eq!(
        git(repo, &["rev-parse", &format!("{b}~2")]),
        git(repo, &["rev-parse", "main"])
    );
    assert_eq!(
        git(repo, &["log", "-1", "--format=%an <%ae>", &b]),
        "Dev <dev@example.com>"
    );
    assert_eq!(
        git(repo, &["diff", "--name-only", "main", &b]),
        format!("docs/intents/{name}/prd.md")
    );
    assert_eq!(git(&at.root.join("bare.git"), &["branch", "--list", &b]), "");
    let own = at.home.join("projects").join(P).join("work").join(&name);
    assert!(!own.join("prd.md").exists() && !own.join("versions").exists());
}

#[test]
fn no_hook_runs_and_a_git_dir_of_someone_else_changes_nothing() {
    let at = Place::new("hooks");
    let hooks = at.repo.join(".git/hooks");
    fs::create_dir_all(&hooks).unwrap();
    for h in ["pre-commit", "post-commit", "reference-transaction"] {
        let script = format!("#!/bin/sh\ntouch '{}'\nexit 1\n", at.root.join("hook-ran").display());
        fs::write(hooks.join(h), script).unwrap();
        fs::set_permissions(hooks.join(h), fs::Permissions::from_mode(0o755)).unwrap();
    }
    let name = at.writing();
    let other = at.root.join("other");
    fs::create_dir(&other).unwrap();
    git(&other, &["init", "-q"]);
    let mut vars = (*system::env()).clone();
    vars.insert("GIT_DIR".into(), other.join(".git").display().to_string());
    system::with_env(Arc::new(vars), || submit(&at.home, &name, PRD, 0)).unwrap();
    assert!(!at.root.join("hook-ran").exists());
    let file = format!("{}:docs/intents/{name}/prd.md", branch(&name));
    assert_eq!(git(&at.repo, &["show", &file]), PRD.trim());
    assert_eq!(git(&other, &["for-each-ref"]), "");
}

#[test]
fn on_another_machine_the_intent_arrives_before_its_commit_and_the_approval_stays() {
    let at = Place::new("machines");
    let name = at.writing();
    submit(&at.home, &name, PRD, 0).unwrap();
    approve(&at.home, &name, 1);

    // the other one gets Forge's files, and has a copy of the repo of its own
    let (home, repo) = (at.root.join("home2"), at.root.join("repo2"));
    git(&at.root, &["clone", "-q", "bare.git", "repo2"]);
    identity(&repo);
    fs::create_dir(&home).unwrap();
    let copied = Command::new("cp")
        .arg("-r")
        .arg(at.home.join("projects"))
        .arg(&home)
        .status()
        .unwrap();
    assert!(copied.success());
    at.uses(&home, &repo);

    let d = doc(&home, &name);
    assert!(d.missing.is_some() && d.approved.is_some(), "{d:?}");
    assert!(read_doc(&home, P, &name, DocKind::Prd, &json!({})).is_err());
    let v2 = PRD.replace("It shows.", "It shows the total.");
    assert!(submit(&home, &name, &v2, 1).is_err());

    // sent and fetched, by the user
    let b = branch(&name);
    git(&at.repo, &["push", "-q", "origin", &b]);
    git(&repo, &["fetch", "-q"]);
    let d = doc(&home, &name);
    assert!(d.missing.is_none() && d.approved.is_some(), "{d:?}");
    submit(&home, &name, &v2, 1).unwrap();
    assert_eq!(
        git(&repo, &["rev-parse", &format!("{b}~1")]),
        git(&at.repo, &["rev-parse", &b])
    );
}
