//! Between the interface and the engine, and nothing else: a call goes on as it came, and so does its answer. A call that
//! goes on for a while (live data, the terminal, a file being sent) is known by its number until it ends.

use std::{
    collections::HashMap,
    sync::{Mutex, PoisonError},
    time::Duration,
};

use forge_protocol::{
    client::{Part, failure},
    keeper::Keeper,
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
use tokio::{
    io::AsyncWriteExt,
    sync::{OnceCell, mpsc},
};

use crate::settings::Settings;

/// The only ones whose bytes the page asks for by an address (an image, a video).
const FILES: [&str; 4] = ["file.read", "note.image", "project.image", "profile.photo"];
/// A video asks for all that is left of it each time; it gets this much, and asks again.
const PART: u64 = 4 * 1024 * 1024;

/// The ones that go on, by the window and the number it gave, and where what is sent to each goes.
type Calls = HashMap<(String, u32), mpsc::Sender<Vec<u8>>>;

pub struct Bridge {
    settings: Result<Settings, String>,
    keeper: OnceCell<Keeper>,
    calls: Mutex<Calls>,
}

impl Bridge {
    pub fn new(settings: Result<Settings, String>) -> Self {
        Self {
            settings,
            keeper: OnceCell::new(),
            calls: Mutex::default(),
        }
    }
    async fn keeper(&self) -> Result<&Keeper, Failure> {
        let made = self.keeper.get_or_try_init(|| async {
            let settings = self.settings.as_ref().map_err(|e| failure("settings", e.as_str()))?;
            settings.keeper().await.map_err(|e| failure("settings", e))
        });
        made.await
    }
    /// Whether closing the window leaves Forge in the tray. Without an answer it does: nothing is lost that way.
    pub async fn stays_in_tray(&self) -> bool {
        let asked = async {
            let machine = self
                .keeper()
                .await?
                .client()
                .await?
                .call("machine.get", json!({}))
                .await?;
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
pub async fn call(bridge: State<'_, Bridge>, action: String, input: Value) -> Result<Value, Failure> {
    bridge.keeper().await?.client().await?.call(&action, input).await
}

/// Starts a call that goes on. `on` gets bytes as they are, and `{ event }`, then `{ done }` or `{ failed }` at the end.
#[tauri::command]
pub async fn open<R: Runtime>(
    window: WebviewWindow<R>,
    bridge: State<'_, Bridge>,
    id: u32,
    action: String,
    input: Value,
    on: Channel<InvokeResponseBody>,
) -> Result<(), Failure> {
    let key = (window.label().to_string(), id);
    let (to, mut pieces) = mpsc::channel(4);
    bridge.calls().insert(key.clone(), to);
    let opened = async { bridge.keeper().await?.client().await };
    let client = match opened.await {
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
    let mut call = bridge.keeper().await?.client().await?.open(&action, input, None).await;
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

/// An address of the page for a file: `forge://localhost/["file.read",{…}]`, encoded.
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
    let Ok((action, mut input)) = serde_json::from_str::<(String, Value)>(&asked) else {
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
            .keeper()
            .await?
            .client()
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
