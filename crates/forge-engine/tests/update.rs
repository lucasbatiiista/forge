//! Releases, their check and the change of the programs, against a server of the test in place of GitHub.
#![cfg(unix)]

use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
};

use forge_engine::{
    error::Code,
    system::with_env,
    update::{self, Release, asset_name},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

type Answer = (u16, Vec<(&'static str, String)>, Vec<u8>);
type Asked = Arc<Mutex<Vec<(String, Option<String>)>>>;
type Answers = Arc<Mutex<BTreeMap<String, Answer>>>;

struct Server {
    url: String,
    answers: Answers,
    /// Each request: its path, and the sign-in it had.
    asked: Asked,
    dir: PathBuf,
}
impl Drop for Server {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

/// A path that starts with "token:" answers only who signs in.
fn server(name: &str) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let dir = std::env::temp_dir().join(format!("forge-update-{name}-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let out = Server {
        url: format!("http://{}", listener.local_addr().unwrap()),
        answers: Arc::default(),
        asked: Arc::default(),
        dir,
    };
    let (answers, asked) = (out.answers.clone(), out.asked.clone());
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut lines = BufReader::new(stream.try_clone().unwrap())
                .lines()
                .map_while(Result::ok);
            let Some(first) = lines.next() else { continue };
            let path = first.split(' ').nth(1).unwrap().split('?').next().unwrap().to_string();
            let mut token = None;
            for line in lines.take_while(|l| !l.is_empty()) {
                let (key, value) = line.split_once(": ").unwrap();
                if key.eq_ignore_ascii_case("authorization") {
                    token = Some(value.to_string());
                }
            }
            let answers = answers.lock().unwrap();
            let signed = token.as_ref().and_then(|_| answers.get(&format!("token:{path}")));
            let missing = (404, Vec::new(), Vec::new());
            let (status, headers, body) = signed.or(answers.get(&path)).unwrap_or(&missing);
            asked.lock().unwrap().push((path, token));
            let mut head = format!(
                "HTTP/1.1 {status} X\r\nConnection: close\r\nContent-Length: {}\r\n",
                body.len()
            );
            for (k, v) in headers {
                head += &format!("{k}: {v}\r\n");
            }
            let _ = stream.write_all(format!("{head}\r\n").as_bytes());
            let _ = stream.write_all(body);
        }
    });
    out
}

impl Server {
    fn answer(&self, path: &str, status: u16, body: impl Into<Vec<u8>>) {
        self.answers
            .lock()
            .unwrap()
            .insert(path.into(), (status, Vec::new(), body.into()));
    }
    fn asks<T>(&self, env: &[(&str, &str)], run: impl FnOnce() -> T) -> T {
        let own = [
            ("FORGE_RELEASE_API", self.url.as_str()),
            ("FORGE_RELEASE_REPO", "a/b"),
            ("PATH", "/nowhere"),
        ];
        let env = own.iter().chain(env).map(|(k, v)| (k.to_string(), v.to_string()));
        with_env(Arc::new(env.collect()), run)
    }
    fn release(&self, tag: &str, programs: &[&str]) -> Value {
        let names = programs
            .iter()
            .map(|p| asset_name(p).unwrap())
            .chain(["SHA256SUMS".into()]);
        let asset = |n: String| json!({ "name": n, "url": format!("{}/api/{n}", self.url), "browser_download_url": format!("{}/{n}", self.url) });
        json!({
            "tag_name": tag, "draft": false, "prerelease": false, "html_url": format!("https://x/tag/{tag}"),
            "assets": names.map(asset).collect::<Vec<_>>(),
        })
    }
    /// The programs of the release, with what each will be, and a folder that has the versions before.
    fn programs(&self, new: &[(&str, &[u8])], installed: &[&str]) -> (Release, PathBuf) {
        let mut sums = String::new();
        for (name, bytes) in new {
            let asset = asset_name(name).unwrap();
            let sum: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
            sums += &format!("{sum}  {asset}\n");
            self.answer(&format!("/{asset}"), 200, *bytes);
        }
        self.answer("/SHA256SUMS", 200, sums);
        let folder = self.dir.join("bin");
        fs::create_dir_all(&folder).unwrap();
        for name in installed {
            fs::write(folder.join(name), format!("old {name}")).unwrap();
        }
        let names: Vec<&str> = new.iter().map(|(n, _)| *n).collect();
        let release = serde_json::from_value(self.release("v9.0.0", &names)).unwrap();
        (release, folder)
    }
}

fn is_old(folder: &Path, programs: &[&str]) {
    for name in programs {
        assert_eq!(fs::read_to_string(folder.join(name)).unwrap(), format!("old {name}"));
    }
    assert_eq!(
        fs::read_dir(folder).unwrap().count(),
        programs.len(),
        "something was left behind"
    );
}

#[test]
fn the_newest_release_of_this_forge() {
    let s = server("latest");
    let path = "/repos/a/b/releases";
    let mut early = s.release("v9.9.9", &[]);
    early["prerelease"] = json!(true);
    let mut draft = s.release("v9.9.8", &[]);
    draft["draft"] = json!(true);
    let list = [
        early,
        draft,
        s.release("core-v8.0.0", &[]),
        s.release("vnext", &[]),
        s.release("v0.3.0", &[]),
        s.release("v0.2.0", &[]),
    ];
    s.answer(path, 200, json!(list).to_string());
    assert_eq!(s.asks(&[], update::latest_release).unwrap().version(), Some("0.3.0"));

    s.answer(path, 200, json!([s.release("core-v8.0.0", &[])]).to_string());
    let e = s.asks(&[], update::latest_release).unwrap_err();
    assert_eq!((e.code, e.message.as_str()), (Code::NotFound, "no v* release at a/b"));

    s.answer(path, 500, "");
    let e = s.asks(&[], update::latest_release).unwrap_err();
    assert_eq!((e.code, e.message.as_str()), (Code::Unreachable, "GitHub answered 500"));
}

#[test]
fn a_private_repository_needs_the_sign_in_and_its_storage_never_sees_it() {
    let s = server("private");
    let path = "/repos/a/b/releases";
    let e = s.asks(&[], update::latest_release).unwrap_err();
    assert!(e.message.starts_with("no releases reachable at a/b"), "{e}");
    s.answer(
        &format!("token:{path}"),
        200,
        json!([s.release("v0.3.0", &[])]).to_string(),
    );
    assert!(s.asks(&[], update::latest_release).is_err());
    let token = [("GITHUB_TOKEN", ""), ("GH_TOKEN", "t0k")];
    assert_eq!(s.asks(&token, update::latest_release).unwrap().tag, "v0.3.0");

    let (release, folder) = s.programs(&[("forge-core", b"new")], &["forge-core"]);
    for asset in [asset_name("forge-core").unwrap(), "SHA256SUMS".into()] {
        let mut answers = s.answers.lock().unwrap();
        let file = answers.remove(&format!("/{asset}")).unwrap();
        answers.insert(format!("/storage/{asset}"), file);
        let to = vec![("Location", format!("{}/storage/{asset}", s.url))];
        answers.insert(format!("token:/api/{asset}"), (302, to, Vec::new()));
    }
    s.asked.lock().unwrap().clear();
    s.asks(&token, || update::install(&release, &folder)).unwrap();
    assert_eq!(fs::read(folder.join("forge-core")).unwrap(), b"new");
    for (path, token) in s.asked.lock().unwrap().iter() {
        assert_eq!(token.is_some(), path.starts_with("/api/"), "{path}");
    }
}

#[test]
fn every_program_of_the_folder_is_replaced_and_no_other() {
    let s = server("good");
    let large = vec![7u8; 12 * 1024 * 1024]; // more than ureq reads at once by itself
    let new: [(&str, &[u8]); 3] = [
        ("forge-core", &large),
        ("forge", b"new forge"),
        ("forge-app", b"new app"),
    ];
    let (release, folder) = s.programs(&new, &["forge-core", "forge"]);
    let replaced = s.asks(&[], || update::install(&release, &folder)).unwrap();
    assert_eq!(replaced, [folder.join("forge-core"), folder.join("forge")]);
    assert_eq!(fs::read(folder.join("forge-core")).unwrap(), large);
    assert_eq!(fs::read(folder.join("forge")).unwrap(), b"new forge");
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(
        fs::metadata(folder.join("forge")).unwrap().permissions().mode() & 0o777,
        0o755
    );
}

#[test]
fn when_one_cannot_be_replaced_none_is() {
    let all = ["forge-core", "forge"];
    let s = server("bad");
    let (release, folder) = s.programs(&[("forge-core", b"new"), ("forge", b"new")], &all);
    let install = |release: &Release| s.asks(&[], || update::install(release, &folder)).unwrap_err();

    let forge = asset_name("forge").unwrap();
    s.answer(&format!("/{forge}"), 200, "changed on the way");
    let e = install(&release);
    assert_eq!(
        (e.code, e.message),
        (Code::BadAnswer, format!("{forge} does not match SHA256SUMS"))
    );
    is_old(&folder, &all);

    s.answer(&format!("/{forge}"), 500, "");
    assert_eq!(install(&release).message, format!("{forge}: download answered 500"));
    is_old(&folder, &all);

    let part: Release = serde_json::from_value(s.release("v9.0.0", &["forge-core"])).unwrap();
    assert!(install(&part).message.starts_with("no forge for "));
    is_old(&folder, &all);

    // the first is already in place when the second fails: it goes back
    s.answer(&format!("/{forge}"), 200, "new");
    let taken = |n| folder.join(format!(".forge.old{n}"));
    (1..100).for_each(|n| fs::create_dir(taken(n)).unwrap());
    install(&release);
    (1..100).for_each(|n| fs::remove_dir(taken(n)).unwrap());
    is_old(&folder, &all);

    let empty = s.dir.join("empty");
    fs::create_dir(&empty).unwrap();
    let e = s.asks(&[], || update::install(&release, &empty)).unwrap_err();
    assert!(e.message.starts_with("no program of Forge in "));
}

#[test]
fn from_source_nothing_is_installed() {
    let e = update::apply(|_| panic!("it started")).unwrap_err();
    assert_eq!(e.code, Code::Unsupported);
}

#[test]
fn the_last_check_is_remembered_failures_too() {
    let s = server("status");
    let home = &s.dir;
    let status = |force| s.asks(&[], || update::status(home, force));
    let file = home.join("local/update.json");
    fs::create_dir(home.join("local")).unwrap();
    // found before Forge was three programs
    let old = json!({ "checkedAt": 1, "latest": "8.0.0", "page": "https://x/tag/core-v8.0.0" });
    fs::write(&file, old.to_string()).unwrap();
    let before = status(false);
    assert!(before.latest.is_none() && !before.newer && before.checked_at.is_none());
    assert!(
        s.asked.lock().unwrap().is_empty(),
        "from source it does not look by itself"
    );

    s.answer(
        "/repos/a/b/releases",
        200,
        json!([s.release("v9.0.0", &[])]).to_string(),
    );
    let found = status(true);
    assert!(found.newer && found.error.is_none() && found.checked_at.is_some());
    assert_eq!(
        (found.latest.as_deref(), found.page.as_deref()),
        (Some("9.0.0"), Some("https://x/tag/v9.0.0"))
    );
    s.answer("/repos/a/b/releases", 500, "");
    let failed = status(true);
    assert_eq!(
        (failed.latest.as_deref(), failed.error.as_deref()),
        (Some("9.0.0"), Some("GitHub answered 500"))
    );
    assert_eq!(status(false).error, failed.error);
}
