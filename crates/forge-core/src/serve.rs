//! The engine's side of the channel.

use std::{
    collections::{BTreeMap, HashMap},
    env, io,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc as std_mpsc,
    },
    time::Duration,
};

use forge_engine::{
    actions::{self, Context, Link, Out},
    clear, clock, data, places,
    sync::{self, Auto},
    system, work,
};
use forge_protocol::{
    PROTOCOL, VERSION,
    place::{self, Listener, Place, Stream},
    wire::{self, Failure, Frame, Message},
};
use serde_json::Value;
use tokio::{
    sync::{Notify, mpsc},
    time::{Instant, sleep},
};

/// How long it stays after the last one leaves: the next command finds it ready.
const IDLE: Duration = Duration::from_secs(120);

struct Engine {
    home: PathBuf,
    build: String,
    entries: AtomicUsize,
    /// Calls that run now, also those whose entry has left: a change is never cut in half.
    calls: AtomicUsize,
    changed: Notify,
    leave: Notify,
    /// Where the last entry came from: what Forge runs by itself finds git and its keys there.
    env: Mutex<Arc<BTreeMap<String, String>>>,
}

pub fn run(home: PathBuf) -> Result<(), String> {
    let why = |e: io::Error| format!("{}: {e}", home.display());
    let Some(_lock) = place::lock(&home).map_err(why)? else {
        return Ok(());
    }; // another entry started it first
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_keep_alive(Duration::from_secs(5))
        .enable_all()
        .build()
        .map_err(why)?;
    let done = runtime.block_on(serve(home.clone())).map_err(why);
    // an entry that watches a conversation or a terminal waits for what comes next: nothing comes any more, and who waits
    // for that would keep the lock from the next engine
    runtime.shutdown_timeout(Duration::from_millis(500));
    place::clear(&home);
    done // the lock goes last: from there on another engine may start
}

async fn serve(home: PathBuf) -> io::Result<()> {
    for left in clear::finish(&home) {
        say(&format!("clearing the data left {left}"));
    }
    let auto = Auto::new(&home); // before anyone writes
    // agents that an engine that is gone left running, which nobody follows
    forge_engine::flow::live::end_leftovers(&home);
    let mut listener = Listener::open(&home)?;
    let build = place::build();
    let engine = Arc::new(Engine {
        home: home.clone(),
        build: build.clone(),
        entries: AtomicUsize::new(0),
        calls: AtomicUsize::new(0),
        changed: Notify::new(),
        leave: Notify::new(),
        env: Mutex::new(Arc::new(env::vars().collect())),
    });
    let address = listener.address.clone();
    place::write(
        &home,
        &Place {
            pid: std::process::id(),
            address,
            version: VERSION.into(),
            build,
        },
    )?;
    sync_by_itself(engine.clone(), auto);
    let here = home.clone();
    std::thread::spawn(move || {
        if !data::finish(&here, Duration::from_secs(60)) {
            say("the folder the data came from is still in use: it goes the next time");
        }
    });
    say(&format!("version {VERSION}, process {}", std::process::id()));
    let idle = env::var("FORGE_IDLE_MS")
        .ok()
        .and_then(|n| n.parse().ok())
        .map_or(IDLE, Duration::from_millis);
    let mut quiet_since = Instant::now();
    loop {
        tokio::select! {
            stream = listener.accept() => match stream {
                Ok(stream) => {
                    engine.entries.fetch_add(1, Ordering::SeqCst);
                    let engine = engine.clone();
                    tokio::spawn(async move {
                        if let Err(e) = entry(&engine, stream).await
                            && e.kind() != io::ErrorKind::UnexpectedEof
                            && e.kind() != io::ErrorKind::BrokenPipe
                        {
                            say(&format!("an entry: {e}"));
                        }
                        engine.entries.fetch_sub(1, Ordering::SeqCst);
                        engine.changed.notify_one();
                    });
                }
                Err(e) => {
                    say(&format!("an entry could not come in: {e}"));
                    sleep(Duration::from_millis(100)).await;
                }
            },
            () = engine.changed.notified() => quiet_since = Instant::now(),
            () = sleep(idle.saturating_sub(quiet_since.elapsed()).max(Duration::from_millis(20))) => {}
            () = engine.leave.notified() => break,
            () = asked_to_end() => break,
        }
        if !engine.is_quiet() {
            quiet_since = Instant::now();
        } else if quiet_since.elapsed() >= idle {
            break;
        }
    }
    let home = home.clone();
    let _ = tokio::task::spawn_blocking(move || {
        work::end_all(Duration::from_secs(5));
        sync::wait_idle(&home, Duration::from_secs(15))
    })
    .await;
    say("left");
    Ok(())
}

/// After a change here, and now and then for what other machines sent. It also sees when the engine lost its place.
fn sync_by_itself(engine: Arc<Engine>, mut auto: Auto) {
    std::thread::spawn(move || {
        let mut lost = 0;
        loop {
            std::thread::sleep(Duration::from_secs(2));
            // someone deleted `local/`: nobody finds this engine any more, and the next entry starts another
            lost = if place::is_mine(&engine.home) { 0 } else { lost + 1 };
            if lost > 1 {
                say("its place is gone");
                engine.leave.notify_one();
                return;
            }
            let env = engine.env.lock().expect("environment").clone();
            system::with_env(env, || {
                if data::is_moving(&engine.home) || !auto.is_due() {
                    return;
                }
                engine.calls.fetch_add(1, Ordering::SeqCst); // it does not leave in the middle
                if let Err(e) = sync::run(&engine.home, None) {
                    say(&format!("sync: {}", e.message)); // the app shows the last one's failure
                }
                engine.calls.fetch_sub(1, Ordering::SeqCst);
                engine.changed.notify_one();
            });
        }
    });
}

impl Engine {
    fn is_quiet(&self) -> bool {
        self.entries.load(Ordering::SeqCst) == 0 && !self.is_working()
    }
    fn is_working(&self) -> bool {
        self.calls.load(Ordering::SeqCst) > 0 || work::is_going()
    }
}

fn say(what: &str) {
    eprintln!("{} {what}", clock::iso_local(&clock::now()));
}

#[cfg(unix)]
async fn asked_to_end() {
    use tokio::signal::unix::{SignalKind, signal};
    match (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) {
        (Ok(mut term), Ok(mut int)) => {
            tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
        }
        _ => std::future::pending().await,
    }
}
#[cfg(windows)]
async fn asked_to_end() {
    if tokio::signal::ctrl_c().await.is_err() {
        std::future::pending::<()>().await;
    }
}

struct Running {
    bytes: std_mpsc::Sender<Vec<u8>>,
    canceled: Arc<AtomicBool>,
}

/// One entry, from its first message until it leaves.
async fn entry(engine: &Arc<Engine>, stream: Stream) -> io::Result<()> {
    let (mut from, mut to) = tokio::io::split(stream);
    let (env, name) = match wire::read(&mut from).await? {
        Frame::Message(Message::Hello {
            protocol,
            mut env,
            entry,
            away,
            ..
        }) if protocol == PROTOCOL => {
            if away {
                env.insert(places::AWAY.into(), "1".into());
            }
            (Arc::new(env), entry)
        }
        Frame::Message(Message::Hello { version, .. }) => {
            let message =
                format!("this entry is Forge {version} and the engine is {VERSION}: install the same version of both");
            let error = Failure {
                code: "outdated".into(),
                message,
                hint: None,
            };
            return wire::write(&mut to, &Frame::Message(Message::Failed { id: 0, error })).await;
        }
        Frame::Message(Message::Leave) => {
            let left = !engine.is_working();
            wire::write(&mut to, &Frame::Message(Message::Leaving { left })).await?;
            if left {
                engine.leave.notify_one();
            }
            return Ok(());
        }
        _ => return Err(io::Error::new(io::ErrorKind::InvalidData, "did not say who it is")),
    };
    // what runs by itself uses what the last one brought, but not what ends with an ssh connection
    {
        let mut own = engine.env.lock().expect("environment");
        if own.is_empty() || !env.contains_key(places::AWAY) {
            *own = env.clone();
        }
    }
    let welcome = Message::Welcome {
        protocol: PROTOCOL,
        version: VERSION.into(),
        build: engine.build.clone(),
        pid: std::process::id(),
        home: engine.home.to_string_lossy().into_owned(),
        catalogue: actions::fingerprint(),
    };
    wire::write(&mut to, &Frame::Message(welcome)).await?;

    // few at a time: an action that gives more than the entry takes waits for it
    let (out, mut waiting) = mpsc::channel::<Frame>(32);
    let writing = tokio::spawn(async move {
        while let Some(frame) = waiting.recv().await {
            if let Err(e) = wire::write(&mut to, &frame).await {
                if let (io::ErrorKind::InvalidData, Frame::Message(Message::Done { id, .. })) = (e.kind(), &frame) {
                    let error = Failure {
                        code: "too-big".into(),
                        message: e.to_string(),
                        hint: None,
                    };
                    let _ = wire::write(&mut to, &Frame::Message(Message::Failed { id: *id, error })).await;
                    continue;
                }
                break;
            }
        }
    });
    let running: Arc<Mutex<HashMap<u32, Running>>> = Arc::default();
    let ended = loop {
        match wire::read(&mut from).await {
            Ok(Frame::Message(Message::Call {
                id,
                action,
                input,
                cwd,
                agent,
            })) => {
                let call = Call {
                    id,
                    action,
                    input,
                    cwd,
                    agent,
                    entry: name.clone(),
                };
                start(engine, call, env.clone(), out.clone(), running.clone());
            }
            Ok(Frame::Message(Message::Cancel { id })) => {
                if let Some(r) = running.lock().expect("running").remove(&id) {
                    r.canceled.store(true, Ordering::Relaxed);
                }
            }
            Ok(Frame::Bytes { id, data }) => {
                if let Some(r) = running.lock().expect("running").get(&id) {
                    let _ = r.bytes.send(data);
                }
            }
            Ok(Frame::Message(_)) => {}
            Err(e) => break e,
        }
    };
    for (_, r) in running.lock().expect("running").drain() {
        r.canceled.store(true, Ordering::Relaxed); // and it receives no more bytes
    }
    writing.abort();
    Err(ended)
}

struct Call {
    id: u32,
    action: String,
    input: Value,
    cwd: Option<String>,
    agent: Option<String>,
    entry: String,
}

fn start(
    engine: &Arc<Engine>,
    call: Call,
    env: Arc<BTreeMap<String, String>>,
    out: mpsc::Sender<Frame>,
    running: Arc<Mutex<HashMap<u32, Running>>>,
) {
    let id = call.id;
    let (bytes, incoming) = std_mpsc::channel();
    let canceled = Arc::new(AtomicBool::new(false));
    running.lock().expect("running").insert(
        id,
        Running {
            bytes,
            canceled: canceled.clone(),
        },
    );
    let works = !actions::only_watches(&call.action);
    if works {
        engine.calls.fetch_add(1, Ordering::SeqCst);
    }
    let engine = engine.clone();
    tokio::task::spawn_blocking(move || {
        let parts = out.clone();
        let link = Link::new(
            move |part| {
                let frame = match part {
                    Out::Event(value) => Frame::Message(Message::Event { id, value }),
                    Out::Bytes(data) => Frame::Bytes { id, data },
                };
                let _ = parts.blocking_send(frame); // the entry has left
            },
            incoming,
            canceled,
        );
        let context = Context {
            home: engine.home.clone(),
            input: call.input,
            cwd: call.cwd.map(Into::into),
            env,
            agent: call.agent,
            entry: call.entry,
            link,
        };
        let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            actions::call(&call.action, context).map_err(|e| Failure {
                code: e.code.as_str().into(),
                message: e.message,
                hint: e.hint,
            })
        }))
        .unwrap_or_else(|_| {
            // the rest of the engine goes on; what happened is in local/core.log
            let message = format!(
                "Forge had a problem in \"{}\"; local/core.log has the details",
                call.action
            );
            Err(Failure {
                code: "internal".into(),
                message,
                hint: None,
            })
        });
        running.lock().expect("running").remove(&id);
        let end = match done {
            Ok(value) => Message::Done { id, value },
            Err(error) => Message::Failed { id, error },
        };
        let _ = out.blocking_send(Frame::Message(end));
        if works {
            engine.calls.fetch_sub(1, Ordering::SeqCst);
        }
        if data::has_moved(&engine.home) {
            std::thread::sleep(Duration::from_millis(100)); // the answer goes out first
            engine.leave.notify_one();
        }
        engine.changed.notify_one();
    });
}
