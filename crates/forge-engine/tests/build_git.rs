//! What the construction does with git, on a repo of its own. Without the user's git settings: only those of the repo.
#![cfg(unix)]

mod build_tools;

use std::{fs, path::PathBuf, process::Command};

use forge_engine::{flow::build_git::*, system};

fn repo(name: &str, test: impl FnOnce(&PathBuf, &dyn Fn(&[&str]) -> String)) {
    let root = std::env::temp_dir().join(format!("forge-git-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let env = build_tools::install(&root, &[]);
    let dir = root.join("code");
    build_tools::put(&dir.join("a.txt"), "a\n");
    let git = |args: &[&str]| {
        let mut c = Command::new("git");
        c.env_clear().envs(env.iter());
        let out = c.arg("-C").arg(&dir).args(args).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    git(&["init", "-q", "-b", "main"]);
    git(&["add", "-A"]);
    git(&["commit", "-qm", "init"]);
    system::with_env(env.clone(), || test(&dir, &git));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_unit_goes_into_the_intents_branch_without_the_users_checkout() {
    repo("in", |dir, git| {
        fs::write(dir.join("a.txt"), "mine\n").unwrap();
        let before = [git(&["status", "--porcelain"]), git(&["rev-parse", "HEAD"])];
        let from = intent_branch(dir, "feat/x/intent").unwrap();
        let tree = dir.with_file_name("tree");
        open_worktree(dir, &tree, "feat/x/one", &from, true).unwrap();
        fs::write(tree.join("é b.txt"), "b\n").unwrap();
        fs::write(tree.join("left.tmp"), "x").unwrap();
        let head = commit_all(&tree, "feat: one", &["left.tmp".into()]).unwrap();
        assert_eq!(changed_files(dir, &from, &head).unwrap(), ["é b.txt"]);
        assert_eq!(untracked(&tree).unwrap(), ["left.tmp"]);
        let made = joined(dir, "feat/x/intent", &head, "Merge one").unwrap().unwrap();
        move_to(dir, "feat/x/intent", &made).unwrap();
        assert_eq!(branch_tip(dir, "feat/x/intent").unwrap(), Some(made.clone()));
        assert!(is_ancestor(dir, &head, &made).unwrap());
        assert_eq!([git(&["status", "--porcelain"]), git(&["rev-parse", "HEAD"])], before);
        // the user's folder is on the main branch, with changes of theirs
        assert!(busy_main(dir).unwrap().is_some());
        assert!(land_here(dir, "feat/x/intent", "Merge x").is_err());
        git(&["checkout", "-q", "--", "."]);
        let main = land_here(dir, "feat/x/intent", "Merge x").unwrap().unwrap();
        assert_eq!((main.name.as_str(), main.tip), ("main", git(&["rev-parse", "HEAD"])));
        assert_eq!(fs::read_to_string(dir.join("é b.txt")).unwrap(), "b\n");
        close_worktree(dir, &tree).unwrap();
        assert!(!tree.exists());
    });
}

#[test]
fn a_conflict_moves_nothing() {
    repo("conflict", |dir, git| {
        let from = intent_branch(dir, "feat/x/intent").unwrap();
        let tree = dir.with_file_name("tree");
        open_worktree(dir, &tree, "feat/x/one", &from, true).unwrap();
        fs::write(tree.join("a.txt"), "theirs\n").unwrap();
        let head = commit_all(&tree, "feat: one", &[]).unwrap();
        move_to(dir, "feat/x/intent", &head).unwrap();
        fs::write(dir.join("a.txt"), "mine\n").unwrap();
        git(&["commit", "-qam", "mine"]);
        let main = git(&["rev-parse", "main"]);
        assert!(land_here(dir, "feat/x/intent", "Merge x").unwrap().is_none());
        assert!(intent_branch(dir, "feat/x/intent").is_err());
        assert_eq!(git(&["rev-parse", "main"]), main);
        assert_eq!(branch_tip(dir, "feat/x/intent").unwrap(), Some(head));
        assert_eq!(git(&["status", "--porcelain"]), "");
    });
}

#[test]
fn what_was_changed_is_put_back_and_what_was_left_is_cleaned() {
    repo("back", |dir, git| {
        let at = git(&["rev-parse", "HEAD"]);
        let files = ["a.txt".to_string(), "new.txt".to_string()];
        let was = hashes_of(dir, &at, &files).unwrap();
        fs::write(dir.join("a.txt"), "x").unwrap();
        fs::write(dir.join("new.txt"), "x").unwrap();
        commit_all(dir, "changed", &[]).unwrap();
        put_back(dir, &at, &files).unwrap();
        let now = commit_all(dir, "put back", &[]).unwrap();
        assert_eq!(hashes_of(dir, &now, &files).unwrap(), was);
        fs::create_dir(dir.join("deps")).unwrap();
        for f in ["a.txt", "deps/x", "report"] {
            fs::write(dir.join(f), "y").unwrap();
        }
        tidy(dir, &["deps/".into()]).unwrap();
        assert_eq!(git(&["status", "--porcelain"]), "?? deps/");
    });
}
