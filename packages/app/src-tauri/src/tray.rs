//! Closing the last window leaves Forge in the system's tray, or ends the app: the user chooses, in the settings of this
//! machine. Neither stops the engine.

use tauri::{
    AppHandle, CloseRequestApi, Manager, Window, Wry,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_window_state::AppHandleExt;

use crate::{WINDOW_STATE, bridge::Bridge, show};

/// What the icon's menu says; there is none on a desktop without a tray.
pub struct Tray {
    open: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

/// The library that shows the icon is not in every Linux, and asking for it without it would end the app.
#[cfg(target_os = "linux")]
fn has_tray() -> bool {
    let names = ["libayatana-appindicator3.so.1", "libappindicator3.so.1"];
    // SAFETY: the system's own library, which does nothing when loaded
    names.iter().any(|n| unsafe { libloading::Library::new(n) }.is_ok())
}
#[cfg(not(target_os = "linux"))]
fn has_tray() -> bool {
    true
}

pub fn make(app: &AppHandle) -> tauri::Result<()> {
    if !has_tray() {
        return Ok(());
    }
    // the interface says them again in the user's language
    let open = MenuItem::with_id(app, "open", "Open Forge", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Forge", true, None::<&str>)?;
    let mut icon = TrayIconBuilder::with_id("forge")
        .tooltip(app.config().product_name.clone().unwrap_or_default())
        .menu(&Menu::with_items(app, &[&open, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|icon, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show(icon.app_handle());
            }
        });
    if let Some(image) = app.default_window_icon() {
        icon = icon.icon(image.clone());
    }
    icon.build(app)?;
    app.manage(Tray { open, quit });
    Ok(())
}

#[tauri::command]
pub fn tray_words(app: AppHandle, open: &str, quit: &str) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _: (Result<_, _>, Result<_, _>) = (tray.open.set_text(open), tray.quit.set_text(quit));
    }
}

/// Another window that still shows makes this an ordinary close.
pub fn closing(window: &Window, api: &CloseRequestApi) {
    let app = window.app_handle();
    let others = app.webview_windows();
    let last = !others
        .iter()
        .any(|(label, w)| label != window.label() && w.is_visible().unwrap_or(false));
    if !last || app.try_state::<Tray>().is_none() {
        return;
    }
    api.prevent_close();
    let (app, window) = (app.clone(), window.clone());
    tauri::async_runtime::spawn(async move {
        if !app.state::<Bridge>().stays_in_tray().await {
            return app.exit(0);
        }
        // in the window's own thread: from another, saving waits for this close, which waits for the saving
        let _ = app.clone().run_on_main_thread(move || {
            let _ = window.hide();
            // the app may end later without passing by here
            let _ = app.save_window_state(WINDOW_STATE);
        });
    });
}
