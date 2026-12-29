//! Who `ant auth login` signed in: the profile it leaves on this machine, for when there is no API key. Its token lasts
//! hours and is renewed here, and what comes back is saved, or the user would have to sign in again.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use serde_json::{Value, json};

use super::{Fail, Request, env, send};
use crate::{clock, disk, flow::turn::held};

pub const BETA: &str = "oauth-2025-04-20";
/// A token about to end is renewed.
const MARGIN: i64 = 30;

/// None: nobody signed in, or what is there cannot be used.
pub struct SignIn {
    config: Value,
    credentials: PathBuf,
}

fn folder() -> Option<PathBuf> {
    if let Some(dir) = env("ANTHROPIC_CONFIG_DIR") {
        return Some(dir.into());
    }
    if cfg!(windows) {
        let roaming = || Some(Path::new(&env("USERPROFILE")?).join("AppData").join("Roaming"));
        return Some(env("APPDATA").map(PathBuf::from).or_else(roaming)?.join("Anthropic"));
    }
    let config = || Some(Path::new(&env("HOME")?).join(".config"));
    Some(
        env("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(config)?
            .join("anthropic"),
    )
}

/// A file that others could have written, or read when it has a token, is not to be trusted.
fn read(file: &Path, others: u32) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = fs::metadata(file).ok()?;
        // SAFETY: only asks who runs this
        let me = unsafe { libc::geteuid() };
        if m.mode() & others != 0 || (me != 0 && m.uid() != me) {
            return None;
        }
    }
    let _ = others;
    disk::read(file).ok()
}

pub fn find() -> Option<SignIn> {
    let dir = folder()?;
    // a sign-in of a server, by its own token: it goes before the profile, and is not done here
    let federated = env("ANTHROPIC_FEDERATION_RULE_ID").is_some()
        && env("ANTHROPIC_ORGANIZATION_ID").is_some()
        && (env("ANTHROPIC_IDENTITY_TOKEN_FILE").is_some() || env("ANTHROPIC_IDENTITY_TOKEN").is_some());
    let named = env("ANTHROPIC_PROFILE");
    if named.is_none() && federated {
        return None;
    }
    let profile = named
        .or_else(|| Some(read(&dir.join("active_config"), 0o022)?.trim().to_string()))
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| "default".into());
    let file = format!("{profile}.json");
    let config: Value = serde_json::from_str(&read(&dir.join("configs").join(&file), 0o022)?).ok()?;
    if config["authentication"]["type"] != "user_oauth" {
        return None;
    }
    let own = config["authentication"]["credentials_path"]
        .as_str()
        .filter(|p| !p.is_empty());
    let credentials = own.map_or_else(|| dir.join("credentials").join(&file), PathBuf::from);
    Some(SignIn { config, credentials })
}

impl SignIn {
    pub fn workspace(&self) -> Option<String> {
        let own = self.config["workspace_id"].as_str().map(String::from);
        own.or_else(|| env("ANTHROPIC_WORKSPACE_ID")).filter(|w| !w.is_empty())
    }

    /// `renew`: the one there was just refused. `base`: where the requests go, when the profile says nothing.
    pub fn token(&self, base: &str, renew: bool, timeout: Duration) -> Result<String, Fail> {
        // a token to renew with is good once: two at the same time would sign the user out
        static ONE: Mutex<()> = Mutex::new(());
        let _one = held(&ONE);
        let text = read(&self.credentials, 0o077).ok_or(Fail::NoKey)?;
        let mut saved: Value = serde_json::from_str(&text).map_err(|_| Fail::NoKey)?;
        let token = saved["access_token"].as_str().filter(|t| !t.is_empty());
        let token = token.ok_or(Fail::NoKey)?.to_string();
        let now = clock::now().timestamp().as_second();
        let fresh = saved["expires_at"].as_f64().is_none_or(|at| (now + MARGIN) < at as i64);
        if fresh && !renew {
            return Ok(token);
        }
        let known = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(String::from);
        let with = known(&saved["refresh_token"]).ok_or(Fail::NoKey)?;
        let client = known(&self.config["authentication"]["client_id"]).ok_or(Fail::NoKey)?;
        let own = known(&self.config["base_url"]).or_else(|| env("ANTHROPIC_BASE_URL"));
        let base = own.unwrap_or_else(|| base.into());
        if !safe(&base) {
            return Err(Fail::Down);
        }
        let answer = send(&Request {
            url: format!("{}/v1/oauth/token", base.trim_end_matches('/')),
            headers: vec![
                ("Content-Type".into(), "application/json".into()),
                ("anthropic-beta".into(), BETA.into()),
            ],
            body: Some(json!({ "grant_type": "refresh_token", "refresh_token": with, "client_id": client })),
            timeout,
            redirects: false,
        })?;
        let new = answer.json();
        let bearer = new["token_type"]
            .as_str()
            .is_none_or(|t| t.eq_ignore_ascii_case("bearer"));
        let lasts = new["expires_in"]
            .as_f64()
            .or_else(|| new["expires_in"].as_str()?.parse().ok());
        let (true, true, Some(token), Some(lasts)) = (answer.ok(), bearer, known(&new["access_token"]), lasts) else {
            return Err(Fail::Down);
        };
        for (k, v) in [
            ("version", json!("1.0")),
            ("type", json!("oauth_token")),
            ("access_token", json!(token)),
            ("expires_at", json!(clock::now().timestamp().as_second() + lasts as i64)),
            ("refresh_token", json!(known(&new["refresh_token"]).unwrap_or(with))),
        ] {
            saved[k] = v;
        }
        write(&self.credentials, &saved).map_err(|_| Fail::Down)?;
        Ok(token)
    }
}

/// What signs the user in does not go out in the clear.
fn safe(base: &str) -> bool {
    url::Url::parse(base).is_ok_and(|u| {
        u.scheme() == "https"
            || u.scheme() == "http" && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
    })
}

/// Whole or not at all, and for its owner only.
fn write(file: &Path, v: &Value) -> std::io::Result<()> {
    use std::io::Write;
    // where a link leads, and not over it
    let file = fs::canonicalize(file)?;
    let new = file.with_extension(format!("{}.tmp", crate::ids::stamp()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options.open(&new).and_then(|mut f| {
        f.write_all(serde_json::to_string_pretty(v)?.as_bytes())?;
        f.sync_all()
    });
    let done = written.and_then(|()| fs::rename(&new, file));
    if done.is_err() {
        let _ = fs::remove_file(&new);
    }
    done
}
