//! The loop: keys, answers and what the engine tells go into `App`; what it wants is done here. Nothing wakes it when
//! nothing happens.

use std::{
    collections::{BTreeMap, HashMap},
    future::poll_fn,
    io,
    path::PathBuf,
    pin::{Pin, pin},
    rc::Rc,
    time::Duration,
};

use crossterm::event::{Event, EventStream, KeyEventKind};
use forge_protocol::{
    client::Part,
    keeper::{Keeper, Way},
    machines,
    wire::Failure,
};
use futures_core::Stream;
use serde_json::{Value, json};
use tokio::{
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    task::{AbortHandle, LocalSet},
    time::{sleep, sleep_until, timeout},
};

use super::{Answer, App, Then, Wish, terminal, theme};
use crate::{
    engine::{self, Bytes},
    failure::{Fail, Result},
};

const LEAVING: Duration = Duration::from_secs(3);
const SIGNAL_INT: i32 = 2;

/// What happens outside.
pub enum News {
    Answer(u64, Answer),
    /// Something an action tells before it ends.
    Told(Value),
    Watch(Value),
    /// Of the call a screen follows, by its number.
    Followed(u64, Answer),
    Lost(String),
    Found,
}

/// Does what the screen asks of the engine.
pub struct Driver {
    keeper: Rc<Keeper>,
    to: UnboundedSender<News>,
    waiting: HashMap<u64, Then<Answer>>,
    next: u64,
    following: Option<AbortHandle>,
}

impl Driver {
    /// `env`: what the programs of the engine get; none: this one's.
    pub fn new(way: Way, env: Option<BTreeMap<String, String>>) -> (Self, UnboundedReceiver<News>) {
        let (to, from) = unbounded_channel();
        let driver = Self {
            keeper: Rc::new(Keeper::new(way, "terminal", env)),
            to,
            waiting: HashMap::new(),
            next: 0,
            following: None,
        };
        (driver, from)
    }

    pub fn ask(&mut self, action: String, input: Value, out: Option<PathBuf>, then: Then<Answer>) {
        self.next += 1;
        let id = self.next;
        self.waiting.insert(id, then);
        if action.starts_with("machines.") {
            let to = self.to.clone();
            tokio::task::spawn_local(async move {
                let answer = machines::act(&action, &input).await;
                let _ = to.send(News::Answer(id, answer));
            });
            return;
        }
        let (keeper, to) = (self.keeper.clone(), self.to.clone());
        tokio::task::spawn_local(async move {
            let run = async {
                let client = keeper.client().await?;
                let heard = |v: &Value| {
                    // before a file's bytes comes what only the app needs
                    if v.get("headers").is_none() {
                        let _ = to.send(News::Told(v.clone()));
                    }
                };
                let bytes = out.map_or(Bytes::No, |o| Bytes::To(Some(o)));
                engine::run(&client, &action, input, false, bytes, heard).await
            };
            let answer = run.await.map_err(|e: Fail| Failure {
                code: e.code,
                message: e.message,
                hint: e.hint,
            });
            let _ = to.send(News::Answer(id, answer));
        });
    }

    /// One at a time: another one, or none, ends the one before.
    pub fn follow(&mut self, what: Option<(u64, String, Value)>) {
        if let Some(old) = self.following.take() {
            old.abort();
        }
        let Some((id, action, input)) = what else { return };
        let (keeper, to) = (self.keeper.clone(), self.to.clone());
        let task = tokio::task::spawn_local(async move {
            let client = match keeper.client().await {
                Ok(c) => c,
                Err(e) => return drop(to.send(News::Followed(id, Err(e)))),
            };
            let mut call = client.open(&action, input, None).await;
            loop {
                let (news, ends) = match call.next().await {
                    Part::Event(v) => (Ok(v), false),
                    Part::Bytes(_) => continue,
                    Part::Done(v) => (Ok(v), true),
                    Part::Failed(e) => (Err(e), true),
                };
                if to.send(News::Followed(id, news)).is_err() || ends {
                    return;
                }
            }
        });
        self.following = Some(task.abort_handle());
    }

    #[cfg(all(test, unix))]
    pub fn is_following(&self) -> bool {
        self.following.is_some()
    }

    pub fn tell(&mut self, app: &mut App, news: News) {
        match news {
            News::Answer(id, answer) => {
                if let Some(then) = self.waiting.remove(&id) {
                    app.answered(then, answer);
                }
            }
            News::Told(v) => app.told(&v),
            News::Watch(v) => {
                app.found();
                app.heard(&v);
            }
            News::Followed(id, v) => app.followed(id, v),
            News::Lost(why) => app.lost(why),
            News::Found => app.found(),
        }
    }

    /// What was asked for gets there before this ends.
    async fn finish(&mut self, app: &mut App, news: &mut UnboundedReceiver<News>) {
        while !self.waiting.is_empty() {
            let Some(n) = news.recv().await else { return };
            self.tell(app, n);
        }
    }

    #[cfg(test)]
    pub fn is_waiting(&self) -> bool {
        !self.waiting.is_empty()
    }

    /// Follows what changes in the home, and finds the engine again when it stops.
    pub fn watch(&self) {
        let (keeper, to) = (self.keeper.clone(), self.to.clone());
        tokio::task::spawn_local(async move {
            let mut wait = 0;
            loop {
                let why = match keeper.client().await {
                    Ok(client) => {
                        let _ = to.send(News::Found);
                        let mut call = client.open("home.watch", json!({}), None).await;
                        loop {
                            match call.next().await {
                                Part::Event(v) => {
                                    wait = 0;
                                    let _ = to.send(News::Watch(v));
                                }
                                Part::Bytes(_) => {}
                                Part::Done(_) => break None,
                                Part::Failed(e) => break Some(e),
                            }
                        }
                    }
                    Err(e) => Some(e),
                };
                let e = why.unwrap_or_else(|| forge_protocol::client::failure("gone", ""));
                let for_good = e.code == "outdated";
                let text = match e.code.as_str() {
                    "gone" => crate::lang::t("lost.gone").to_string(),
                    _ => e.message,
                };
                if to.send(News::Lost(text)).is_err() || for_good {
                    return;
                }
                sleep(Duration::from_millis([100, 1000, 3000, 10_000][wait])).await;
                wait = (wait + 1).min(3);
            }
        });
    }
}

pub async fn run() -> Result<()> {
    theme::choose(theme::of_terminal());
    // what is wrong before the screen opens is said as by any command
    let mut app = opened().await?;
    loop {
        let done = LocalSet::new().run_until(go(app)).await;
        terminal::give_back();
        match done {
            Ok(Left::Quit) => return Ok(()),
            // as a program that a signal ended
            Ok(Left::Signal(signal)) => std::process::exit(128 + signal),
            Ok(Left::For(machine)) => {
                let before = engine::machine();
                engine::use_machine(&machine);
                app = match opened().await {
                    Ok(app) => app,
                    // one that does not answer leaves the user where they were
                    Err(why) => {
                        engine::use_machine(&before);
                        let mut app = opened().await?;
                        app.cx.fail(&Failure {
                            code: why.code,
                            message: why.message,
                            hint: why.hint,
                        });
                        app
                    }
                };
            }
            Err(e) => return Err(Fail::environment("terminal", e.to_string())),
        }
    }
}

/// The screen for the computer chosen now, with what its engine has.
async fn opened() -> Result<App> {
    let client = engine::connect().await?;
    Ok(App::new(engine::catalogue(&client).await?))
}

/// Why the screen closed.
enum Left {
    Quit,
    Signal(i32),
    /// Another computer was chosen: its data, in a screen that knows nothing of the one before.
    For(String),
}

async fn next_event(keys: &mut Option<EventStream>) -> Option<io::Result<Event>> {
    match keys {
        Some(k) => poll_fn(|cx| Pin::new(&mut *k).poll_next(cx)).await,
        None => std::future::pending().await,
    }
}

async fn go(mut app: App) -> io::Result<Left> {
    let (mut driver, mut news) = Driver::new(engine::way(), None);
    let mut signals = Signals::new()?;
    let mut screen = terminal::open()?;
    let mut keys = Some(EventStream::new());
    driver.watch();
    let mut dirty = true;
    loop {
        if dirty {
            terminal::draw(&mut screen, &mut app)?;
        }
        dirty = true;
        let mut anew = false; // another program wrote over it, or the text came back
        for wish in app.wishes() {
            anew |= !matches!(wish, Wish::Ask { .. } | Wish::Follow(_));
            match wish {
                Wish::Ask {
                    action,
                    input,
                    out,
                    then,
                } => driver.ask(action, input, out, then),
                Wish::Follow(what) => driver.follow(what),
                Wish::Quit => {
                    let _ = timeout(LEAVING, driver.finish(&mut app, &mut news)).await;
                    return Ok(Left::Quit);
                }
                Wish::Machine(id) => {
                    let _ = timeout(LEAVING, driver.finish(&mut app, &mut news)).await;
                    return Ok(Left::For(id));
                }
                Wish::Redraw => terminal::redraw(&mut screen)?,
                Wish::Suspend => {
                    keys = None; // one reads the keys at a time
                    terminal::stop(&mut screen)?;
                }
                Wish::Edit { text, then } => {
                    keys = None;
                    terminal::give_back();
                    let new = {
                        let mut edit = pin!(terminal::edit(&text));
                        loop {
                            tokio::select! {
                                new = &mut edit => break new,
                                // the keys that stop a program go to the editor and to this one
                                signal = signals.next() => match signal {
                                    Signal::Stop => terminal::pause(),
                                    Signal::End(SIGNAL_INT) => {}
                                    Signal::End(n) => return Ok(Left::Signal(n)),
                                },
                            }
                        }
                    };
                    terminal::again(&mut screen)?;
                    match new {
                        Ok(new) if new != text => app.edited(then, new),
                        Ok(_) => {}
                        Err(why) => app.cx.warn(why),
                    }
                }
            }
            terminal_ready(&mut keys);
        }
        if anew {
            continue;
        }
        let look = app.next_look();
        tokio::select! {
            event = next_event(&mut keys) => match event {
                Some(Ok(event)) => dirty = take(&mut app, event),
                Some(Err(e)) => return Err(e),
                None => return Ok(Left::Quit), // the terminal is gone
            },
            Some(n) = news.recv() => {
                driver.tell(&mut app, n);
                // those that came together are drawn together
                while let Ok(n) = news.try_recv() {
                    driver.tell(&mut app, n);
                }
            }
            () = async { match look {
                Some(at) => sleep_until(at.into()).await,
                None => std::future::pending().await,
            } } => app.look(),
            signal = signals.next() => match signal {
                Signal::Stop => {
                    keys = None;
                    terminal::stop(&mut screen)?;
                    terminal_ready(&mut keys);
                }
                Signal::End(n) => return Ok(Left::Signal(n)),
            },
        }
    }
}

fn terminal_ready(keys: &mut Option<EventStream>) {
    if keys.is_none() {
        *keys = Some(EventStream::new());
    }
}

/// True when there is something new to draw.
fn take(app: &mut App, event: Event) -> bool {
    match event {
        // Windows tells when a key goes up too
        Event::Key(k) if k.kind != KeyEventKind::Release => app.key(&k),
        Event::Paste(text) => app.paste(&text),
        Event::Mouse(m) => return app.mouse(&m),
        Event::Resize(..) => {}
        _ => return false,
    }
    true
}

enum Signal {
    #[cfg_attr(windows, expect(dead_code, reason = "Windows has no Ctrl+Z"))]
    Stop,
    End(i32),
}

#[cfg(unix)]
struct Signals([tokio::signal::unix::Signal; 4]);
#[cfg(unix)]
impl Signals {
    fn new() -> io::Result<Self> {
        use tokio::signal::unix::{SignalKind, signal};
        Ok(Self([
            signal(SignalKind::terminate())?,
            signal(SignalKind::hangup())?,
            signal(SignalKind::interrupt())?,
            signal(SignalKind::from_raw(libc::SIGTSTP))?,
        ]))
    }
    async fn next(&mut self) -> Signal {
        let [term, hang, int, stop] = &mut self.0;
        tokio::select! {
            _ = term.recv() => Signal::End(libc::SIGTERM),
            _ = hang.recv() => Signal::End(libc::SIGHUP),
            _ = int.recv() => Signal::End(libc::SIGINT),
            _ = stop.recv() => Signal::Stop,
        }
    }
}

#[cfg(windows)]
struct Signals(tokio::signal::windows::CtrlClose, tokio::signal::windows::CtrlBreak);
#[cfg(windows)]
impl Signals {
    fn new() -> io::Result<Self> {
        Ok(Self(
            tokio::signal::windows::ctrl_close()?,
            tokio::signal::windows::ctrl_break()?,
        ))
    }
    async fn next(&mut self) -> Signal {
        tokio::select! {
            _ = self.0.recv() => Signal::End(1),
            _ = self.1.recv() => Signal::End(2),
        }
    }
}
