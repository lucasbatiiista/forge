//! The window's own bar. The interface draws it, so that it follows the theme and holds what the page needs; here is what
//! only the system can do for it: move the window, minimize, maximize and close it. On macOS the three buttons stay the
//! system's, over the bar.

use serde_json::{Value, json};
use tauri::{AppHandle, Runtime, WebviewWindow, WebviewWindowBuilder};

/// Told to the page before it runs: the first thing drawn is already right.
fn about(app: &AppHandle) -> String {
    let name = app.config().product_name.as_deref().unwrap_or("Forge");
    let about = json!({ "name": name, "dev": cfg!(dev), "system": std::env::consts::OS });
    format!("window.__FORGE_WINDOW__ = {about};")
}

pub fn without<'a, R: Runtime, M: tauri::Manager<R>>(
    window: WebviewWindowBuilder<'a, R, M>,
    app: &AppHandle,
) -> WebviewWindowBuilder<'a, R, M> {
    let window = window.initialization_script(about(app));
    #[cfg(target_os = "macos")]
    return window
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 14.0));
    #[cfg(not(target_os = "macos"))]
    window.decorations(false).shadow(true)
}

/// What the bar asks. It answers how the window is, which the page draws.
#[tauri::command]
pub fn window(window: WebviewWindow, act: &str) -> Result<Value, String> {
    match act {
        "drag" => window.start_dragging(),
        "minimize" => window.minimize(),
        "maximize" if window.is_maximized().unwrap_or_default() => window.unmaximize(),
        "maximize" => window.maximize(),
        // as the system's own button: it may go to the tray
        "close" => window.close(),
        _ => Ok(()),
    }
    .map_err(|e| e.to_string())?;
    Ok(json!({
        "maximized": window.is_maximized().unwrap_or_default(),
        "fullscreen": window.is_fullscreen().unwrap_or_default(),
    }))
}

/// Where the page drew the maximize button, in pixels of the screen: Windows 11 offers its layouts over it.
#[tauri::command]
pub fn maximize_at(window: WebviewWindow, x: i32, y: i32, width: i32, height: i32) {
    #[cfg(windows)]
    layouts::place(&window, x, y, width, height);
    #[cfg(not(windows))]
    let _ = (window, x, y, width, height);
}

/// Windows opens its menu of layouts only over what says it is a maximize button, and the page is not asked: an invisible
/// window over the button says so, and does what the button does.
#[cfg(windows)]
mod layouts {
    use std::{ptr::null_mut, sync::Once};

    use tauri::WebviewWindow;
    use windows_sys::{
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, WPARAM},
            System::LibraryLoader::GetModuleHandleW,
            UI::{
                Input::KeyboardAndMouse::{TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent},
                WindowsAndMessaging::*,
            },
        },
        w,
    };

    const CLASS: *const u16 = w!("FORGE_MAXIMIZE");
    /// Of the edge that resizes the window, which stays free.
    const EDGE: i32 = 5;

    pub fn place(window: &WebviewWindow, x: i32, y: i32, width: i32, height: i32) {
        static CLASS_MADE: Once = Once::new();
        let Ok(parent) = window.hwnd() else { return };
        let parent: HWND = parent.0.cast();
        let edge = if window.is_maximized().unwrap_or_default() {
            0
        } else {
            EDGE
        };
        // SAFETY: commands run in the thread of the window, which owns it and this child; the child's data is a box that
        // it alone uses and frees when it is destroyed, with its parent
        unsafe {
            let module = GetModuleHandleW(std::ptr::null());
            CLASS_MADE.call_once(|| {
                let mut class: WNDCLASSW = std::mem::zeroed();
                class.lpfnWndProc = Some(said);
                class.hInstance = module;
                class.lpszClassName = CLASS;
                RegisterClassW(&class);
            });
            let mut over = FindWindowExW(parent, null_mut(), CLASS, std::ptr::null());
            if over.is_null() {
                over = CreateWindowExW(
                    WS_EX_NOREDIRECTIONBITMAP,
                    CLASS,
                    std::ptr::null(),
                    WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                    x,
                    y,
                    width,
                    height,
                    parent,
                    null_mut(),
                    module,
                    std::ptr::null(),
                );
                if over.is_null() {
                    return;
                }
                let page = Box::new(window.clone());
                SetWindowLongPtrW(over, GWLP_USERDATA, Box::into_raw(page) as isize);
            }
            SetWindowPos(over, HWND_TOP, x, y + edge, width, height - edge, SWP_NOACTIVATE);
        }
    }

    /// The page draws the button, and does not see the pointer that is over it.
    fn hover(page: &WebviewWindow, on: bool) {
        let _ = page.eval(format!(
            "window.dispatchEvent(new CustomEvent('forge:over-maximize', {{ detail: {on} }}))"
        ));
    }

    unsafe extern "system" fn said(over: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        // SAFETY: as in `place`; the pointer is null until it is set and after it is freed
        unsafe {
            let data = GetWindowLongPtrW(over, GWLP_USERDATA) as *mut WebviewWindow;
            let page = data.as_ref();
            match message {
                WM_NCHITTEST => return HTMAXBUTTON as LRESULT,
                WM_NCMOUSEMOVE => {
                    let mut leave: TRACKMOUSEEVENT = std::mem::zeroed();
                    leave.cbSize = size_of::<TRACKMOUSEEVENT>() as u32;
                    leave.dwFlags = TME_LEAVE | TME_NONCLIENT;
                    leave.hwndTrack = over;
                    TrackMouseEvent(&mut leave);
                    if let Some(page) = page {
                        hover(page, true);
                    }
                }
                WM_NCMOUSELEAVE => {
                    if let Some(page) = page {
                        hover(page, false);
                    }
                }
                // the system would draw its old button while it is pressed
                WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => return 0,
                WM_NCLBUTTONUP => {
                    let parent = GetParent(over);
                    let to = if IsZoomed(parent) == 0 { SW_MAXIMIZE } else { SW_RESTORE };
                    ShowWindow(parent, to);
                    return 0;
                }
                WM_NCDESTROY if !data.is_null() => {
                    SetWindowLongPtrW(over, GWLP_USERDATA, 0);
                    drop(Box::from_raw(data));
                }
                _ => {}
            }
            DefWindowProcW(over, message, w, l)
        }
    }
}
