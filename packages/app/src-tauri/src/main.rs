//! `forge-app`: the window of Forge. The interface comes inside it and the work is done by `forge-core`, reached through
//! `bridge.rs`: the window passes calls on and holds no feature of Forge. Closing it stops nothing that is running.

#![cfg_attr(windows, windows_subsystem = "windows")]

mod bridge;
mod frame;
mod settings;
mod tray;

use std::sync::atomic::{AtomicU32, Ordering};

use settings::Settings;
use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    webview::{Color, NewWindowResponse, PageLoadEvent},
};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

const WINDOW: &str = "main";
/// What a window keeps from one time to the next.
const WINDOW_STATE: StateFlags = StateFlags::SIZE
    .union(StateFlags::POSITION)
    .union(StateFlags::MAXIMIZED);

/// After an update: this window opens again as the new version.
#[tauri::command]
fn restart(app: tauri::AppHandle) {
    app.restart();
}

fn main() {
    let mut context = tauri::generate_context!();
    let settings = Settings::read(&context.config().identifier);
    // the engine that Forge Dev starts on this side is for development too: never on the real data
    if settings.as_ref().is_ok_and(Settings::is_dev)
        && let Err(why) = forge_protocol::home::use_development()
    {
        eprintln!("forge-app: {why}");
    }
    if let Some(page) = settings.as_ref().ok().and_then(|s| Url::parse(&s.page).ok()) {
        context.config_mut().build.dev_url = Some(page);
    }
    tauri::Builder::default()
        // first: a second start only shows the window that is already there
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(WINDOW_STATE)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            bridge::call,
            bridge::connect,
            bridge::update_own,
            bridge::open,
            bridge::send,
            bridge::close,
            bridge::save,
            restart,
            tray::tray_words,
            frame::window,
            frame::maximize_at,
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                tray::closing(window, api);
            }
        })
        .register_asynchronous_uri_scheme_protocol("forge", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn(async move { responder.respond(bridge::file(&app, &request).await) });
        })
        .setup(move |app| {
            app.manage(bridge::Bridge::new(settings));
            tray::make(app.handle())?;
            open_window(app.handle(), WINDOW, WebviewUrl::App("index.html".into()))?;
            Ok(())
        })
        .build(context)
        .expect("the window could not be created")
        .run(|_app, _event| {
            // the icon of the dock brings the window back
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                show(_app);
            }
        });
}

/// The interface: from inside the app, or from the development server.
fn is_ours(app: &AppHandle, url: &Url) -> bool {
    let dev = app.config().build.dev_url.as_ref();
    matches!(url.scheme(), "tauri" | "about" | "blob" | "data" | "forge")
        || matches!(url.host_str(), Some("tauri.localhost" | "forge.localhost"))
        || dev.is_some_and(|d| cfg!(dev) && d.origin() == url.origin())
}

fn open_window(app: &AppHandle, label: &str, page: WebviewUrl) -> tauri::Result<()> {
    let (for_links, for_windows) = (app.clone(), app.clone());
    frame::without(WebviewWindowBuilder::new(app, label, page), app)
        .title(app.config().product_name.clone().unwrap_or_default())
        .inner_size(1360.0, 860.0)
        .min_inner_size(720.0, 480.0)
        .background_color(Color(9, 9, 11, 255)) // no white flash before the page
        .zoom_hotkeys_enabled(true)
        .enable_clipboard_access()
        .disable_drag_drop_handler() // the page takes dropped files itself
        .on_navigation(move |url| {
            let ours = is_ours(&for_links, url);
            if !ours {
                open_outside(&for_links, url);
            }
            ours
        })
        .on_new_window(move |url, _| {
            another(&for_windows, &url);
            NewWindowResponse::Deny
        })
        .on_document_title_changed(|window, title| {
            // the page ends its titles with "Forge"; the window, with the name of this app, Forge Dev's included
            let name = window.app_handle().config().product_name.as_deref().unwrap_or("Forge");
            let shown = match title.strip_suffix(" · Forge") {
                Some(page) => format!("{page} - {name}"),
                None => name.into(),
            };
            let _ = window.set_title(&shown);
        })
        .on_page_load(|window, load| {
            if load.event() == PageLoadEvent::Started {
                bridge::forget(&window); // a page that reloads no longer hears what it asked for
            }
        })
        .build()?;
    Ok(())
}

/// A page of Forge opened apart (Ctrl and a click) is one more window; any other link is for the browser.
fn another(app: &AppHandle, url: &Url) {
    static NEXT: AtomicU32 = AtomicU32::new(2);
    if !is_ours(app, url) {
        return open_outside(app, url);
    }
    if matches!(url.scheme(), "http" | "https" | "tauri") && url.host_str() != Some("forge.localhost") {
        let app = app.clone();
        let page = format!(
            "{}{}",
            url.path().trim_start_matches('/'),
            url.query().map_or_else(String::new, |q| format!("?{q}"))
        );
        // not from inside the event of the first window, which waits for this one
        tauri::async_runtime::spawn(async move {
            let label = format!("window-{}", NEXT.fetch_add(1, Ordering::Relaxed));
            let _ = open_window(&app, &label, WebviewUrl::App(page.into()));
        });
    }
}

/// Links that leave Forge go to the user's browser; anything else a page may ask for is refused.
fn open_outside(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn show(app: &AppHandle) {
    let first = app.get_webview_window(WINDOW);
    if let Some(w) = first.or_else(|| app.webview_windows().into_values().next()) {
        let _: (Result<_, _>, Result<_, _>) = (w.unminimize(), w.show());
        let _ = WebviewWindow::set_focus(&w);
    }
}
