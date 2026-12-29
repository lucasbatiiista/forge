//! The real programs on a home of their own. A test never sees the user's.
#![allow(dead_code)] // each file of tests uses its part

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};

use serde_json::Value;

#[cfg(unix)]
pub mod two;

pub struct Home(tempfile::TempDir);

impl Home {
    /// With the demo's projects.
    pub fn demo() -> Self {
        let home = Self::empty();
        let demo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../forge-engine/fixtures/home");
        copy(&demo, home.path());
        home
    }
    pub fn empty() -> Self {
        assert!(core().is_file(), "first: cargo build -p forge-core");
        Self(tempfile::tempdir().expect("a folder"))
    }
    pub fn path(&self) -> &Path {
        self.0.path()
    }
    /// What the programs of a test are started with: this home, and an engine that leaves soon.
    pub fn environment(&self) -> [(&'static str, String); 7] {
        let home = self.path().to_string_lossy().into_owned();
        assert!(!home.is_empty() && !home.ends_with(".forge"));
        [
            // no agent of the user's, nor their settings
            ("HOME", format!("{home}/no-user")),
            ("PATH", "/usr/bin:/bin".into()),
            ("FORGE_HOME", home),
            ("FORGE_IDLE_MS", "300".into()),
            ("FORGE_CORE", core().to_string_lossy().into_owned()),
            ("FORGE_LANG", "en".into()),
            ("NO_COLOR", String::new()),
        ]
    }
    pub fn command(&self, args: &[&str]) -> Command {
        let mut c = Command::new(env!("CARGO_BIN_EXE_forge"));
        c.args(args).envs(self.environment()).stdin(Stdio::null());
        c
    }
    pub fn forge(&self, args: &[&str]) -> Said {
        Said::of(self.command(args).output().expect("forge"))
    }
    pub fn forge_with(&self, args: &[&str], input: &[u8]) -> Said {
        let mut c = self.command(args);
        c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = c.spawn().expect("forge");
        // one that refuses at once does not read it
        let _ = child.stdin.take().expect("stdin").write_all(input);
        Said::of(child.wait_with_output().expect("forge"))
    }
    /// The answer of a command that must work.
    pub fn data(&self, args: &[&str]) -> Value {
        let said = self.forge(&[args, &["--json"]].concat());
        assert_eq!(said.code, 0, "{args:?}: {}{}", said.out, said.err);
        let v = said.json();
        assert_eq!((&v["schema"], &v["ok"]), (&Value::from(1), &Value::from(true)));
        v["data"].clone()
    }
}

/// The engine, beside the program that is tested.
pub fn core() -> PathBuf {
    Path::new(env!("CARGO_BIN_EXE_forge")).with_file_name(format!("forge-core{}", std::env::consts::EXE_SUFFIX))
}

pub struct Said {
    pub code: i32,
    pub out: String,
    pub err: String,
}
impl Said {
    fn of(o: Output) -> Self {
        Self {
            code: o.status.code().unwrap_or(-1),
            out: String::from_utf8_lossy(&o.stdout).into_owned(),
            err: String::from_utf8_lossy(&o.stderr).into_owned(),
        }
    }
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.out).unwrap_or_else(|e| panic!("not JSON ({e}): {}", self.out))
    }
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).expect("a folder");
    for e in fs::read_dir(from).expect("the demo").flatten() {
        let (from, to) = (e.path(), to.join(e.file_name()));
        if from.is_dir() {
            copy(&from, &to);
        } else {
            fs::copy(&from, &to).expect("copied");
        }
    }
}
