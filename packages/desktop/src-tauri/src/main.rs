//! Forge's desktop app: a window around the engine (`forge ui --app`). The page is the engine's own, so the app holds
//! no feature of Forge; the page gets no access to the system through the app either (no capabilities).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine;
mod settings;
mod texts;

use engine::{ask, Engine};
use settings::Settings;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread::{sleep, spawn};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{Color, NewWindowResponse};
use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;
use texts::texts;

const WINDOW: &str = "main";
const TRAY: &str = "background";

struct Forge {
    settings: Result<Settings, String>,
    engine: Mutex<Option<Engine>>, // None: not started by this app, so not ours to end
    connecting: AtomicBool,
    closing: AtomicBool,
}

fn main() {
    tauri::Builder::default()
        // first: a second start only shows the window that is already there
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .setup(|app| {
            let dev = app.config().identifier.ends_with(".dev");
            app.manage(Forge {
                settings: Settings::read(app.path().app_config_dir().ok(), dev),
                engine: Mutex::new(None),
                connecting: AtomicBool::new(false),
                closing: AtomicBool::new(false),
            });
            open_window(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let app = window.app_handle().clone();
                spawn(move || close(&app));
            }
        })
        .run(tauri::generate_context!())
        .expect("the window could not be created");
}

/* ---------- the window ---------- */

fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let title = app.config().product_name.clone().unwrap_or_default();
    let origin = app
        .state::<Forge>()
        .settings
        .as_ref()
        .ok()
        .and_then(|s| Url::parse(&s.url()).ok());
    let (for_links, for_windows, for_load) = (app.clone(), app.clone(), app.clone());
    WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(1360.0, 860.0)
        .min_inner_size(720.0, 480.0)
        .background_color(Color(9, 9, 11, 255)) // no white flash before the page
        .zoom_hotkeys_enabled(true)
        .enable_clipboard_access()
        .disable_drag_drop_handler() // the page takes dropped files itself
        .on_navigation(move |url| {
            if url.scheme() == "forge-app" {
                connect(&for_links);
                return false;
            }
            let ours = matches!(url.scheme(), "tauri" | "about" | "blob" | "data")
                || url.host_str() == Some("tauri.localhost")
                || origin.as_ref().is_some_and(|o| o.origin() == url.origin());
            if !ours {
                open_outside(&for_links, url);
            }
            ours
        })
        .on_new_window(move |url, _| {
            open_outside(&for_windows, &url);
            NewWindowResponse::Deny
        })
        .on_page_load(move |_, load| {
            // the app's own page is there: it can say how the start is going
            let own =
                load.url().scheme() == "tauri" || load.url().host_str() == Some("tauri.localhost");
            if own && load.event() == tauri::webview::PageLoadEvent::Finished {
                connect(&for_load);
            }
        })
        .build()?;
    Ok(())
}

/// Links that leave Forge go to the user's browser; anything else a page may ask for is refused.
fn open_outside(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WINDOW)
}

fn show(app: &AppHandle) {
    app.remove_tray_by_id(TRAY);
    if let Some(w) = window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn say(app: &AppHandle, text: &str, detail: &str, retry: bool) {
    let retry = if retry { texts().retry } else { "" };
    let args = serde_json::json!([text, detail, retry]);
    if let Some(w) = window(app) {
        let _ = w.eval(format!("show(...{args})"));
    }
}

/* ---------- the engine ---------- */

/// Finds or starts the engine and shows its page; one attempt at a time.
fn connect(app: &AppHandle) {
    if app.state::<Forge>().connecting.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    spawn(move || {
        let forge = app.state::<Forge>();
        match &forge.settings {
            Err(e) => say(&app, texts().bad_settings, e, false),
            Ok(settings) => match find_or_start(&app, settings) {
                Ok(started) => {
                    if let (Some(w), Ok(url)) = (window(&app), Url::parse(&settings.url())) {
                        let _ = w.navigate(url);
                    }
                    if started {
                        watch(&app);
                    }
                }
                Err(e) => say(&app, texts().failed, &e, true),
            },
        }
        forge.connecting.store(false, Ordering::SeqCst);
    });
}

/// Ok(true) when this app started it.
fn find_or_start(app: &AppHandle, settings: &Settings) -> Result<bool, String> {
    if settings.attach {
        say(app, texts().waiting_dev, "", false);
        while ask(settings.port).is_none() {
            sleep(Duration::from_millis(500));
        }
        return Ok(false);
    }
    say(app, texts().starting, "", false);
    // the engine of an app that has just closed may still be ending: it is not one to stay with
    let since = Instant::now();
    while let Some(other) = ask(settings.port) {
        if !other.held {
            return Ok(false);
        }
        if since.elapsed() > Duration::from_secs(15) {
            return Err(format!(
                "port {} is held by another Forge app",
                settings.port
            ));
        }
        sleep(Duration::from_millis(200));
    }
    let mut engine = Engine::start(settings)?;
    match engine.ready(settings.port) {
        Ok(()) => {
            *app.state::<Forge>().engine.lock().unwrap() = Some(engine);
            Ok(true)
        }
        Err(e) => {
            engine.stop();
            Err(e)
        }
    }
}

/// Says so when the engine ends on its own, instead of leaving a page that no longer answers.
fn watch(app: &AppHandle) {
    let app = app.clone();
    spawn(move || loop {
        sleep(Duration::from_secs(1));
        let forge = app.state::<Forge>();
        let mut engine = forge.engine.lock().unwrap();
        let Some(e) = engine.as_mut() else { return }; // the app is closing
        if !e.ended() {
            continue;
        }
        let words = e.last_words();
        *engine = None;
        drop(engine);
        return failed_page(&app, &words);
    });
}

fn failed_page(app: &AppHandle, words: &str) {
    if let Some(w) = window(app) {
        // the engine's page is still loaded: it is replaced by one that needs no engine
        let page = include_str!("../../page/index.html");
        let args = serde_json::json!([texts().ended, words, texts().retry]);
        let page = serde_json::json!(page);
        let _ = w.eval(format!(
            "document.open();document.write({page});document.close();show(...{args})"
        ));
    }
}

/* ---------- closing ---------- */

fn close(app: &AppHandle) {
    let forge = app.state::<Forge>();
    if forge.closing.swap(true, Ordering::SeqCst) {
        return;
    }
    if !is_busy(app) {
        return quit(app);
    }
    let t = texts();
    let mut dialog = app.dialog().message(t.busy).title("Forge").buttons(
        MessageDialogButtons::YesNoCancelCustom(
            t.background.into(),
            t.stop.into(),
            t.cancel.into(),
        ),
    );
    if let Some(w) = window(app) {
        dialog = dialog.parent(&w);
    }
    let answer = dialog.blocking_show_with_result();
    let chose = |label: &str| matches!(&answer, MessageDialogResult::Custom(c) if c == label);
    if matches!(answer, MessageDialogResult::Yes) || chose(t.background) {
        forge.closing.store(false, Ordering::SeqCst);
        to_background(app);
    } else if matches!(answer, MessageDialogResult::No) || chose(t.stop) {
        quit(app);
    } else {
        forge.closing.store(false, Ordering::SeqCst);
    }
}

/// An engine that does not answer may have an agent at work: the user is asked.
fn is_busy(app: &AppHandle) -> bool {
    let forge = app.state::<Forge>();
    let ours = forge.engine.lock().unwrap().is_some();
    ours && forge
        .settings
        .as_ref()
        .is_ok_and(|s| ask(s.port).is_none_or(|i| i.busy))
}

fn quit(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.hide(); // the engine may take a moment to end
    }
    let engine = app.state::<Forge>().engine.lock().unwrap().take();
    if let Some(engine) = engine {
        engine.stop();
    }
    app.exit(0);
}

/// No window, a tray icon, and the end when the agents are done.
fn to_background(app: &AppHandle) {
    if tray(app).is_err() {
        return; // without a way back, the window stays
    }
    if let Some(w) = window(app) {
        let _ = w.hide();
    }
    let app = app.clone();
    spawn(move || {
        let mut idle = 0;
        while idle < 3 {
            sleep(Duration::from_secs(5));
            if window(&app).is_none_or(|w| w.is_visible().unwrap_or(true)) {
                return; // opened again
            }
            idle = if is_busy(&app) { 0 } else { idle + 1 }; // between two turns nothing runs for a moment
        }
        quit(&app);
    });
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", texts().open, true, None::<&str>)?;
    let stop = MenuItem::with_id(app, "quit", texts().quit, true, None::<&str>)?;
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip("Forge")
        .menu(&Menu::with_items(app, &[&open, &stop])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            _ => {
                let app = app.clone();
                spawn(move || quit(&app));
            }
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    ..
                }
            ) {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
