//! `forge-core setup` on a machine of its own: a user's folder, stand-ins for the programs and for an agent.
#![cfg(target_os = "linux")]

use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
};

struct Machine(tempfile::TempDir);

impl Machine {
    fn new() -> Self {
        let m = Self(tempfile::tempdir().unwrap());
        for name in ["forge-core", "forge", "forge-app"] {
            m.write(&m.path("new").join(name), "new");
        }
        let claude = "#!/bin/sh\necho \"$*\" >> \"$HOME/calls\"\ncase \"$2\" in add) echo '{\"mcpServers\":{\"forge\":{}}}' > \"$HOME/.claude.json\";; *) echo '{}' > \"$HOME/.claude.json\";; esac\n";
        m.write(&m.path("bin").join("claude"), claude);
        fs::set_permissions(m.path("bin").join("claude"), fs::Permissions::from_mode(0o755)).unwrap();
        m
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.path().join(name)
    }
    fn write(&self, file: &Path, text: &str) {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    fn setup(&self, lang: &str, args: &str) -> (bool, String) {
        let args = args.replace("NEW", &self.path("new").display().to_string());
        let out = Command::new(env!("CARGO_BIN_EXE_forge-core"))
            .arg("setup")
            .args(args.split_whitespace())
            .env_clear()
            .env("HOME", self.0.path())
            .env("PATH", format!("{}:/usr/bin:/bin", self.path("bin").display()))
            .env("FORGE_LANG", lang)
            .stdin(std::process::Stdio::null())
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
        (out.status.success(), said.into_owned())
    }
    /// What is in the folder of the programs.
    fn programs(&self) -> Vec<String> {
        let read = fs::read_dir(self.path(".local/bin")).into_iter().flatten().flatten();
        let mut all: Vec<String> = read.map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        all.sort();
        all
    }
    fn calls(&self) -> String {
        fs::read_to_string(self.path("calls")).unwrap_or_default()
    }
}

#[test]
fn everything_then_less_then_nothing() {
    let m = Machine::new();
    // the program from before, of the same name
    m.write(&m.path(".local/bin/forge"), "old");
    m.write(&m.path(".forge/config.toml"), "[user]\n");
    let engine = m.path(".local/bin/forge-core");

    let (ok, said) = m.setup("en", "--yes --from NEW");
    assert!(
        ok && said.contains("Claude Code: registered") && said.contains("export PATH="),
        "{said}"
    );
    let app = m.programs().contains(&"forge-app".to_string());
    assert!(
        m.programs().starts_with(&["forge".into()]) && engine.is_file(),
        "{:?}",
        m.programs()
    );
    assert_eq!(fs::read_to_string(m.path(".local/bin/forge")).unwrap(), "new");
    assert_eq!(fs::metadata(&engine).unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(app, m.path(".local/share/applications/forge.desktop").is_file());
    assert_eq!(
        m.calls(),
        format!("mcp add -s user forge -- {} mcp\n", engine.display())
    );

    // only what is said changes
    let (ok, said) = m.setup("pt_BR.UTF-8", "--no-terminal --from NEW");
    assert!(ok && said.contains("está pronto") && !said.contains("Claude"), "{said}");
    assert!(!m.programs().contains(&"forge".into()) && engine.is_file());

    let (ok, said) = m.setup("en", "--no-agents --no-app --from NEW");
    assert!(ok && said.contains("no way to open Forge"), "{said}");
    assert_eq!(m.programs(), ["forge-core"]);
    assert!(m.calls().ends_with("mcp remove -s user forge\n"));

    assert!(m.setup("en", "--remove").0);
    assert_eq!(m.programs(), [] as [&str; 0]);
    assert!(m.path(".forge/config.toml").is_file(), "the user's data stays");
}

#[test]
fn what_it_cannot_do_changes_nothing() {
    let m = Machine::new();
    for (args, why) in [
        ("--from NEW", "nobody to ask"),
        ("--yes", "runs from source"),
        ("--nope", "usage:"),
        ("--agents=nope --from NEW", "no agent"),
        ("--yes --from /nowhere", "is not there"),
    ] {
        let (ok, said) = m.setup("en", args);
        assert!(!ok && said.contains(why), "{args}: {said}");
    }
    fs::remove_file(m.path("new/forge")).unwrap();
    assert!(!m.setup("en", "--terminal --from NEW").0);
    assert!(
        !m.programs().iter().any(|p| p.contains("new")),
        "nothing is left behind"
    );
    assert_eq!(m.calls(), "");
}
