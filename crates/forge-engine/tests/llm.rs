//! The models by API, against a small server of ours that keeps what it was asked.

use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use forge_engine::{
    error::{Error, Result},
    llm::api::{
        ApiConfig, Ask, KeySource, LlmConfig, MAX_CALLS, TIMEOUT, Tool, ask, clean_base_url, connection, cut_result,
        detect_local, key_source, list_models, parse_object, provider, read, write,
    },
    system,
};
use serde_json::{Value, json};

#[derive(Clone, Debug)]
struct Asked {
    line: String,
    headers: BTreeMap<String, String>,
    body: Value,
}
struct Stub {
    url: String,
    asked: Arc<Mutex<Vec<Asked>>>,
}
/// Gives these answers, in order, and the last one again. A status of 0: it says nothing; of 1: it leaves.
fn stub(answers: Vec<(u16, Value)>) -> Stub {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let asked = Arc::new(Mutex::new(Vec::new()));
    let seen: Arc<Mutex<Vec<Asked>>> = asked.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut from = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            if from.read_line(&mut line).unwrap_or(0) == 0 {
                continue;
            }
            let mut headers = BTreeMap::new();
            loop {
                let mut h = String::new();
                from.read_line(&mut h).unwrap();
                let Some((k, v)) = h.trim().split_once(':') else { break };
                headers.insert(k.to_lowercase(), v.trim().to_string());
            }
            let size = headers.get("content-length").map_or(0, |n| n.parse().unwrap());
            let mut body = vec![0; size];
            from.read_exact(&mut body).unwrap();
            let n = {
                let mut seen = seen.lock().unwrap();
                seen.push(Asked {
                    line: line.trim().into(),
                    headers,
                    body: serde_json::from_slice(&body).unwrap_or_default(),
                });
                seen.len() - 1
            };
            let (status, answer) = answers[n.min(answers.len() - 1)].clone();
            if status == 1 {
                continue;
            }
            if status == 0 {
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(3));
                    drop(stream);
                });
                continue;
            }
            let text = answer.as_str().map_or_else(|| answer.to_string(), String::from);
            let _ = write!(
                stream,
                "HTTP/1.1 {status} x\r\ncontent-type: application/json\r\nretry-after-ms: 1\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}",
                text.len()
            );
        }
    });
    Stub { url, asked }
}
impl Stub {
    fn asked(&self) -> Vec<Asked> {
        self.asked.lock().unwrap().clone()
    }
    fn config(&self, id: &str, model: &str) -> ApiConfig {
        ApiConfig {
            provider: provider(&json!(id)).unwrap(),
            base_url: self.url.clone(),
            model: model.into(),
            key_env: None,
        }
    }
}

struct Place(PathBuf);
impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn place(name: &str) -> Place {
    let dir = std::env::temp_dir().join(format!("forge-llm-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    Place(dir)
}
/// A machine with only these variables, no sign-in, and a keychain entry of no one: never the user's.
fn on<T>(vars: &[(&str, &str)], run: impl FnOnce() -> T) -> T {
    let nobody = std::env::temp_dir().join("forge-llm-nobody").display().to_string();
    let base = [
        ("FORGE_KEYCHAIN_SERVICE", "forge-test-none"),
        ("HOME", &nobody),
        ("USERPROFILE", &nobody),
    ];
    let vars = base.iter().chain(vars).map(|(k, v)| (k.to_string(), v.to_string()));
    system::with_env(Arc::new(vars.collect()), run)
}
fn plain<'a>() -> Ask<'a> {
    Ask {
        system: "sys",
        user: "user",
        tools: &[],
        max_calls: MAX_CALLS,
        timeout: TIMEOUT,
    }
}
fn code<T>(r: Result<T>) -> (&'static str, String) {
    let Error { code, message, .. } = r.err().expect("refused");
    (code.as_str(), message)
}
fn said(content: Value) -> Value {
    json!({ "choices": [{ "message": content }] })
}
fn claude(text: &str) -> Value {
    json!({ "stop_reason": "end_turn", "content": [{ "type": "thinking", "thinking": "{x}" }, { "type": "text", "text": text }] })
}
const KEY: (&str, &str) = ("ANTHROPIC_API_KEY", "k-1");

#[test]
fn the_setting() {
    let home = place("setting");
    let home = home.0.as_path();
    on(&[], || {
        let agents = ["claude-code"];
        let saved = write(home, &json!({ "provider": "agent", "agent": "claude-code" }), &agents).unwrap();
        assert_eq!(saved, Some(LlmConfig::Agent("claude-code".into())));
        assert_eq!(read(home), saved);
        assert!(
            code(write(home, &json!({ "provider": "agent", "agent": "codex" }), &agents))
                .1
                .contains("installed")
        );
        assert_eq!(read(home), saved);
        let input = json!({ "provider": "openai", "model": " gpt ", "keyEnv": "MY_KEY" });
        let saved = write(home, &input, &agents).unwrap();
        let shown =
            json!({ "provider": "openai", "baseUrl": "https://api.openai.com/v1", "model": "gpt", "keyEnv": "MY_KEY" });
        assert_eq!(json!(saved), shown);
        assert_eq!(read(home), saved);
        write(home, &json!({ "baseUrl": "" }), &agents).unwrap();
        assert_eq!(read(home), None);
    });
}

#[cfg(all(unix, not(target_os = "macos")))]
#[test]
fn a_key_with_no_keychain_is_refused_and_the_file_stays() {
    // a test must not write in one that is there
    if forge_engine::llm::api::keychain_available() {
        return;
    }
    let home = place("no-keychain");
    on(&[], || {
        let input = json!({ "provider": "openai", "model": "m", "apiKey": "secret-1" });
        let refused = code(write(&home.0, &input, &[]));
        assert_eq!(refused, ("no-key", "this machine has no keychain".into()));
        assert!(!home.0.join("local").exists());
    });
}

#[test]
fn addresses() {
    let ok = |v: &str| clean_base_url(&json!(v)).unwrap();
    assert_eq!(ok(" HTTP://Localhost:80/v1// "), "http://localhost/v1");
    assert_eq!(ok("https://h"), "https://h");
    for bad in [
        json!("ftp://x"),
        json!("x"),
        json!(""),
        json!(null),
        json!(7),
        json!(format!("http://{}", "a".repeat(300))),
    ] {
        assert_eq!(code(clean_base_url(&bad)), ("invalid", "invalid address".into()));
    }
}

#[test]
fn the_key_typed_goes_before_the_environment_and_is_never_shown() {
    let s = stub(vec![(
        200,
        json!({ "data": [{ "id": "gpt-b" }, { "id": "gpt-a" }, { "id": "gpt-image" }, { "id": "x" }] }),
    )]);
    let saved = LlmConfig::Api(ApiConfig {
        key_env: Some("MINE".into()),
        ..s.config("openai", "m")
    });
    let vars = [("OPENAI_API_KEY", "k-env"), ("MINE", "k-mine"), ("OTHER", "k-other")];
    on(&vars, || {
        let try_with = |mut input: Value, saved| {
            input["provider"] = "openai".into();
            input["baseUrl"] = s.url.clone().into();
            let models = list_models(&connection(&input, saved).unwrap(), Duration::from_secs(5)).unwrap();
            assert_eq!(models, ["gpt-a", "gpt-b"]);
            s.asked().last().unwrap().headers["authorization"].clone()
        };
        assert_eq!(
            try_with(json!({ "apiKey": " k-typed ", "keyEnv": "OTHER" }), Some(&saved)),
            "Bearer k-typed"
        );
        assert_eq!(try_with(json!({ "keyEnv": "OTHER" }), Some(&saved)), "Bearer k-other");
        assert_eq!(try_with(json!({}), Some(&saved)), "Bearer k-mine");
        assert_eq!(try_with(json!({}), None), "Bearer k-env");
        assert_eq!(key_source(Some(&saved)), Some(KeySource::Env { name: "MINE".into() }));
        assert_eq!(
            json!(key_source(Some(&saved))),
            json!({ "kind": "env", "name": "MINE" })
        );
        assert!(!json!(saved).to_string().contains("k-mine"));
    });
    on(&[], || {
        let c = connection(&json!({ "provider": "openai", "baseUrl": s.url }), None).unwrap();
        assert_eq!(code(list_models(&c, TIMEOUT)).0, "no-key");
        assert_eq!(key_source(Some(&saved)), None);
    });
}

#[test]
fn a_server_that_refuses_or_is_not_there() {
    let s = stub(vec![(401, json!({}))]);
    on(&[("OPENAI_API_KEY", "k")], || {
        assert_eq!(
            code(ask(&s.config("openai", "m"), &plain())),
            ("no-key", "the API key was refused".into())
        );
    });
    on(&[], || {
        let s = stub(vec![(500, json!("it broke"))]);
        let (kind, why) = code(ask(&s.config("local", "m"), &plain()));
        assert_eq!(
            (kind, why),
            ("unreachable", format!("{} answered 500: it broke", s.url))
        );
        let s = stub(vec![(0, json!(""))]);
        let quick = Ask {
            timeout: Duration::from_millis(200),
            ..plain()
        };
        assert_eq!(
            code(ask(&s.config("local", "m"), &quick)),
            ("unreachable", "m took too long".into())
        );
        let s = stub(vec![(1, json!(""))]);
        assert_eq!(
            code(ask(&s.config("local", "m"), &plain())).1,
            format!("no answer from {}", s.url)
        );
        for odd in [
            json!("not json"),
            json!({}),
            json!([]),
            said(json!({ "content": null })),
        ] {
            let s = stub(vec![(200, odd)]);
            assert_eq!(
                code(ask(&s.config("local", "m"), &plain())),
                ("bad-answer", "the model gave no answer".into())
            );
        }
    });
}

#[test]
fn the_local_servers_that_answer() {
    let s = stub(vec![(
        200,
        json!({ "data": [{ "id": "b" }, { "id": 7 }, { "id": "a" }] }),
    )]);
    on(&[], || {
        let found = detect_local(&[("Mine", &s.url), ("None", "http://127.0.0.1:9")]);
        assert_eq!(
            json!(found),
            json!([{ "name": "Mine", "baseUrl": s.url, "models": ["a", "b"] }])
        );
    });
}

#[test]
fn json_in_the_answer() {
    let of = |s: &str| parse_object(s).map(Value::Object).ok();
    assert_eq!(
        of("<think>{\"no\":1}\n</think> Here:\n```json\n{\"a\": {\"b\": 1}}\n``` done"),
        Some(json!({ "a": { "b": 1 } }))
    );
    for bad in ["", "none", "}{", "[1]", "{a}"] {
        assert_eq!(of(bad), None, "{bad}");
    }
    let long = cut_result("é".repeat(6001));
    assert!(long.ends_with("é\n[cut: 6001 characters]") && cut_result("a".into()) == "a");
}

#[test]
fn openai_one_plain_request() {
    let s = stub(vec![(200, said(json!({ "content": "{\"a\":1}" })))]);
    on(&[("OPENAI_API_KEY", "k")], || {
        assert_eq!(
            json!(ask(&s.config("local", "m"), &plain()).unwrap().out),
            json!({ "a": 1 })
        );
        ask(&s.config("openai", "m"), &plain()).unwrap();
    });
    let asked = s.asked();
    assert_eq!(asked[0].line, "POST /chat/completions HTTP/1.1");
    assert!(!asked[0].headers.contains_key("authorization"));
    let expected = json!({
        "model": "m",
        "messages": [{ "role": "system", "content": "sys" }, { "role": "user", "content": "user" }],
        "temperature": 0.3,
        "stream": false,
        "response_format": { "type": "json_object" },
    });
    assert_eq!(asked[0].body.to_string(), expected.to_string());
    assert!(asked[1].body.get("temperature").is_none());
}

fn echo<'a>() -> [Tool<'a>; 1] {
    [Tool {
        name: "read",
        description: "Reads",
        parameters: json!({ "type": "object", "properties": {} }),
        run: Box::new(|a| match a["file"].as_str() {
            Some(file) => Ok(format!("text of {file}")),
            None => forge_engine::error::invalid("which file"),
        }),
    }]
}
fn openai_call(id: &str, name: &str, args: &str) -> Value {
    json!({ "id": id, "type": "function", "function": { "name": name, "arguments": args } })
}

#[test]
fn openai_calls_the_tools() {
    let calls = json!([
        openai_call("1", "read", r#"{"file":"a"}"#),
        openai_call("2", "read", "{broken"),
        openai_call("3", "no", "{}")
    ]);
    let s = stub(vec![
        (200, said(json!({ "content": null, "tool_calls": calls }))),
        (200, said(json!({ "content": "In prose" }))),
        (200, said(json!({ "content": "{\"a\":1}" }))),
    ]);
    let tools = echo();
    let got = on(&[], || {
        ask(
            &s.config("local", "m"),
            &Ask {
                tools: &tools,
                ..plain()
            },
        )
    })
    .unwrap();
    assert_eq!(got.used, ["read", "read"]);
    let asked = s.asked();
    assert_eq!(asked[0].body["tools"][0]["function"]["name"], "read");
    assert_eq!(asked[0].body["tool_choice"], "auto");
    assert!(asked[0].body.get("response_format").is_none());
    let sent = asked[1].body["messages"].as_array().unwrap();
    assert_eq!(
        sent[2],
        json!({ "role": "assistant", "content": null, "tool_calls": calls })
    );
    let results: Vec<&str> = sent[3..].iter().map(|m| m["content"].as_str().unwrap()).collect();
    assert_eq!(results, ["text of a", "error: which file", "unknown tool \"no\""]);
    assert_eq!(sent[3]["tool_call_id"], "1");
    // answered in prose: once more, in JSON mode, with what it read
    assert!(asked[2].body.get("tools").is_none());
    assert_eq!(asked[2].body["response_format"]["type"], "json_object");
    assert_eq!(asked[2].body["messages"].as_array().unwrap().len(), 8);
}

#[test]
fn openai_without_tools_and_with_too_many_calls() {
    let tools = echo();
    let with = Ask {
        tools: &tools,
        max_calls: 2,
        ..plain()
    };
    on(&[], || {
        let s = stub(vec![
            (400, json!("m does not support tools")),
            (200, said(json!({ "content": "{}" }))),
        ]);
        assert!(ask(&s.config("local", "m"), &with).unwrap().used.is_empty());
        assert!(s.asked()[1].body.get("tools").is_none());
        let more = json!({ "content": "", "tool_calls": [openai_call("1", "read", "{}")] });
        let s = stub(vec![(200, said(more))]);
        assert_eq!(
            code(ask(&s.config("local", "m"), &with)).1,
            "the model kept asking for more without answering"
        );
        let asked = s.asked();
        assert_eq!(asked.len(), 4);
        assert!(asked[1].body.get("tools").is_some() && asked[2].body.get("tools").is_none());
    });
}

#[test]
fn anthropic_one_plain_request() {
    let s = stub(vec![(200, claude("{\"a\":1}"))]);
    on(&[KEY], || {
        let got = ask(&s.config("anthropic", "claude-opus-5-5"), &plain()).unwrap();
        assert_eq!(json!(got.out), json!({ "a": 1 }));
        ask(&s.config("anthropic", "claude-haiku-5-5"), &plain()).unwrap();
    });
    let asked = s.asked();
    assert_eq!(asked[0].line, "POST /v1/messages HTTP/1.1");
    assert_eq!(asked[0].headers["authorization"], "Bearer k-1");
    assert_eq!(asked[0].headers["anthropic-version"], "2026-10-21");
    assert_eq!(asked[0].headers["anthropic-beta"], "server-side-fallback-2026-07-01");
    let expected = json!({
        "model": "claude-opus-5-5",
        "max_tokens": 16000,
        "system": "sys",
        "messages": [{ "role": "user", "content": "user" }],
        "output_config": { "effort": "low" },
        "fallbacks": "default",
    });
    assert_eq!(asked[0].body, expected);
    assert!(!asked[1].headers.contains_key("anthropic-beta") && asked[1].body.get("fallbacks").is_none());
}

#[test]
fn anthropic_refusals_and_errors() {
    let try_with = |answers: Vec<(u16, Value)>| {
        let s = stub(answers);
        let quick = Ask {
            timeout: Duration::from_millis(300),
            ..plain()
        };
        let r = on(&[KEY], || ask(&s.config("anthropic", "claude-haiku-5-5"), &quick));
        (r, s)
    };
    let (r, _) = try_with(vec![(200, json!({ "stop_reason": "refusal", "content": [] }))]);
    assert_eq!(code(r), ("bad-answer", "the model declined to answer".into()));
    let (r, s) = try_with(vec![(403, json!({}))]);
    assert_eq!((code(r).0, s.asked().len()), ("no-key", 1));
    let error = json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "bad thing" } });
    let (r, s) = try_with(vec![(400, error)]);
    let why = format!(
        "{} answered 400: 400 bad thing (path: /v1/messages, type: invalid_request_error)",
        s.url
    );
    assert_eq!(code(r), ("unreachable", why));
    let (r, s) = try_with(vec![(404, json!("plain text"))]);
    assert_eq!(
        code(r).1,
        format!("{} answered 404: 404 plain text (path: /v1/messages)", s.url)
    );
    // what may work the next time is tried once more
    let (r, s) = try_with(vec![(529, json!("busy")), (200, claude("{}"))]);
    assert!(r.is_ok() && s.asked().len() == 2);
    let (r, s) = try_with(vec![(500, json!("")), (500, json!(""))]);
    assert!(code(r).1.contains("500 status code (no body)") && s.asked().len() == 2);
    let (r, s) = try_with(vec![(0, json!(""))]);
    assert_eq!((code(r).1.as_str(), s.asked().len()), ("the model took too long", 2));
}

#[test]
fn anthropic_calls_the_tools() {
    let thinking = json!({ "type": "thinking", "thinking": "x", "signature": "s", "new_field": 1 });
    let call =
        |id: &str, file: &str| json!({ "type": "tool_use", "id": id, "name": "read", "input": { "file": file } });
    let content = json!([thinking, call("1", "a"), call("2", "b")]);
    let s = stub(vec![
        (
            200,
            json!({ "stop_reason": "pause_turn", "content": [{ "type": "text", "text": "wait" }] }),
        ),
        (200, json!({ "stop_reason": "tool_use", "content": content })),
        (200, claude("{\"a\":1}")),
    ]);
    let tools = echo();
    let with = Ask {
        tools: &tools,
        max_calls: 2,
        ..plain()
    };
    let got = on(&[KEY], || ask(&s.config("anthropic", "claude-haiku-5-5"), &with)).unwrap();
    assert_eq!(got.used, ["read", "read"]);
    let asked = s.asked();
    assert_eq!(asked[0].body["tools"][0]["input_schema"]["type"], "object");
    assert_eq!(asked[1].body["tool_choice"]["type"], "auto");
    // out of calls: answer now
    assert_eq!(asked[2].body["tool_choice"]["type"], "none");
    let messages = asked[2].body["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4);
    assert_eq!(messages[2], json!({ "role": "assistant", "content": content }));
    let result = |id: &str, file: &str| json!({ "type": "tool_result", "tool_use_id": id, "content": format!("text of {file}") });
    assert_eq!(
        messages[3],
        json!({ "role": "user", "content": [result("1", "a"), result("2", "b")] })
    );
}

#[test]
fn anthropic_models_come_in_pages() {
    let s = stub(vec![
        (
            200,
            json!({ "data": [{ "id": "b" }], "has_more": true, "last_id": "b" }),
        ),
        (
            200,
            json!({ "data": [{ "id": "a" }], "has_more": false, "last_id": "a" }),
        ),
    ]);
    on(&[KEY], || {
        let c = connection(&json!({ "provider": "anthropic", "baseUrl": s.url }), None).unwrap();
        assert_eq!(list_models(&c, TIMEOUT).unwrap(), ["b", "a"]);
    });
    assert_eq!(s.asked()[1].line, "GET /v1/models?limit=100&after_id=b HTTP/1.1");
}

/// What `ant auth login` leaves.
fn signed_in(name: &str, base: &str, expires: i64) -> Place {
    let dir = place(name);
    let put = |at: &str, v: Value| {
        let file = dir.0.join(at);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, v.to_string()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        }
    };
    let auth = json!({ "type": "user_oauth", "client_id": "c" });
    put(
        "configs/work.json",
        json!({ "authentication": auth, "base_url": base, "workspace_id": "w" }),
    );
    fs::write(dir.0.join("active_config"), "work\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir.0.join("active_config"), fs::Permissions::from_mode(0o644)).unwrap();
    }
    put(
        "credentials/work.json",
        json!({ "access_token": "old", "refresh_token": "r-1", "expires_at": expires, "account_email": "a" }),
    );
    dir
}
const FAR: i64 = 9_999_999_999;

#[test]
fn who_signed_in_needs_no_key() {
    let s = stub(vec![(200, claude("{}"))]);
    let config = s.config("anthropic", "claude-opus-5-5");
    let dir = signed_in("signed", &s.url, FAR);
    let at = dir.0.to_str().unwrap();
    on(&[("ANTHROPIC_CONFIG_DIR", at)], || ask(&config, &plain()).unwrap());
    on(&[("ANTHROPIC_CONFIG_DIR", at), ("ANTHROPIC_AUTH_TOKEN", "t")], || {
        ask(&config, &plain()).unwrap()
    });
    let asked = s.asked();
    assert_eq!(asked[0].headers["authorization"], "Bearer old");
    assert_eq!(asked[0].headers["anthropic-workspace-id"], "w");
    assert_eq!(
        asked[0].headers["anthropic-beta"],
        "server-side-fallback-2026-07-01,oauth-2025-04-20"
    );
    assert_eq!(asked[1].headers["authorization"], "Bearer t");
    on(&[], || {
        assert_eq!(
            code(ask(&config, &plain())),
            ("no-key", "no API key on this machine".into())
        )
    });
    let named = [("ANTHROPIC_CONFIG_DIR", at), ("ANTHROPIC_PROFILE", "other")];
    on(&named, || assert_eq!(code(ask(&config, &plain())).0, "no-key"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = dir.0.join("credentials/work.json");
        fs::set_permissions(file, fs::Permissions::from_mode(0o644)).unwrap();
        on(&[("ANTHROPIC_CONFIG_DIR", at)], || {
            assert_eq!(code(ask(&config, &plain())).0, "no-key")
        });
    }
    assert_eq!(s.asked().len(), 2);
}

#[test]
fn a_sign_in_is_renewed_and_saved() {
    let new = json!({ "access_token": "new", "refresh_token": "r-2", "expires_in": 3600, "token_type": "Bearer" });
    // when it is about to end, and when it was refused
    for (expires, answers) in [
        (1, vec![(200, new.clone()), (200, claude("{}"))]),
        (FAR, vec![(401, json!({})), (200, new.clone()), (200, claude("{}"))]),
    ] {
        let s = stub(answers);
        let dir = signed_in("renewed", &s.url, expires);
        let vars = [("ANTHROPIC_CONFIG_DIR", dir.0.to_str().unwrap())];
        on(&vars, || {
            ask(&s.config("anthropic", "claude-haiku-5-5"), &plain()).unwrap()
        });
        let asked = s.asked();
        let renewal = &asked[asked.len() - 2];
        assert_eq!(renewal.line, "POST /v1/oauth/token HTTP/1.1");
        assert_eq!(renewal.headers["anthropic-beta"], "oauth-2025-04-20");
        assert_eq!(
            renewal.body,
            json!({ "grant_type": "refresh_token", "refresh_token": "r-1", "client_id": "c" })
        );
        assert_eq!(asked.last().unwrap().headers["authorization"], "Bearer new");
        let file = dir.0.join("credentials/work.json");
        let saved: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(
            (&saved["access_token"], &saved["refresh_token"]),
            (&json!("new"), &json!("r-2"))
        );
        assert_eq!(saved["account_email"], "a");
        assert!(saved["expires_at"].as_i64().unwrap() > 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(fs::read_dir(file.parent().unwrap()).unwrap().count(), 1);
    }
    // a refused renewal leaves what there was, and is not tried again
    let s = stub(vec![(400, json!({ "error": "invalid_grant" }))]);
    let dir = signed_in("not-renewed", &s.url, 1);
    let vars = [("ANTHROPIC_CONFIG_DIR", dir.0.to_str().unwrap())];
    let from = Instant::now();
    on(&vars, || {
        assert_eq!(code(ask(&s.config("anthropic", "m"), &plain())).0, "unreachable")
    });
    assert!(s.asked().len() == 1 && from.elapsed() < Duration::from_secs(2));
    assert!(
        fs::read_to_string(dir.0.join("credentials/work.json"))
            .unwrap()
            .contains("r-1")
    );
}
