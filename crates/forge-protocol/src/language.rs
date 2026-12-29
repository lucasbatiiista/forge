//! The language of the system, for what is said in a terminal.

use std::env;

/// `FORGE_LANG`, then what the system says: "pt_BR.UTF-8", "en-US"; empty when it says nothing.
pub fn of_system() -> String {
    let said = ["FORGE_LANG", "LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .find_map(|name| env::var(name).ok().filter(|v| !v.is_empty()));
    said.or_else(of_account).unwrap_or_default()
}

/// Windows has no variable for it.
#[cfg(windows)]
fn of_account() -> Option<String> {
    use windows_sys::Win32::Globalization::GetUserDefaultLocaleName;
    let mut name = [0u16; 85];
    // SAFETY: the buffer has the size that is told
    let n = unsafe { GetUserDefaultLocaleName(name.as_mut_ptr(), name.len() as i32) };
    (n > 1).then(|| String::from_utf16_lossy(&name[..n as usize - 1]))
}
#[cfg(not(windows))]
fn of_account() -> Option<String> {
    None
}
