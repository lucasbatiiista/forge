//! Between the interface and the engine, and nothing else: a call goes on as it came, and so does its answer. A call that
//! goes on for a while (live data, the terminal, a file being sent) is known by its number until it ends.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use forge_protocol::{
    VERSION,
    client::{Client, Part, engine_program, failure},
    keeper::Keeper,
    machines::{self, HERE},
    wire::Failure,
};
use percent_encoding::percent_decode_str;
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, Runtime, State, WebviewWindow,
    http::{Request, Response, StatusCode, header},
    ipc::{Channel, InvokeBody, InvokeResponseBody},
};
use tauri_plugin_dialog::DialogExt;
use tokio::{io::AsyncWriteExt, sync::mpsc};

use crate::settings::Settings;

/// The only ones whose bytes the page asks for by an address (an image, a video).
const FILES: [&str; 4] = ["file.read", "note.image", "project.image", "profile.photo"];
/// A video asks for all that is left of it each time; it gets this much, and asks again.
const PART: u64 = 4 * 1024 * 1024;

/// The ones that go on, by the window and the number it gave, and where what is sent to each goes.
type Calls = HashMap<(String, u32), mpsc::Sender<Vec<u8>>>;

pub struct Bridge {
    settings: Result<Settings, String>,
    /// One for each computer that was used, by its id. A page says in every call which one it is of: what it still saves
    /// while another is chosen goes to its own.
    keepers: tokio::sync::Mutex<HashMap<String, Arc<Keeper>>>,
    calls: Mutex<Calls>,
}

impl Bridge {
    pub fn new(settings: Result<Settings, String>) -> Self {
        Self {
            settings,
            keepers: tokio::sync::Mutex::default(),
            calls: Mutex::default(),
        }
    }
    fn settings(&self) -> Result<&Settings, Failure> {
        self.settings.as_ref().map_err(|e| failure("settings", e.as_str()))
    }
    async fn keeper(&self, machine: &str) -> Result<Arc<Keeper>, Failure> {
        let mut keepers = self.keepers.lock().await;
        if let Some(k) = keepers.get(machine) {
            return Ok(k.clone());
        }
        let made = self.settings()?.keeper(machine).await;
        let new = Arc::new(made.map_err(|e| failure("settings", e))?);
        keepers.insert(machine.into(), new.clone());
        Ok(new)
    }
    async fn client(&self, machine: &str) -> Result<Client, Failure> {
        self.keeper(machine).await?.client().await
    }
    /// Whether closing the window leaves Forge in the tray. Without an answer it does: nothing is lost that way.
    pub async fn stays_in_tray(&self) -> bool {
        let asked = async {
            // of the computer the window is on, whichever it shows
            let machine = self.client(HERE).await?.call("machine.get", json!({})).await?;
            Ok::<_, Failure>(machine["closeToTray"] != false)
        };
        let soon = Duration::from_secs(1);
        tokio::time::timeout(soon, asked)
            .await
            .map_or(true, |a| a.unwrap_or(true))
    }
    fn calls(&self) -> std::sync::MutexGuard<'_, Calls> {
        self.calls.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[tauri::command]
pub async fn call(bridge: State<'_, Bridge>, machine: String, action: String, input: Value) -> Result<Value, Failure> {
    if action.starts_with("machines.") {
        return of_here(&bridge, &action, &input).await;
    }
    bridge.client(&machine).await?.call(&action, input).await
}

/// The list of computers is of this one: no engine answers for it.
async fn of_here(bridge: &Bridge, action: &str, input: &Value) -> Result<Value, Failure> {
    let settings = bridge.settings()?;
    let fixed = settings.is_fixed();
    if fixed && action == "machines.here" {
        return Err(failure(
            "invalid",
            "where this Forge works was said when it was started",
        ));
    }
    let mut done = machines::act(action, input).await?;
    if action == "machines.list" {
        done["here"]["fixed"] = json!(fixed);
        if fixed {
            done["here"]["wsl"] = json!(settings.distro());
        }
    }
    // the next use connects as the list now says: another computer may get the id of one that left
    let changed = match action {
        "machines.here" => Some(HERE),
        "machines.remove" => done["id"].as_str(),
        _ => None,
    };
    if let Some(id) = changed {
        bridge.keepers.lock().await.remove(id);
    }
    Ok(done)
}

/// Whether the computer the page is of can be used, before anything of it shows. `again`: the user asked.
#[tauri::command]
pub async fn connect(bridge: State<'_, Bridge>, machine: String, again: bool) -> Result<Value, Failure> {
    let settings = bridge.settings()?;
    let fixed = settings.is_fixed();
    if machine == HERE && !fixed && machines::is_first_time()? {
        let distros = machines::distros().await;
        if !distros.is_empty() {
            return Ok(json!({ "choose": distros }));
        }
    }
    let keeper = bridge.keeper(&machine).await?;
    if again {
        keeper.again().await;
    }
    let engine = keeper.client().await?.engine.clone();
    // one of this same computer is replaced by itself when it is older; Forge Dev's changes under the window
    let far = machine != HERE || (!fixed && !settings.is_dev() && machines::wsl()?.is_some());
    Ok(json!({ "version": engine.version, "catalogue": engine.catalogue, "far": far, "own": VERSION }))
}

/// The programs of this computer when its engine is another one, in WSL: that one only updates its own.
#[tauri::command]
pub async fn update_own() -> Result<(), Failure> {
    let mut c = tokio::process::Command::new(engine_program());
    c.arg("update");
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // no console window
    let done = c.output().await.map_err(|e| failure("not-started", e.to_string()))?;
    if done.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&done.stderr);
    Err(failure("failed", said.trim().trim_start_matches("forge-core: ")))
}

/// Starts a call that goes on. `on` gets bytes as they are, and `{ event }`, then `{ done }` or `{ failed }` at the end.
#[tauri::command]
pub async fn open<R: Runtime>(
    window: WebviewWindow<R>,
    bridge: State<'_, Bridge>,
    machine: String,
    id: u32,
    action: String,
    input: Value,
    on: Channel<InvokeResponseBody>,
) -> Result<(), Failure> {
    let key = (window.label().to_string(), id);
    let (to, mut pieces) = mpsc::channel(4);
    bridge.calls().insert(key.clone(), to);
    let client = match bridge.client(&machine).await {
        Ok(client) => client,
        Err(e) => {
            bridge.calls().remove(&key);
            return Err(e);
        }
    };
    let app = window.app_handle().clone();
    let mut call = client.open(&action, input, None).await;
    tauri::async_runtime::spawn(async move {
        loop {
            let part = tokio::select! {
                part = call.next() => part,
                piece = pieces.recv() => match piece {
                    Some(piece) => { call.send(piece).await; continue }
                    None => return, // closed by the page: dropped here, the engine is told
                },
            };
            let (body, last) = match part {
                Part::Bytes(data) => (InvokeResponseBody::Raw(data), false),
                Part::Event(event) => (InvokeResponseBody::Json(json!({ "event": event }).to_string()), false),
                Part::Done(done) => (InvokeResponseBody::Json(json!({ "done": done }).to_string()), true),
                Part::Failed(e) => (InvokeResponseBody::Json(json!({ "failed": e }).to_string()), true),
            };
            if on.send(body).is_err() || last {
                break;
            }
        }
        app.state::<Bridge>().calls().remove(&key);
    });
    Ok(())
}

/// A piece for a call that goes on, its number in the header `call`; an empty one says that there is no more.
#[tauri::command]
pub async fn send<R: Runtime>(
    window: WebviewWindow<R>,
    bridge: State<'_, Bridge>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), Failure> {
    let id = request
        .headers()
        .get("call")
        .and_then(|h| h.to_str().ok()?.parse().ok())
        .unwrap_or(0);
    let InvokeBody::Raw(piece) = request.body() else {
        return Err(failure("invalid", "only bytes are sent"));
    };
    let to = bridge.calls().get(&(window.label().to_string(), id)).cloned();
    let to = to.ok_or_else(|| failure("gone", "the call has ended"))?;
    // waits while the engine is still taking the ones before
    to.send(piece.clone())
        .await
        .map_err(|_| failure("gone", "the call has ended"))
}

#[tauri::command]
pub fn close<R: Runtime>(window: WebviewWindow<R>, bridge: State<'_, Bridge>, id: u32) {
    bridge.calls().remove(&(window.label().to_string(), id));
}

pub fn forget<R: Runtime>(window: &WebviewWindow<R>) {
    window
        .state::<Bridge>()
        .calls()
        .retain(|(label, _), _| label != window.label());
}

/// Keeps a file's bytes where the user says. False: they gave up.
#[tauri::command]
pub async fn save(
    app: AppHandle,
    bridge: State<'_, Bridge>,
    machine: String,
    action: String,
    input: Value,
    name: String,
) -> Result<bool, Failure> {
    let why = |e: std::io::Error| failure("io", e.to_string());
    let (to, chosen) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(name)
        .save_file(move |file| drop(to.send(file)));
    let Some(target) = chosen.await.ok().flatten().and_then(|f| f.into_path().ok()) else {
        return Ok(false);
    };
    let mut part = target.clone().into_os_string();
    part.push(".part");
    let mut file = tokio::fs::File::create(&part).await.map_err(why)?;
    let mut call = bridge.client(&machine).await?.open(&action, input, None).await;
    let done = loop {
        match call.next().await {
            Part::Bytes(data) => {
                if let Err(e) = file.write_all(&data).await {
                    break Err(why(e));
                }
            }
            Part::Event(_) => {}
            Part::Done(_) => break file.flush().await.map_err(why),
            Part::Failed(e) => break Err(e),
        }
    };
    drop(file);
    let done = match done {
        Ok(()) => tokio::fs::rename(&part, &target).await.map_err(why),
        failed => failed,
    };
    if done.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
    }
    done.map(|()| true)
}

/// An address of the page for a file: `forge://localhost/["file.read",{…},"here"]`, encoded. The computer is in it, or an
/// image kept by the page would show in place of another's.
pub async fn file(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let refused = |status: StatusCode, why: String| {
        Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(why.into_bytes())
            .unwrap_or_default()
    };
    let asked = percent_decode_str(request.uri().path().trim_start_matches('/'))
        .decode_utf8_lossy()
        .into_owned();
    let Ok((action, mut input, machine)) = serde_json::from_str::<(String, Value, String)>(&asked) else {
        return refused(StatusCode::BAD_REQUEST, "not an address of Forge".into());
    };
    if !FILES.contains(&action.as_str()) {
        return refused(StatusCode::FORBIDDEN, "not a file".into());
    }
    if let Some(range) = request.headers().get(header::RANGE).and_then(|r| r.to_str().ok()) {
        input["range"] = json!(shortened(range));
    }
    let found = async {
        let mut call = app
            .state::<Bridge>()
            .client(&machine)
            .await?
            .open(&action, input, None)
            .await;
        let (mut head, mut body) = (Value::Null, Vec::new());
        loop {
            match call.next().await {
                Part::Event(e) => head = e,
                Part::Bytes(b) => body.extend(b),
                Part::Done(_) => return Ok::<_, Failure>((head, body)),
                Part::Failed(e) => return Err(e),
            }
        }
    };
    match found.await {
        Ok((head, body)) => {
            let status = head["status"]
                .as_u64()
                .and_then(|s| StatusCode::from_u16(s as u16).ok());
            let mut answer = Response::builder()
                .status(status.unwrap_or(StatusCode::OK))
                // the page reads text files and images of its own through here too
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(header::CONTENT_LENGTH, body.len());
            for h in head["headers"].as_array().into_iter().flatten() {
                answer = answer.header(h[0].as_str().unwrap_or_default(), h[1].as_str().unwrap_or_default());
            }
            answer.body(body).unwrap_or_default()
        }
        Err(e) if e.code == "not-found" => refused(StatusCode::NOT_FOUND, e.message),
        Err(e) => refused(StatusCode::INTERNAL_SERVER_ERROR, e.message),
    }
}

fn shortened(range: &str) -> String {
    let parts = range.strip_prefix("bytes=").and_then(|r| r.split_once('-'));
    let Some((Ok(from), to)) = parts.map(|(a, b)| (a.parse::<u64>(), b.parse().unwrap_or(u64::MAX))) else {
        return range.into();
    };
    format!("bytes={from}-{}", to.min(from.saturating_add(PART - 1)))
}

#[cfg(test)]
mod tests {
    use super::shortened;

    #[test]
    fn a_video_gets_a_part_at_a_time() {
        assert_eq!(shortened("bytes=0-"), "bytes=0-4194303");
        assert_eq!(shortened("bytes=10-20"), "bytes=10-20");
        assert_eq!(shortened("bytes=5-99999999"), "bytes=5-4194308");
        assert_eq!(shortened("bytes=-5"), "bytes=-5");
    }
}
