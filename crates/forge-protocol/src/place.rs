//! Where the engine of a home is. It holds `local/core.lock` while it runs, so there is never a second one on the same
//! folder, and says in `local/core.json` how to reach it: an entry reads the address there and never guesses it.

use std::{
    fs::{self, File, TryLockError},
    io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Place {
    pub pid: u32,
    pub address: String,
    pub version: String,
    pub build: String,
}

pub(crate) fn local(home: &Path) -> PathBuf {
    home.join("local")
}

pub fn read(home: &Path) -> Option<Place> {
    serde_json::from_slice(&fs::read(local(home).join("core.json")).ok()?).ok()
}

/// Whole or not at all: an entry may be reading it.
pub fn write(home: &Path, place: &Place) -> io::Result<()> {
    let (part, file) = (local(home).join("core.json.part"), local(home).join("core.json"));
    fs::write(&part, serde_json::to_vec(place)?)?;
    fs::rename(part, file)
}

/// Whether the engine of this program is the one that entries find.
pub fn is_mine(home: &Path) -> bool {
    read(home).is_some_and(|p| p.pid == std::process::id())
}
/// Only its own: when the folder was deleted and made again, the place may be of another engine.
pub fn clear(home: &Path) {
    if is_mine(home) {
        let _ = fs::remove_file(local(home).join("core.json"));
    }
}

/// Held for as long as the file is open; the system lets go of it whatever way the engine ends. None: another has it.
pub fn lock(home: &Path) -> io::Result<Option<File>> {
    fs::create_dir_all(local(home))?;
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(local(home).join("core.lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(e),
    }
}

pub fn log_file(home: &Path) -> io::Result<File> {
    fs::create_dir_all(local(home))?;
    let path = local(home).join("core.log");
    let long = fs::metadata(&path).is_ok_and(|m| m.len() > 1_000_000);
    File::options()
        .create(true)
        .append(!long)
        .write(true)
        .truncate(long)
        .open(path)
}

/// What this program says goes to the log: whoever started it gave it no output of its own.
#[cfg(windows)]
pub fn log_here(home: &Path) -> io::Result<()> {
    use std::os::windows::io::IntoRawHandle;
    use windows_sys::Win32::System::Console::{STD_ERROR_HANDLE, SetStdHandle};
    let file = log_file(home)?.into_raw_handle();
    // SAFETY: the file is never closed, so its handle is good while the program runs
    match unsafe { SetStdHandle(STD_ERROR_HANDLE, file) } {
        0 => Err(io::Error::last_os_error()),
        _ => Ok(()),
    }
}

/// Whether the engine that said this is still there: one that did not end well leaves its file behind.
#[cfg(unix)]
pub fn is_running(place: &Place) -> bool {
    let Ok(pid) = i32::try_from(place.pid) else {
        return false;
    };
    // SAFETY: signal 0 only asks whether the process is there
    pid > 0 && unsafe { libc::kill(pid, 0) } == 0
}
/// Only asked inside WSL.
#[cfg(windows)]
pub fn is_running(_: &Place) -> bool {
    false
}

/// Whether this program runs as an administrator, as one that ssh starts for an account that is one.
#[cfg(windows)]
pub fn is_elevated() -> bool {
    use std::ptr::null_mut;
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };
    let (mut token, mut size) = (null_mut(), 0);
    let mut said = TOKEN_ELEVATION { TokenIsElevated: 0 };
    // SAFETY: places for the answers, of the size said, and a handle that is closed once
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) == 0 {
            return false;
        }
        let most = size_of::<TOKEN_ELEVATION>() as u32;
        let asked = GetTokenInformation(token, TokenElevation, (&raw mut said).cast(), most, &raw mut size);
        CloseHandle(token);
        asked != 0 && said.TokenIsElevated != 0
    }
}
#[cfg(not(windows))]
pub fn is_elevated() -> bool {
    false
}

/// Which build this program is: two of the same version differ while Forge is being developed.
pub fn build() -> String {
    let meta = std::env::current_exe().and_then(fs::metadata);
    let made = meta.as_ref().ok().and_then(|m| m.modified().ok()).unwrap_or(UNIX_EPOCH);
    let made = made.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    format!("{}-{:x}-{:x}", crate::VERSION, made, meta.map_or(0, |m| m.len()))
}

fn unique() -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    format!("{:x}-{:x}", std::process::id(), now)
}

#[cfg(unix)]
mod system {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};

    use tokio::net::{UnixListener, UnixStream};

    use super::*;

    pub type Stream = UnixStream;

    pub struct Listener {
        socket: UnixListener,
        pub address: String,
        file: Option<u64>,
    }
    fn number(path: &Path) -> Option<u64> {
        fs::symlink_metadata(path).ok().map(|m| m.ino())
    }

    impl Listener {
        /// In the home; elsewhere when its path is too long for a socket, or its disk cannot hold one.
        pub fn open(home: &Path) -> io::Result<Self> {
            let near = local(home).join("core.sock");
            Self::at(near).or_else(|_| Self::at(private_folder()?.join(format!("{}.sock", unique()))))
        }

        fn at(path: PathBuf) -> io::Result<Self> {
            let _ = fs::remove_file(&path); // left by one that did not end well: whoever has the lock owns the place
            let socket = UnixListener::bind(&path)?;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
            Ok(Self {
                socket,
                address: path.to_string_lossy().into_owned(),
                file: number(&path),
            })
        }

        pub async fn accept(&mut self) -> io::Result<Stream> {
            let (stream, _) = self.socket.accept().await?;
            // SAFETY: no pointers, always succeeds
            if stream.peer_cred()?.uid() != unsafe { libc::geteuid() } {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            Ok(stream)
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            // another engine's, when the folder was deleted and made again
            if number(Path::new(&self.address)) == self.file {
                let _ = fs::remove_file(&self.address);
            }
        }
    }

    fn private_folder() -> io::Result<PathBuf> {
        // SAFETY: no pointers, always succeeds
        let me = unsafe { libc::geteuid() };
        let dir = std::env::temp_dir().join(format!("forge-{me}"));
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
            _ => {}
        }
        let meta = fs::symlink_metadata(&dir)?;
        if !meta.is_dir() || meta.uid() != me || meta.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("{} is not private", dir.display()),
            ));
        }
        Ok(dir)
    }

    pub async fn connect(address: &str) -> io::Result<Stream> {
        UnixStream::connect(address).await
    }
}

#[cfg(windows)]
mod system {
    use std::{ffi::c_void, ptr::null_mut};

    use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_PIPE_BUSY, HANDLE, LocalFree},
        Security::{
            Authorization::{
                ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
        },
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };

    use super::*;

    pub type Stream = NamedPipeServer;

    pub struct Listener {
        next: NamedPipeServer,
        access: Access,
        pub address: String,
    }

    impl Listener {
        pub fn open(_home: &Path) -> io::Result<Self> {
            let address = format!(r"\\.\pipe\forge-core-{}", unique());
            let access = Access::only_me()?;
            Ok(Self {
                next: pipe(&address, &access, true)?,
                access,
                address,
            })
        }

        pub async fn accept(&mut self) -> io::Result<Stream> {
            self.next.connect().await?;
            let next = pipe(&self.address, &self.access, false)?;
            Ok(std::mem::replace(&mut self.next, next))
        }
    }

    fn pipe(address: &str, access: &Access, first: bool) -> io::Result<NamedPipeServer> {
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: access.0,
            bInheritHandle: 0,
        };
        // SAFETY: the attributes and the descriptor they point at are alive during the call
        unsafe {
            ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(address, (&raw mut attributes).cast::<c_void>())
        }
    }

    /// Full access for the user and nobody else; without it, a pipe can be read by any account of the machine.
    struct Access(PSECURITY_DESCRIPTOR);
    // SAFETY: only read after it is made
    unsafe impl Send for Access {}
    unsafe impl Sync for Access {}
    impl Drop for Access {
        fn drop(&mut self) {
            // SAFETY: given by ConvertStringSecurityDescriptorToSecurityDescriptorW, freed once
            unsafe { LocalFree(self.0) };
        }
    }

    impl Access {
        fn only_me() -> io::Result<Self> {
            let rule: Vec<u16> = format!("D:P(A;;GA;;;{})", my_sid()?)
                .encode_utf16()
                .chain([0])
                .collect();
            let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
            // SAFETY: a text that ends in zero, and a place for the answer
            let made = unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    rule.as_ptr(),
                    SDDL_REVISION_1,
                    &raw mut descriptor,
                    null_mut(),
                )
            };
            if made == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(Self(descriptor))
            }
        }
    }

    fn my_sid() -> io::Result<String> {
        let mut token: HANDLE = null_mut();
        // SAFETY: the buffer is as big as the system asked for, aligned for TOKEN_USER; what the system gives is freed
        unsafe {
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut size = 0;
            GetTokenInformation(token, TokenUser, null_mut(), 0, &raw mut size);
            let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
            let read = GetTokenInformation(token, TokenUser, buffer.as_mut_ptr().cast(), size, &raw mut size);
            let failed = io::Error::last_os_error();
            CloseHandle(token);
            if read == 0 {
                return Err(failed);
            }
            let mut text = null_mut();
            if ConvertSidToStringSidW((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid, &raw mut text) == 0 {
                return Err(io::Error::last_os_error());
            }
            let length = (0..).take_while(|i| *text.add(*i) != 0).count();
            let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
            LocalFree(text.cast());
            Ok(sid)
        }
    }

    pub async fn connect(address: &str) -> io::Result<NamedPipeClient> {
        loop {
            match ClientOptions::new().open(address) {
                // every instance has a client: the engine makes another right away
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                }
                done => return done,
            }
        }
    }
}

pub use system::{Listener, Stream, connect};
