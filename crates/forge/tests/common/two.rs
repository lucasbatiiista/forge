//! This computer and others, for what is done from one on another.

use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    process::Command,
};

use serde_json::Value;

use super::{Home, core};

/// `box` has Forge, `bare` does not, `noisy` prints when its shell starts, `closed` and `new` do not let in.
const SSH: &str = r#"#!/bin/sh
here=$(dirname "$0")
echo "$*" >> "$here/called"
while [ "$1" != "--" ]; do shift; done
host=$2; line=$3
case $host in
  closed) echo "ana@closed: Permission denied (publickey)." >&2; exit 255;;
  new) echo "Host key verification failed." >&2; exit 255;;
  noisy) printf 'Welcome!\nforge-relay-\n'; host=box;;
esac
unset FORGE_HOME FORGE_CORE
HOME="$here/$host" exec sh -c "$line"
"#;

/// Reached by a stand-in for ssh.
pub struct Two {
    pub here: Home,
    pub there: tempfile::TempDir,
}

impl Two {
    pub fn new() -> Self {
        let there = tempfile::tempdir().expect("a folder");
        let ssh = there.path().join("ssh");
        fs::write(&ssh, SSH).unwrap();
        fs::set_permissions(&ssh, fs::Permissions::from_mode(0o755)).unwrap();
        let bin = there.path().join("box/.local/bin");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(there.path().join("bare")).unwrap();
        symlink(core().canonicalize().unwrap(), bin.join("forge-core")).unwrap();
        Self {
            here: Home::empty(),
            there,
        }
    }
    pub fn home_there(&self) -> std::path::PathBuf {
        self.there.path().join("box/.forge-dev") // the programs of a test are a build for development
    }
    pub fn reached(&self) -> [(&'static str, String); 3] {
        let at = |name: &str| self.there.path().join(name).to_string_lossy().into_owned();
        [
            ("FORGE_SSH", at("ssh")),
            ("FORGE_MACHINES_FILE", at("machines.json")),
            ("SHELL", "/bin/sh".into()),
        ]
    }
    pub fn command(&self, args: &[&str]) -> Command {
        let mut c = self.here.command(args);
        c.envs(self.reached());
        c
    }
    pub fn run(&self, args: &[&str]) -> (i32, Value, String) {
        let said = self.command(&[args, &["--json"]].concat()).output().unwrap();
        let out = serde_json::from_slice(&said.stdout).unwrap_or(Value::Null);
        (
            said.status.code().unwrap_or(-1),
            out,
            String::from_utf8_lossy(&said.stderr).into_owned(),
        )
    }
    pub fn data(&self, args: &[&str]) -> Value {
        let (code, out, err) = self.run(args);
        assert_eq!(code, 0, "{args:?}: {out}{err}");
        out["data"].clone()
    }
    pub fn refusal(&self, args: &[&str]) -> Value {
        let (code, out, err) = self.run(args);
        assert_ne!(code, 0, "{args:?}: {out}{err}");
        out["error"]["code"].clone()
    }
}
