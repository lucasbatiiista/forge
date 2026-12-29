//! The LLM Forge uses for small drafting jobs (a project's summary, say). Set per machine, since the model or the key
//! lives on the machine: `[llm]` in `local/machine.toml` (provider, base_url, model, api_key_env), or the user's own agent
//! with their subscription (provider "agent", agent). Local by default (Ollama, LM Studio, llama.cpp: any server with the
//! OpenAI chat API); hosted providers take an API key, which never goes into a file: the system's keychain when this
//! machine has one, or an environment variable. Two ways to talk: the OpenAI chat API and the Anthropic Messages API.

use std::{path::Path, sync::atomic::AtomicBool, sync::atomic::Ordering::Relaxed, thread, time::Duration};

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::{
    config,
    error::*,
    prompts, re, system,
    text::{cut, len, quoted, trim},
};

pub(crate) mod keychain;
mod sign_in;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Openai,
    Anthropic,
}
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    #[serde(skip)]
    pub id: &'static str,
    pub name: &'static str,
    pub base_url: &'static str,
    pub protocol: Protocol,
    pub key_env: Option<&'static str>,
    pub needs_key: bool,
}

const fn hosted(id: &'static str, name: &'static str, base_url: &'static str, key_env: &'static str) -> Provider {
    Provider {
        id,
        name,
        base_url,
        protocol: Protocol::Openai,
        key_env: Some(key_env),
        needs_key: true,
    }
}
const fn own(id: &'static str, name: &'static str, base_url: &'static str) -> Provider {
    Provider {
        id,
        name,
        base_url,
        protocol: Protocol::Openai,
        key_env: None,
        needs_key: false,
    }
}
pub static PROVIDERS: [Provider; 6] = [
    own("local", "Local server", "http://127.0.0.1:11434/v1"),
    hosted("openai", "OpenAI", "https://api.openai.com/v1", "OPENAI_API_KEY"),
    Provider {
        protocol: Protocol::Anthropic,
        ..hosted(
            "anthropic",
            "Anthropic",
            "https://api.anthropic.com",
            "ANTHROPIC_API_KEY",
        )
    },
    hosted(
        "gemini",
        "Google Gemini",
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "GEMINI_API_KEY",
    ),
    hosted(
        "openrouter",
        "OpenRouter",
        "https://openrouter.ai/api/v1",
        "OPENROUTER_API_KEY",
    ),
    own("custom", "Other (OpenAI API)", ""),
];
/// By id, as the settings' page wants them.
pub fn providers() -> Value {
    Value::Object(PROVIDERS.iter().map(|p| (p.id.into(), json!(p))).collect())
}
pub fn provider(id: &Value) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|p| id == p.id)
}
/// Older files, and who says nothing, mean the local server.
fn provider_or_local(id: &Value) -> &'static Provider {
    provider(id).unwrap_or(&PROVIDERS[0])
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiConfig {
    pub provider: &'static Provider,
    pub base_url: String,
    pub model: String,
    pub key_env: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LlmConfig {
    Api(ApiConfig),
    Agent(String),
}
impl Serialize for LlmConfig {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            Self::Agent(agent) => json!({ "provider": "agent", "agent": agent }),
            Self::Api(c) => {
                json!({ "provider": c.provider.id, "baseUrl": c.base_url, "model": c.model, "keyEnv": c.key_env })
            }
        }
        .serialize(s)
    }
}

/// Where a request goes. No `Debug`: the key must not end in a log.
#[derive(Clone)]
pub struct Conn {
    pub provider: &'static Provider,
    pub base_url: String,
    key: Option<String>,
}

fn is_env_name(s: &str) -> bool {
    re!("^[A-Z_][A-Z0-9_]{0,63}$").is_match(s)
}

// ---------- the setting ----------

pub fn read(home: &Path) -> Option<LlmConfig> {
    let llm = &config::read(&config::machine_file(home))["llm"];
    let text = |k: &str| llm[k].as_str().filter(|s| !s.is_empty()).map(String::from);
    if llm["provider"] == "agent" {
        return text("agent").map(LlmConfig::Agent);
    }
    Some(LlmConfig::Api(ApiConfig {
        provider: provider_or_local(&llm["provider"]),
        base_url: text("base_url")?,
        model: text("model")?,
        key_env: text("api_key_env").filter(|k| is_env_name(k)),
    }))
}

/// `input`: { provider, baseUrl, model, keyEnv, apiKey, clearKey } or { provider: "agent", agent }; an empty `baseUrl`
/// takes the setting away. `agents`: the ones installed here that can answer.
pub fn write(home: &Path, input: &Value, agents: &[&str]) -> Result<Option<LlmConfig>> {
    let save = |lines: &[String]| config::write_section(&config::machine_file(home), "llm", &lines.join("\n"));
    let line = |k: &str, v: &str| format!("{k} = {}", quoted(v));
    if input["provider"] == "agent" {
        let Some(agent) = input["agent"].as_str().filter(|a| agents.contains(a)) else {
            let list = agents.join(", ");
            let list = if list.is_empty() { list } else { format!(": {list}") };
            return invalid(format!("pick an agent installed here{list}"));
        };
        save(&[line("provider", "agent"), line("agent", agent)])?;
        return Ok(Some(LlmConfig::Agent(agent.into())));
    }
    let base_url = match input.get("baseUrl") {
        Some(v) if v.is_null() || v == "" => {
            save(&[])?;
            return Ok(None);
        }
        v => v,
    };
    let provider = provider_or_local(&input["provider"]);
    let base_url = clean_base_url(base_url.unwrap_or(&json!(provider.base_url)))?;
    let model = input["model"].as_str().filter(|m| len(m) <= 200).map(trim);
    let Some(model) = model.filter(|m| !m.is_empty()) else {
        return invalid("pick a model");
    };
    let given = |k: &str| input[k].as_str().map(trim).filter(|s| !s.is_empty());
    let key_env = given("keyEnv");
    if key_env.is_some_and(|k| !is_env_name(k)) {
        return invalid("invalid variable name");
    }
    // a new key goes to the keychain first, so a refusal leaves the file as it was
    if let Some(key) = given("apiKey") {
        let none = || Error::new(Code::NoKey, "this machine has no keychain");
        keychain::set(provider.id, key).map_err(|_| none())?;
    } else if input["clearKey"] == true {
        let _ = keychain::remove(provider.id);
    }
    let mut lines = vec![
        line("provider", provider.id),
        line("base_url", &base_url),
        line("model", model),
    ];
    lines.extend(key_env.map(|k| line("api_key_env", k)));
    save(&lines)?;
    Ok(Some(LlmConfig::Api(ApiConfig {
        provider,
        base_url,
        model: model.into(),
        key_env: key_env.map(Into::into),
    })))
}

pub fn clean_base_url(v: &Value) -> Result<String> {
    let url = v.as_str().filter(|s| len(s) <= 300);
    let url = url.and_then(|s| url::Url::parse(trim(s)).ok());
    match url.filter(|u| matches!(u.scheme(), "http" | "https")) {
        Some(u) => Ok(u.as_str().trim_end_matches('/').into()),
        None => invalid("invalid address"),
    }
}

// ---------- the API key: an environment variable or the keychain; never a file ----------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum KeySource {
    Env { name: String },
    Keychain,
}

/// Asked again while there is none: one may open later, as the user signs in.
pub fn keychain_available() -> bool {
    static FOUND: AtomicBool = AtomicBool::new(false);
    FOUND.load(Relaxed) || {
        let found = keychain::available();
        FOUND.fetch_or(found, Relaxed);
        found
    }
}

fn find_key(provider: &Provider, key_env: Option<&str>) -> Option<(String, KeySource)> {
    let set = |name: &str| {
        system::var(name)
            .filter(|v| !v.is_empty())
            .map(|v| (v, name.to_string()))
    };
    if let Some((key, name)) = key_env.and_then(set).or_else(|| provider.key_env.and_then(set)) {
        return Some((key, KeySource::Env { name }));
    }
    let key = keychain::get(provider.id).ok().flatten()?;
    Some((key, KeySource::Keychain))
}
/// Where the key of the setting is; never the key.
pub fn key_source(config: Option<&LlmConfig>) -> Option<KeySource> {
    match config? {
        LlmConfig::Api(c) => find_key(c.provider, c.key_env.as_deref()).map(|(_, source)| source),
        LlmConfig::Agent(_) => None,
    }
}

/// The connection to test or use, by the same `input` as `write`: a key typed there (not saved yet) wins over the stored
/// one.
pub fn connection(input: &Value, saved: Option<&LlmConfig>) -> Result<Conn> {
    let provider = provider_or_local(&input["provider"]);
    let base_url = clean_base_url(&input["baseUrl"])?;
    let given = |k: &str| input[k].as_str().map(trim).filter(|s| !s.is_empty());
    let saved = match saved {
        Some(LlmConfig::Api(c)) if c.provider == provider => c.key_env.as_deref(),
        _ => None,
    };
    let key_env = given("keyEnv").filter(|k| is_env_name(k)).or(saved);
    let key = given("apiKey").map(String::from);
    Ok(Conn {
        provider,
        base_url,
        key: key.or_else(|| find_key(provider, key_env).map(|(key, _)| key)),
    })
}
impl ApiConfig {
    fn connection(&self) -> Result<Conn> {
        Ok(Conn {
            provider: self.provider,
            base_url: clean_base_url(&json!(self.base_url))?,
            key: find_key(self.provider, self.key_env.as_deref()).map(|(key, _)| key),
        })
    }
}

// ---------- requests ----------

/// A variable of the entry's environment, as the Anthropic tools read theirs.
fn env(name: &str) -> Option<String> {
    let v = system::var(name)?;
    Some(trim(&v).to_string()).filter(|v| !v.is_empty())
}

struct Request {
    url: String,
    headers: Vec<(String, String)>,
    body: Option<Value>,
    timeout: Duration,
    redirects: bool,
}
struct Answer {
    status: u16,
    headers: ureq::http::HeaderMap,
    text: String,
}
impl Answer {
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
    fn json(&self) -> Value {
        serde_json::from_str(&self.text).unwrap_or_default()
    }
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name)?.to_str().ok().filter(|v| !v.is_empty())
    }
}
enum Fail {
    Timeout,
    Down,
    /// No key and nobody signed in.
    NoKey,
}

/// The proxy of whoever asked, and not of the engine.
fn proxy(url: &str) -> Option<ureq::Proxy> {
    let names = if url.starts_with("https:") {
        ["HTTPS_PROXY", "https_proxy"]
    } else {
        ["HTTP_PROXY", "http_proxy"]
    };
    let at = names.iter().find_map(|n| env(n))?;
    let not = ["NO_PROXY", "no_proxy"].iter().find_map(|n| env(n));
    let proxy = ureq::Proxy::new(&at).ok()?;
    let Some(not) = not else { return Some(proxy) };
    let mut b = ureq::Proxy::builder(proxy.protocol())
        .host(proxy.host())
        .port(proxy.port());
    if let Some(user) = proxy.username() {
        b = b.username(user);
    }
    if let Some(password) = proxy.password() {
        b = b.password(password);
    }
    not.split(',').fold(b, |b, host| b.no_proxy(host.trim())).build().ok()
}

fn send(r: &Request) -> std::result::Result<Answer, Fail> {
    let fail = |e: ureq::Error| match e {
        ureq::Error::Timeout(_) => Fail::Timeout,
        _ => Fail::Down,
    };
    let agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(r.timeout))
            .proxy(proxy(&r.url))
            .max_redirects(if r.redirects { 10 } else { 0 })
            .max_redirects_will_error(r.redirects)
            .redirect_auth_headers(ureq::config::RedirectAuthHeaders::SameHost)
            .user_agent(concat!("forge/", env!("CARGO_PKG_VERSION")))
            .build(),
    );
    let got = match &r.body {
        None => {
            let q = agent.get(&r.url);
            r.headers.iter().fold(q, |q, (k, v)| q.header(k, v)).call()
        }
        Some(body) => {
            let q = agent.post(&r.url);
            r.headers
                .iter()
                .fold(q, |q, (k, v)| q.header(k, v))
                .send(body.to_string())
        }
    };
    let mut got = got.map_err(fail)?;
    let bytes = got
        .body_mut()
        .with_config()
        .limit(64 << 20)
        .read_to_vec()
        .map_err(fail)?;
    Ok(Answer {
        status: got.status().as_u16(),
        headers: got.headers().clone(),
        text: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

fn no_key() -> Error {
    Error::new(Code::NoKey, "no API key on this machine")
}
fn refused() -> Error {
    Error::new(Code::NoKey, "the API key was refused")
}
fn bad_answer(why: &str) -> Error {
    Error::new(Code::BadAnswer, why)
}
fn unreachable(why: impl Into<String>) -> Error {
    Error::new(Code::Unreachable, why)
}

/// `late`: what to say of one that took too long.
fn openai(c: &Conn, path: &str, body: Option<Value>, timeout: Duration, late: &str) -> Result<Answer> {
    if c.provider.needs_key && c.key.is_none() {
        return Err(no_key());
    }
    let mut headers = Vec::new();
    headers.extend(c.key.as_ref().map(|k| ("Authorization".into(), format!("Bearer {k}"))));
    headers.extend(
        body.as_ref()
            .map(|_| ("Content-Type".into(), "application/json".into())),
    );
    let answer = send(&Request {
        url: format!("{}{path}", c.base_url),
        headers,
        body,
        timeout,
        redirects: true,
    });
    match answer {
        Ok(a) if a.status == 401 || a.status == 403 => Err(refused()),
        Ok(a) => Ok(a),
        Err(Fail::Timeout) if !late.is_empty() => Err(unreachable(late)),
        Err(_) => Err(unreachable(format!("no answer from {}", c.base_url))),
    }
}

/// Tried twice when what failed may work the next time.
fn anthropic(c: &Conn, path: &str, body: Option<&Value>, beta: &str, timeout: Duration) -> Result<Value> {
    let failed = |f: Fail| match f {
        Fail::NoKey => no_key(),
        Fail::Timeout => unreachable("the model took too long"),
        Fail::Down => unreachable(format!("no answer from {}", c.base_url)),
    };
    let key = c.key.clone().or_else(|| env("ANTHROPIC_API_KEY"));
    let key = key.or_else(|| env("ANTHROPIC_AUTH_TOKEN"));
    let signed = if key.is_none() { sign_in::find() } else { None };
    let mut request = Request {
        url: format!("{}{path}", c.base_url),
        headers: Vec::new(),
        body: body.cloned(),
        timeout,
        redirects: true,
    };
    let mut betas: Vec<&str> = [beta].into_iter().filter(|b| !b.is_empty()).collect();
    if signed.is_some() {
        betas.push(sign_in::BETA);
    }
    let custom = env("ANTHROPIC_CUSTOM_HEADERS").unwrap_or_default();
    let custom = custom.lines().filter_map(|l| l.split_once(':'));
    let mut renew = false;
    for again in [true, false] {
        let token = match (&key, &signed) {
            (Some(key), _) => key.clone(),
            (None, Some(signed)) => signed.token(&c.base_url, renew, timeout).map_err(failed)?,
            (None, None) => return Err(no_key()),
        };
        request.headers.clear();
        let mut set = |name: &str, value: String| {
            request.headers.retain(|(k, _)| !k.eq_ignore_ascii_case(name));
            request.headers.push((name.into(), value));
        };
        set("Accept", "application/json".into());
        set("anthropic-version", "2026-10-21".into());
        set("Authorization", format!("Bearer {token}"));
        if let Some(workspace) = signed.as_ref().and_then(sign_in::SignIn::workspace) {
            set("anthropic-workspace-id", workspace);
        }
        custom.clone().for_each(|(k, v)| set(k.trim(), v.trim().into()));
        if body.is_some() {
            set("Content-Type", "application/json".into());
        }
        if !betas.is_empty() {
            set("anthropic-beta", betas.join(","));
        }
        let answer = send(&request);
        let wait = match &answer {
            Ok(a) if a.ok() => return Ok(a.json()),
            Ok(a) => {
                renew = a.status == 401 && signed.is_some();
                (renew || worth_trying(a)).then(|| delay(a))
            }
            Err(_) => Some(DELAY),
        };
        if let Some(wait) = wait.filter(|_| again) {
            thread::sleep(wait);
            continue;
        }
        return Err(match answer {
            Ok(a) if a.status == 401 || a.status == 403 => refused(),
            Ok(a) => {
                let why = said(&a, &request.url);
                unreachable(format!("{} answered {}: {}", c.base_url, a.status, cut(&why, 200)))
            }
            Err(f) => failed(f),
        });
    }
    unreachable!("the second time always returns")
}

const DELAY: Duration = Duration::from_millis(500);
/// How long the server asks to wait.
fn delay(a: &Answer) -> Duration {
    let number = |name: &str| a.header(name)?.trim().parse::<f64>().ok().filter(|n| *n > 0.0);
    let ms = number("retry-after-ms").or_else(|| Some(number("retry-after")? * 1000.0));
    let ms = ms.filter(|ms| *ms <= f64::from(i32::MAX)); // what is not a time is not one to wait
    ms.map_or(DELAY, |ms| Duration::from_millis(ms as u64))
}
fn worth_trying(a: &Answer) -> bool {
    match a.header("x-should-retry") {
        Some("true") => true,
        Some("false") => false,
        _ => matches!(a.status, 408 | 409 | 429 | 500..),
    }
}

/// What an error of the API says, with what helps to find it.
fn said(a: &Answer, url: &str) -> String {
    let body = a.json();
    let e = &body["error"];
    let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(String::from);
    let shown = |v: &Value| v.as_str().map_or_else(|| v.to_string(), String::from);
    let own = text(&e["message"]);
    let message = own.clone().unwrap_or_else(|| match &body {
        Value::Null => a.text.clone(),
        b if !b["message"].is_null() && b["message"] != "" => shown(&b["message"]),
        b => b.to_string(),
    });
    let message = if message.is_empty() {
        "status code (no body)".into()
    } else {
        message
    };
    let request = a.header("request-id").map(String::from);
    let path = url::Url::parse(url).map(|u| u.path().to_string()).ok();
    let known: Vec<String> = [
        ("error_code", text(&e["details"]["error_code"])),
        ("request_id", request.or_else(|| text(&body["request_id"]))),
        ("path", path),
        ("type", text(&e["type"])),
    ]
    .into_iter()
    .filter_map(|(k, v)| Some(format!("{k}: {}", v?)))
    .collect();
    let details = match &e["details"] {
        Value::Null => None,
        Value::Object(o) if o.keys().all(|k| k == "error_code") => None,
        d => serde_json::to_string_pretty(d).ok().filter(|_| own.is_some()),
    };
    let details = details.map(|d| format!("\n\n{d}")).unwrap_or_default();
    format!("{} {message} ({}){details}", a.status, known.join(", "))
}

// ---------- models ----------

pub const LIST_TIMEOUT: Duration = Duration::from_secs(6);

/// The models a server offers; also the connection test.
pub fn list_models(c: &Conn, timeout: Duration) -> Result<Vec<String>> {
    let ids = |body: &Value| -> Vec<String> {
        let list = body["data"].as_array().into_iter().flatten();
        list.filter_map(|m| Some(m["id"].as_str()?.to_string())).collect()
    };
    if c.provider.protocol == Protocol::Anthropic {
        let mut out = Vec::new();
        let mut after = String::new();
        loop {
            let page = anthropic(c, &format!("/v1/models?limit=100{after}"), None, "", timeout)?;
            out.extend(ids(&page));
            match page["last_id"].as_str().filter(|_| page["has_more"] == true) {
                Some(last) if !last.is_empty() => after = format!("&after_id={}", crate::text::encode_part(last)),
                _ => return Ok(out),
            }
        }
    }
    let answer = openai(c, "/models", None, timeout, "")?;
    if !answer.ok() {
        return Err(unreachable(format!("{} answered {}", c.base_url, answer.status)));
    }
    let mut out = ids(&answer.json());
    match c.provider.id {
        // embeddings, audio, image and moderation models are listed too: keep the chat ones
        "openai" => out.retain(|id| {
            re!(r"^(gpt|o[0-9]|chatgpt)").is_match(id)
                && !re!("audio|realtime|image|transcribe|tts|search").is_match(id)
        }),
        "gemini" => {
            out = out
                .iter()
                .map(|id| id.strip_prefix("models/").unwrap_or(id).to_string())
                .collect();
            out.retain(|id| id.contains("gemini") && !re!("embedding|image|tts").is_match(id));
        }
        _ => {}
    }
    out.sort();
    Ok(out)
}

/// Where local servers usually listen.
pub const KNOWN_LOCAL: [(&str, &str); 3] = [
    ("Ollama", "http://127.0.0.1:11434/v1"),
    ("LM Studio", "http://127.0.0.1:1234/v1"),
    ("llama.cpp", "http://127.0.0.1:8080/v1"),
];
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServer {
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
}
/// The local servers that answer right now, with their models; `known`: those of `KNOWN_LOCAL`.
pub fn detect_local(known: &[(&str, &str)]) -> Vec<LocalServer> {
    let asked: Vec<_> = known
        .iter()
        .map(|(name, base_url)| {
            let (name, base_url) = (name.to_string(), base_url.to_string());
            system::spawn(move || {
                let c = Conn {
                    provider: &PROVIDERS[0],
                    base_url: base_url.clone(),
                    key: None,
                };
                let models = list_models(&c, Duration::from_millis(1500)).ok()?;
                Some(LocalServer { name, base_url, models })
            })
        })
        .collect();
    asked.into_iter().filter_map(|t| t.join().ok().flatten()).collect()
}

// ---------- asking ----------

/// The outer JSON object of a model's answer, tolerant of thinking aloud and of wrapping.
pub fn parse_object(content: &str) -> Result<Map<String, Value>> {
    let text = re!(r"(?s)<think>.*?</think>").replace_all(content, "");
    let json = text.find('{').zip(text.rfind('}')).and_then(|(a, b)| text.get(a..=b));
    json.and_then(|j| serde_json::from_str(j).ok())
        .ok_or_else(|| bad_answer("the model's answer was not the expected JSON"))
}

/// A read-only function the model may call; the text that `run` returns is cut to a fixed size.
pub struct Tool<'a> {
    pub name: &'a str,
    pub description: &'a str,
    /// A JSON schema: { type: "object", properties, required }.
    pub parameters: Value,
    pub run: Run<'a>,
}
pub type Run<'a> = Box<dyn Fn(&Value) -> Result<String> + 'a>;
const TOOL_RESULT_MAX: usize = 6000;
pub fn cut_result(out: String) -> String {
    match len(&out) {
        n if n > TOOL_RESULT_MAX => format!("{}\n[cut: {n} characters]", cut(&out, TOOL_RESULT_MAX)),
        _ => out,
    }
}
fn run_tool(tools: &[Tool], name: &str, args: Value, used: &mut Vec<String>) -> String {
    let Some(tool) = tools.iter().find(|t| t.name == name) else {
        return format!("unknown tool \"{name}\"");
    };
    used.push(name.into());
    let args = if args.is_object() { args } else { json!({}) };
    (tool.run)(&args).map_or_else(|e| format!("error: {e}"), cut_result)
}

pub const TIMEOUT: Duration = Duration::from_secs(240);
pub const MAX_CALLS: usize = 6;

#[derive(Debug, Clone, PartialEq)]
pub struct Answered {
    pub out: Map<String, Value>,
    /// The tools it called, in order.
    pub used: Vec<String>,
}
pub struct Ask<'a> {
    pub system: &'a str,
    pub user: &'a str,
    /// With none, it is one plain request.
    pub tools: &'a [Tool<'a>],
    /// How many times it may call them, in all: `MAX_CALLS`.
    pub max_calls: usize,
    /// For each request: `TIMEOUT`.
    pub timeout: Duration,
}

/// Asks for a JSON object back. The model may call the tools before it answers; a server or a model that does not know
/// them gets one plain request.
pub fn ask(config: &ApiConfig, ask: &Ask) -> Result<Answered> {
    let c = config.connection()?;
    match config.provider.protocol {
        Protocol::Anthropic => ask_anthropic(&c, &config.model, ask),
        Protocol::Openai => ask_openai(&c, &config.model, ask),
    }
}

const KEPT_ASKING: &str = "the model kept asking for more without answering";

fn ask_anthropic(c: &Conn, model: &str, ask: &Ask) -> Result<Answered> {
    // these take fallbacks on a refusal: the API runs the request again on another model
    let falls_back = re!("^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$").is_match(model);
    let beta = if falls_back {
        "server-side-fallback-2026-07-01"
    } else {
        ""
    };
    let tools: Vec<Value> = ask
        .tools
        .iter()
        .map(|t| json!({ "name": t.name, "description": t.description, "input_schema": t.parameters }))
        .collect();
    let mut messages = vec![json!({ "role": "user", "content": ask.user })];
    let mut used = Vec::new();
    for _ in 0..=ask.max_calls {
        let mut body = json!({
            "model": model,
            "max_tokens": 16000,
            "system": ask.system,
            "messages": messages,
            "output_config": { "effort": "low" }, // a short draft: no need for long reasoning
        });
        if !tools.is_empty() {
            body["tools"] = json!(tools);
            // out of calls: answer now
            let choice = if used.len() >= ask.max_calls { "none" } else { "auto" };
            body["tool_choice"] = json!({ "type": choice });
        }
        if falls_back {
            body["fallbacks"] = "default".into();
        }
        let mut answer = anthropic(c, "/v1/messages", Some(&body), beta, ask.timeout)?;
        let why = answer["stop_reason"].as_str().unwrap_or_default().to_string();
        // as it came: the next request needs all of it, thinking included
        let content = answer.get_mut("content").map(Value::take).unwrap_or_default();
        if why == "refusal" {
            return Err(bad_answer("the model declined to answer"));
        }
        if why == "pause_turn" && !tools.is_empty() {
            messages.push(json!({ "role": "assistant", "content": content }));
            continue;
        }
        let of = |kind: &'static str| {
            let blocks = content.as_array().into_iter().flatten();
            blocks.filter(move |b| b["type"] == kind)
        };
        if why != "tool_use" || of("tool_use").next().is_none() {
            let text: String = of("text").filter_map(|b| b["text"].as_str()).collect();
            return Ok(Answered {
                out: parse_object(&text)?,
                used,
            });
        }
        let results: Vec<Value> = of("tool_use")
            .map(|call| {
                let name = call["name"].as_str().unwrap_or_default();
                let result = run_tool(ask.tools, name, call["input"].clone(), &mut used);
                json!({ "type": "tool_result", "tool_use_id": call["id"], "content": result })
            })
            .collect();
        messages.push(json!({ "role": "assistant", "content": content }));
        messages.push(json!({ "role": "user", "content": results })); // every result of the turn in one message
    }
    Err(bad_answer(KEPT_ASKING))
}

fn ask_openai(c: &Conn, model: &str, ask: &Ask) -> Result<Answered> {
    let tools: Vec<Value> = ask
        .tools
        .iter()
        .map(|t| {
            let function = json!({ "name": t.name, "description": t.description, "parameters": t.parameters });
            json!({ "type": "function", "function": function })
        })
        .collect();
    let mut messages = vec![
        json!({ "role": "system", "content": ask.system }),
        json!({ "role": "user", "content": ask.user }),
    ];
    let mut used = Vec::new();
    let mut answer_now = false; // it must answer in JSON mode, without tools
    for round in 0..=ask.max_calls + 1 {
        let with_tools = !answer_now && !tools.is_empty() && used.len() < ask.max_calls;
        let mut body = json!({ "model": model, "messages": messages });
        if !c.provider.needs_key {
            body["temperature"] = json!(0.3); // some hosted reasoning models refuse one that is not the default
        }
        body["stream"] = false.into();
        // JSON mode and tools do not mix on every server: ask for JSON only on the answer without tools
        if with_tools {
            body["tools"] = json!(tools);
            body["tool_choice"] = "auto".into();
        } else {
            body["response_format"] = json!({ "type": "json_object" });
        }
        let late = format!("{model} took too long");
        let answer = openai(c, "/chat/completions", Some(body), ask.timeout, &late)?;
        if !answer.ok() {
            // a model that does not know tools (Ollama: "does not support tools"): one plain request instead
            if round == 0 && with_tools && answer.status == 400 && re!("(?i)tool").is_match(&answer.text) {
                return ask_openai(c, model, &Ask { tools: &[], ..*ask });
            }
            let text = cut(&answer.text, 200);
            return Err(unreachable(format!(
                "{} answered {}: {text}",
                c.base_url, answer.status
            )));
        }
        let message = answer.json().pointer("/choices/0/message").cloned().unwrap_or_default();
        let calls = message["tool_calls"].as_array().filter(|_| !tools.is_empty());
        let Some(calls) = calls.filter(|calls| !calls.is_empty()) else {
            let Some(content) = message["content"].as_str() else {
                return Err(bad_answer("the model gave no answer"));
            };
            match parse_object(content) {
                Ok(out) => return Ok(Answered { out, used }),
                Err(e) if !with_tools => return Err(e),
                Err(_) => {}
            }
            // answered in prose (no JSON mode while tools are offered): once more, in JSON mode, with what it read
            messages.push(json!({ "role": "assistant", "content": content }));
            messages.push(json!({ "role": "user", "content": prompts::whole("json-only") }));
            answer_now = true;
            continue;
        };
        messages.push(json!({ "role": "assistant", "content": message["content"], "tool_calls": calls }));
        for call in calls {
            let f = &call["function"];
            let args = f["arguments"].as_str().and_then(|a| serde_json::from_str(a).ok());
            let name = f["name"].as_str().unwrap_or_default();
            let result = run_tool(ask.tools, name, args.unwrap_or_default(), &mut used);
            messages.push(json!({ "role": "tool", "tool_call_id": call["id"], "content": result }));
        }
    }
    Err(bad_answer(KEPT_ASKING))
}
