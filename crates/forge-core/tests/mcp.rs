//! The agents' entry, as an agent uses it: the program over stdio, with an engine of its own.

use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

#[cfg(unix)]
use forge_protocol::keeper::{Keeper, Way};
use serde_json::{Value, json};

struct Agent {
    child: Child,
    to: Option<ChildStdin>,
    from: BufReader<ChildStdout>,
    next: u32,
}

impl Agent {
    fn start(home: &Path, args: &[&str]) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_forge-core"))
            .arg("mcp")
            .args(args)
            .env("FORGE_HOME", home)
            .env("FORGE_IDLE_MS", "300")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("forge-core");
        let (to, from) = (child.stdin.take(), child.stdout.take().expect("stdout"));
        Self {
            child,
            to,
            from: BufReader::new(from),
            next: 0,
        }
    }
    fn send(&mut self, line: &str) {
        writeln!(self.to.as_mut().expect("open"), "{line}").expect("sent");
    }
    fn line(&mut self) -> Value {
        let mut line = String::new();
        self.from.read_line(&mut line).expect("an answer");
        serde_json::from_str(&line).unwrap_or_else(|e| panic!("only the protocol goes to stdout ({e}): {line}"))
    }
    fn ask(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        self.send(&json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params }).to_string());
        let answer = self.line();
        assert_eq!(answer["id"], self.next);
        answer
    }
    /// What the tool answered, or why it did not.
    fn tool(&mut self, name: &str, arguments: Value) -> Result<Value, String> {
        let r = self.ask("tools/call", json!({ "name": name, "arguments": arguments }));
        let text = r["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_else(|| panic!("{r}"))
            .to_string();
        if r["result"]["isError"] == true {
            return Err(text);
        }
        Ok(serde_json::from_str(&text).expect("JSON"))
    }
    fn hello(&mut self, name: &str) -> Value {
        self.ask(
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "clientInfo": { "name": name } }),
        )
    }
}
impl Drop for Agent {
    fn drop(&mut self) {
        self.to.take(); // it leaves when the agent does
        assert!(self.child.wait().expect("ended").success());
    }
}

#[test]
fn an_agent_works_on_the_home_and_signs_what_it_creates() {
    let home = tempfile::tempdir().expect("a folder");
    let mut a = Agent::start(home.path(), &[]);
    let hello = a.hello("codex-mcp-client");
    assert_eq!(hello["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(hello["result"]["serverInfo"]["name"], "forge");
    assert!(
        hello["result"]["instructions"]
            .as_str()
            .is_some_and(|t| t.starts_with("Forge holds"))
    );
    a.send(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#); // no answer
    assert_eq!(a.ask("ping", json!({}))["result"], json!({}));
    let tools = a.ask("tools/list", json!({}))["result"]["tools"].clone();
    assert!(tools.as_array().is_some_and(|t| t.len() > 40));

    a.tool("create_project", json!({ "name": "Loja", "description": "Uma loja" }))
        .unwrap();
    let task = a
        .tool("create_task", json!({ "project": "loja", "title": "Ação" }))
        .unwrap();
    assert_eq!(task["made_by"], "codex");
    let gone = a
        .tool("delete_task", json!({ "project": "loja", "task": task["id"] }))
        .unwrap();
    a.tool("restore_task", json!({ "project": "loja", "trash": gone["trash"] }))
        .unwrap();
    let again = a
        .tool("get_task", json!({ "project": "loja", "task": task["id"] }))
        .unwrap();
    assert_eq!((&again["title"], &again["made_by"]), (&json!("Ação"), &json!("codex")));
    let refused = a.tool("create_task", json!({ "project": "nope", "title": "x" }));
    assert_eq!(refused.unwrap_err(), "not-found: no project \"nope\"; known: loja");

    // the engine leaves when nothing happens for a while, but never while an agent is connected
    std::thread::sleep(std::time::Duration::from_millis(700));
    assert!(a.tool("overview", json!({})).is_ok());
}

#[test]
fn what_is_not_the_protocol_is_refused() {
    let home = tempfile::tempdir().expect("a folder");
    let mut a = Agent::start(home.path(), &[]);
    a.send("not json");
    assert_eq!(a.line()["error"]["code"], -32700);
    a.send(r#"{"id":1}"#);
    assert_eq!(a.line()["error"]["code"], -32600);
    assert_eq!(a.ask("nothing", json!({}))["error"]["code"], -32601);
    assert_eq!(a.ask("tools/call", json!({ "name": "nope" }))["error"]["code"], -32602);
    assert_eq!(
        a.ask("initialize", json!({ "protocolVersion": "1" }))["result"]["protocolVersion"],
        "2025-11-25"
    );
    a.send(r#"[{"jsonrpc":"2.0","id":8,"method":"ping"},{"jsonrpc":"2.0","method":"x"},{"jsonrpc":"2.0","id":9,"method":"ping"}]"#);
    let both = a.line();
    assert_eq!((both[0]["id"].clone(), both[1]["id"].clone()), (json!(8), json!(9)));
}

#[test]
fn a_conversation_of_the_app_has_only_its_tools() {
    let home = tempfile::tempdir().expect("a folder");
    let mut a = Agent::start(home.path(), &["--page", "get_task,list_notes"]);
    let tools = a.ask("tools/list", json!({}))["result"]["tools"].clone();
    let names: Vec<&str> = tools
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(names, ["get_task", "list_notes"]);
    let refused = a.ask("tools/call", json!({ "name": "create_task", "arguments": {} }));
    assert_eq!(refused["error"]["code"], -32602);
}

#[test]
fn the_one_that_writes_a_summary_reads_its_project_a_few_times() {
    let home = tempfile::tempdir().expect("a folder");
    let made = json!({ "name": "Loja", "description": "Uma loja" });
    Agent::start(home.path(), &[]).tool("create_project", made).unwrap();
    let mut a = Agent::start(home.path(), &["--summary", "loja"]);
    let tools = a.ask("tools/list", json!({}))["result"]["tools"].clone();
    let names: Vec<&str> = tools
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(
        names,
        ["read_activity", "read_task", "read_note", "search_notes", "repo_log"]
    );
    let refused = a.ask("tools/call", json!({ "name": "create_task", "arguments": {} }));
    assert!(refused["error"].is_object());
    let search = json!({ "name": "search_notes", "arguments": { "query": "x" } });
    let mut read = || a.ask("tools/call", search.clone())["result"]["content"][0]["text"].clone();
    for _ in 0..6 {
        assert_eq!(read(), "no matches");
    }
    assert!(read().as_str().is_some_and(|t| t.starts_with("no calls left")));
}

#[cfg(unix)]
#[test]
fn the_channel_passes_through_a_program_and_the_engine_is_found_again() {
    let home = tempfile::tempdir().expect("a folder");
    let way = vec![
        "env".to_string(),
        format!("FORGE_HOME={}", home.path().display()),
        "FORGE_IDLE_MS=300".into(),
        env!("CARGO_BIN_EXE_forge-core").into(),
        "relay".into(),
    ];
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let engine = Keeper::new(Way::Program(way), "app", None);
        let one = engine.client().await.unwrap();
        let made = one
            .call("project.create", json!({ "name": "Loja", "description": "Uma" }))
            .await;
        assert_eq!(made.unwrap()["id"], "loja");
        let refused = one.call("project.create", json!({ "name": "" })).await.unwrap_err();
        assert_eq!(refused.code, "invalid");

        // SAFETY: only a signal, to the engine this test started
        unsafe {
            libc::kill(one.engine.pid as i32, libc::SIGKILL);
        }
        while !one.is_gone() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let two = engine.client().await.unwrap();
        assert_ne!(two.engine.pid, one.engine.pid);
        assert!(two.call("task.list", json!({ "project": "loja" })).await.is_ok());
    });
}

/// Registered for one side of a computer with two Forges, it says which one it is.
#[cfg(unix)]
#[test]
fn a_server_of_one_side_says_which() {
    let home = tempfile::tempdir().expect("a folder");
    let mut a = Agent::start(home.path(), &["--on", "wsl"]);
    let hello = a.hello("claude-code");
    let said = hello["result"]["instructions"].as_str().unwrap_or_default();
    assert!(said.contains("this server, forge-wsl, is the one of WSL"), "{said}");
    assert_eq!(a.tool("list_projects", json!({})).unwrap(), json!([]));
    let here = a.tool("use_machine", json!({ "machine": "here" })).unwrap();
    assert_eq!(here["home"], json!(home.path()));
    drop(a);

    let wrong = Command::new(env!("CARGO_BIN_EXE_forge-core"))
        .args(["mcp", "--on", "windows"])
        .env("FORGE_HOME", home.path())
        .output()
        .expect("forge-core");
    assert!(!wrong.status.success());
}
