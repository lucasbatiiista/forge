//! The keychain of the system, where an API key is kept: never in a file. The entries are the ones Bun made for the
//! versions of Forge that ran on it (service `forge`, account `llm-<provider>`), so a key saved then is still found.

use crate::system;

/// Tests and Forge Dev use another one: the user's own keys are not theirs to touch.
fn service() -> String {
    let dev = forge_protocol::home::folder_name() != ".forge";
    system::var("FORGE_KEYCHAIN_SERVICE").unwrap_or_else(|| if dev { "forge-dev" } else { "forge" }.into())
}

/// Why it cannot be used; whoever asks says it in their own words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unavailable;
type Result<T> = std::result::Result<T, Unavailable>;

pub fn available() -> bool {
    get("local").is_ok()
}
pub fn get(provider: &str) -> Result<Option<String>> {
    os::get(&service(), &account(provider)).map(|k| k.filter(|k| !k.is_empty()))
}
pub fn set(provider: &str, key: &str) -> Result<()> {
    os::set(&service(), &account(provider), key)
}
/// Also fine when there was none.
pub fn remove(provider: &str) -> Result<()> {
    os::remove(&service(), &account(provider))
}
fn account(provider: &str) -> String {
    format!("llm-{provider}")
}

/// The Secret Service, through libsecret when the machine has it: `secret-tool` comes in a package of its own, which
/// most do not have.
#[cfg(all(unix, not(target_os = "macos")))]
mod os {
    use std::{
        ffi::{CStr, CString, c_char, c_int, c_void},
        ptr::{null, null_mut},
        sync::LazyLock,
    };

    use super::{Result, Unavailable};

    #[repr(C)]
    struct Attribute {
        name: *const c_char,
        kind: c_int,
    }
    /// `SecretSchema`: its name goes with the entry, and is looked for too.
    #[repr(C)]
    struct Schema {
        name: *const c_char,
        flags: c_int,
        attributes: [Attribute; 32],
        reserved: c_int,
        reserved_more: [*mut c_void; 7],
    }
    // (schema, …, error, then the attributes as pairs, and a null)
    type Lookup = unsafe extern "C" fn(*const Schema, *mut c_void, *mut *mut c_void, ...) -> *mut c_char;
    type Clear = unsafe extern "C" fn(*const Schema, *mut c_void, *mut *mut c_void, ...) -> c_int;
    type Store = unsafe extern "C" fn(
        *const Schema,
        *const c_char,
        *const c_char,
        *const c_char,
        *mut c_void,
        *mut *mut c_void,
        ...
    ) -> c_int;
    struct Library {
        lookup: Lookup,
        clear: Clear,
        store: Store,
        free: unsafe extern "C" fn(*mut c_char),
        free_error: unsafe extern "C" fn(*mut c_void),
    }

    static LIBRARY: LazyLock<Option<Library>> = LazyLock::new(|| {
        // SAFETY: the types are those of the functions in libsecret's and GLib's headers; it is never unloaded
        unsafe {
            let lib = libc::dlopen(c"libsecret-1.so.0".as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL);
            if lib.is_null() {
                return None;
            }
            // GLib's are found through it
            let of = |name: &CStr| Some(libc::dlsym(lib, name.as_ptr())).filter(|f| !f.is_null());
            Some(Library {
                lookup: std::mem::transmute::<*mut c_void, Lookup>(of(c"secret_password_lookup_sync")?),
                clear: std::mem::transmute::<*mut c_void, Clear>(of(c"secret_password_clear_sync")?),
                store: std::mem::transmute::<*mut c_void, Store>(of(c"secret_password_store_sync")?),
                free: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut c_char)>(of(
                    c"secret_password_free",
                )?),
                free_error: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut c_void)>(of(c"g_error_free")?),
            })
        }
    });

    fn schema() -> Schema {
        let text = |name: &'static CStr| Attribute {
            name: name.as_ptr(),
            kind: 0,
        };
        let mut attributes = [const { Attribute { name: null(), kind: 0 } }; 32];
        attributes[0] = text(c"service");
        attributes[1] = text(c"account");
        Schema {
            name: c"com.oven-sh.bun.Secret".as_ptr(),
            flags: 0,
            attributes,
            reserved: 0,
            reserved_more: [null_mut(); 7],
        }
    }

    /// Runs one of them with the entry's names, and turns its error into ours.
    fn with<T>(
        service: &str,
        account: &str,
        run: impl FnOnce(&Library, &Schema, *mut *mut c_void, &CStr, &CStr) -> T,
    ) -> Result<T> {
        let lib = LIBRARY.as_ref().ok_or(Unavailable)?;
        let (service, account) = (text(service)?, text(account)?);
        let mut error = null_mut();
        let out = run(lib, &schema(), &mut error, &service, &account);
        if error.is_null() {
            return Ok(out);
        }
        // SAFETY: an error that the library made, and nobody has any more
        unsafe { (lib.free_error)(error) };
        Err(Unavailable)
    }
    fn text(s: &str) -> Result<CString> {
        CString::new(s).map_err(|_| Unavailable)
    }
    const END: *const c_char = null();

    pub fn get(service: &str, account: &str) -> Result<Option<String>> {
        with(service, account, |lib, schema, error, service, account| {
            // SAFETY: texts that outlive the call, ended by a null; what it returns is copied and given back
            unsafe {
                let found = (lib.lookup)(
                    schema,
                    null_mut(),
                    error,
                    c"service".as_ptr(),
                    service.as_ptr(),
                    c"account".as_ptr(),
                    account.as_ptr(),
                    END,
                );
                (!found.is_null()).then(|| {
                    let key = CStr::from_ptr(found).to_string_lossy().into_owned();
                    (lib.free)(found);
                    key
                })
            }
        })
    }
    pub fn set(service: &str, account: &str, key: &str) -> Result<()> {
        let (label, key) = (text(&format!("{service}/{account}"))?, text(key)?);
        let done = with(service, account, |lib, schema, error, service, account| {
            // SAFETY: as above; no collection is the default one
            unsafe {
                (lib.store)(
                    schema,
                    null(),
                    label.as_ptr(),
                    key.as_ptr(),
                    null_mut(),
                    error,
                    c"service".as_ptr(),
                    service.as_ptr(),
                    c"account".as_ptr(),
                    account.as_ptr(),
                    END,
                )
            }
        })?;
        if done == 0 { Err(Unavailable) } else { Ok(()) }
    }
    pub fn remove(service: &str, account: &str) -> Result<()> {
        with(service, account, |lib, schema, error, service, account| {
            // SAFETY: as above
            unsafe {
                (lib.clear)(
                    schema,
                    null_mut(),
                    error,
                    c"service".as_ptr(),
                    service.as_ptr(),
                    c"account".as_ptr(),
                    account.as_ptr(),
                    END,
                );
            }
        })
    }
}

/// The login keychain, a generic password. The key goes through the program's input: its arguments are seen by everyone.
#[cfg(target_os = "macos")]
mod os {
    use super::{Result, Unavailable};
    use crate::{
        system::{Options, run},
        text::quoted,
    };

    const NOT_FOUND: i32 = 44;

    pub fn get(service: &str, account: &str) -> Result<Option<String>> {
        let args = ["find-generic-password", "-s", service, "-a", account, "-w"];
        let r = run("/usr/bin/security", &args, &Options::default());
        match r.code {
            Some(0) => Ok(Some(r.out.trim_end_matches('\n').into())),
            Some(NOT_FOUND) => Ok(None),
            _ => Err(Unavailable),
        }
    }
    pub fn set(service: &str, account: &str, key: &str) -> Result<()> {
        let hex: String = key.bytes().map(|b| format!("{b:02x}")).collect();
        let (s, a) = (quoted(service), quoted(account));
        let line = format!("add-generic-password -U -s {s} -a {a} -X {hex}\n");
        let options = Options {
            input: Some(line.as_bytes()),
            ..Options::default()
        };
        // it says nothing of a line that failed: what is there after it does
        run("/usr/bin/security", &["-i"], &options);
        match get(service, account)? {
            Some(now) if now == key => Ok(()),
            _ => Err(Unavailable),
        }
    }
    pub fn remove(service: &str, account: &str) -> Result<()> {
        let args = ["delete-generic-password", "-s", service, "-a", account];
        match run("/usr/bin/security", &args, &Options::default()).code {
            Some(0 | NOT_FOUND) => Ok(()),
            _ => Err(Unavailable),
        }
    }
}

/// The Credential Manager: a generic credential called `<service>/<account>`, its key in UTF-8.
#[cfg(windows)]
mod os {
    use std::ptr::null_mut;

    use windows_sys::Win32::{
        Foundation::{ERROR_NOT_FOUND, GetLastError},
        Security::Credentials::{
            CRED_PERSIST_ENTERPRISE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree, CredReadW, CredWriteW,
        },
    };

    use super::{Result, Unavailable};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }
    fn target(service: &str, account: &str) -> Vec<u16> {
        wide(&format!("{service}/{account}"))
    }
    /// Right after a call that failed.
    fn missing() -> Result<()> {
        // SAFETY: only reads this thread's last error
        if unsafe { GetLastError() } == ERROR_NOT_FOUND {
            Ok(())
        } else {
            Err(Unavailable)
        }
    }

    pub fn get(service: &str, account: &str) -> Result<Option<String>> {
        let (name, mut found) = (target(service, account), null_mut::<CREDENTIALW>());
        // SAFETY: the name ends in a zero; what is found is copied and given back
        unsafe {
            if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut found) == 0 {
                return missing().map(|()| None);
            }
            let c = &*found;
            let key = if c.CredentialBlob.is_null() {
                &[][..]
            } else {
                std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize)
            };
            let key = String::from_utf8_lossy(key).into_owned();
            CredFree(found as *const _);
            Ok(Some(key))
        }
    }
    pub fn set(service: &str, account: &str, key: &str) -> Result<()> {
        let (mut target, mut user) = (target(service, account), wide(account));
        let mut blob = key.as_bytes().to_vec();
        // SAFETY: a struct of numbers and pointers, all to what lives until the call returns
        let done = unsafe {
            let mut c: CREDENTIALW = std::mem::zeroed();
            c.Type = CRED_TYPE_GENERIC;
            c.TargetName = target.as_mut_ptr();
            c.UserName = user.as_mut_ptr();
            c.CredentialBlobSize = blob.len() as u32;
            c.CredentialBlob = blob.as_mut_ptr();
            c.Persist = CRED_PERSIST_ENTERPRISE;
            CredWriteW(&c, 0)
        };
        if done == 0 { Err(Unavailable) } else { Ok(()) }
    }
    pub fn remove(service: &str, account: &str) -> Result<()> {
        let name = target(service, account);
        // SAFETY: the name ends in a zero
        if unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
            return missing();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Where there is one; under a name of its own, and nothing stays.
    #[test]
    fn a_key_comes_back() {
        let mut env = (*system::env()).clone();
        let name = format!("forge-test-{}", std::process::id());
        env.insert("FORGE_KEYCHAIN_SERVICE".into(), name);
        system::with_env(std::sync::Arc::new(env), || {
            if !available() {
                assert_eq!(get("openai"), Err(Unavailable));
                return;
            }
            assert_eq!(get("openai"), Ok(None));
            for key in ["sk-one", "sk \"two\" ' $x"] {
                assert_eq!(set("openai", key), Ok(()));
                assert_eq!(get("openai"), Ok(Some(key.into())));
            }
            assert_eq!(remove("openai"), Ok(()));
            assert_eq!(remove("openai"), Ok(()));
            assert_eq!(get("openai"), Ok(None));
        });
    }
}
