//! The agents of a computer with two Forges, the one of Windows and the one of WSL: seen from inside WSL.
#![cfg(target_os = "linux")]

use std::{collections::HashMap, fs, os::unix::fs::PermissionsExt, path::Path, sync::Arc};

use forge_engine::{mcp, sides, system};
use serde_json::{Value, json};

/// It keeps each server in a file, and writes its settings from them: `mcp add -s user <name> … -- <command>`.
const CLAUDE: &str = r#"#!/bin/sh
all="$HOME/servers"; mkdir -p "$all"
case "$2" in
  add) name=$5; while [ "$1" != -- ]; do shift; done; shift; echo "$*" > "$all/$name";;
  remove) rm "$all/$5" || exit 1;;
esac
{ printf '{"mcpServers":{'; sep=
  for f in "$all"/*; do [ -f "$f" ] && { printf '%s"%s":{"command":"%s"}' "$sep" "${f##*/}" "$(cat "$f")"; sep=,; }; done
  echo '}}'; } > "$HOME/.claude.json"
"#;

struct Place {
    dir: tempfile::TempDir,
    env: HashMap<String, String>,
}
impl Place {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().display().to_string();
        let place = Self {
            env: [
                ("HOME", home.clone()),
                ("PATH", format!("{home}/bin:/usr/bin:/bin")),
                ("FORGE_CORE", "/opt/forge-core".into()),
                ("FORGE_OTHER_CORE", format!("{home}/forge-core.exe")),
            ]
            .map(|(k, v)| (k.to_string(), v))
            .into(),
            dir,
        };
        place.program("bin/claude", CLAUDE);
        place.program("forge-core.exe", &format!("#!/bin/sh\necho '{}'\n", sides::KNOWS));
        place
    }
    fn path(&self) -> &Path {
        self.dir.path()
    }
    fn program(&self, name: &str, text: &str) {
        let file = self.path().join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        // by another program: one of ours that starts meanwhile would have it open for writing, and it could not run
        let written = std::process::Command::new("sh")
            .args(["-c", "printf '%s' \"$1\" > \"$2\"", "sh", text])
            .arg(&file)
            .status();
        assert!(written.unwrap().success());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fn inside<T>(&self, f: impl FnOnce() -> T) -> T {
        system::with_env(Arc::new(self.env.clone().into_iter().collect()), f)
    }
    fn servers(&self) -> Value {
        let text = fs::read_to_string(self.path().join(".claude.json")).unwrap();
        serde_json::from_str::<Value>(&text).unwrap()["mcpServers"].clone()
    }
    fn windows(&self) -> String {
        format!("{}/forge-core.exe mcp --on windows", self.path().display())
    }
    /// As one that Forge, or the user, registered before there were two.
    fn had(&self, name: &str, command: &str) {
        self.program(&format!("servers/{name}"), &format!("{command}\n"));
        let run = |args: &[&str]| self.inside(|| system::run("claude", args, &system::Options::default()));
        assert!(run(&["mcp", "list"]).ok);
    }
    fn own_server(&self) -> Option<&'static str> {
        self.inside(|| mcp::find("claude-code").unwrap().server())
    }
}

fn both(p: &Place) -> Value {
    json!({ "forge": { "command": p.windows() }, "forge-wsl": { "command": "/opt/forge-core mcp --on wsl" } })
}

#[test]
fn an_agent_gets_the_two() {
    let p = Place::new();
    let all = p.inside(|| mcp::install(None)).unwrap();
    assert!(all.iter().all(|a| a.ok));
    assert_eq!(all[0].servers, ["forge", "forge-wsl"]);
    assert_eq!(p.servers(), both(&p));
    // what Forge opens here works on the data of here
    assert_eq!(p.own_server(), Some("forge-wsl"));

    p.inside(|| mcp::uninstall(None)).unwrap();
    assert_eq!(p.servers(), json!({}));
    assert_eq!(p.own_server(), None);
}

#[test]
fn an_older_registration_becomes_the_two() {
    let p = Place::new();
    assert!(p.inside(|| mcp::refresh(None, false)).unwrap().is_empty()); // one without Forge is left alone
    p.had("forge", "/opt/forge-core mcp");
    assert_eq!(p.own_server(), Some("forge"));
    p.inside(|| mcp::refresh(None, false)).unwrap();
    assert_eq!(p.servers(), both(&p));
}

#[test]
fn an_older_forge_on_the_other_side_is_not_registered() {
    let p = Place::new();
    p.program("forge-core.exe", "#!/bin/sh\necho 'forge-core: usage' >&2; exit 1\n");
    p.inside(|| mcp::install(None)).unwrap();
    assert_eq!(p.servers(), json!({ "forge": { "command": "/opt/forge-core mcp" } }));

    // and one that does not answer for a moment loses nothing
    p.had("forge", &p.windows());
    p.had("forge-wsl", "/opt/forge-core mcp --on wsl");
    p.inside(|| mcp::install(None)).unwrap();
    assert_eq!(p.servers(), both(&p));
}

#[test]
fn a_forge_with_data_of_its_own_keeps_to_its_side() {
    let mut p = Place::new();
    p.had("forge", &p.windows());
    p.had("forge-wsl", "/opt/forge-core mcp --on wsl");
    p.env.remove("FORGE_OTHER_CORE");
    p.env.insert("FORGE_CORE".into(), "/src/forge-core".into());
    p.inside(|| mcp::install(None)).unwrap();
    let servers = p.servers();
    assert_eq!(servers["forge"]["command"], p.windows());
    assert_eq!(servers["forge-wsl"]["command"], "/src/forge-core mcp");

    // the server of Windows alone is not the one of here
    p.inside(|| {
        system::run(
            "claude",
            &["mcp", "remove", "-s", "user", "forge-wsl"],
            &system::Options::default(),
        )
    });
    assert_eq!(p.own_server(), None);
}

#[test]
fn what_is_missing_is_given_and_nothing_else_changes() {
    let p = Place::new();
    p.had("forge", "/mine/forge-core mcp");
    p.inside(|| mcp::refresh(None, true)).unwrap();
    assert_eq!(p.servers(), both(&p));

    p.had("forge-wsl", "/mine/forge-core mcp"); // it has both: what the user wrote stays
    assert!(p.inside(|| mcp::refresh(None, true)).unwrap().is_empty());
    assert_eq!(p.servers()["forge-wsl"]["command"], "/mine/forge-core mcp");
}
