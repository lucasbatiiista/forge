//! `forge-core relay`: passes the channel on over stdin and stdout, for an entry on another system than the engine: the app
//! of Windows with Forge in WSL, another computer over ssh, and Forge Dev's window.
//!     --afar   the other side waits for the mark, and says something now and then: when it stops, this ends
//!     --dev    the data of Forge Dev, for an entry that is a build made for development

use std::{collections::BTreeMap, time::Duration};

use forge_protocol::{
    client::{BEAT, Client, failure},
    home,
    keeper::shell_environment,
    machines::{self, Route},
    place,
    program::MARK,
    wire::{self, Failure, Frame, Message},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    time::timeout,
};

/// Without a sign of life for this long, the connection was lost: a laptop that sleeps does not say goodbye.
const LOST: Duration = Duration::from_secs(BEAT.as_secs() * 4);
/// Of this connection only: a program that stays must not take it for its own.
const OF_SSH: [&str; 4] = ["SSH_CLIENT", "SSH_CONNECTION", "SSH_TTY", "SSH_ORIGINAL_COMMAND"];

pub fn run(args: &[&str]) -> Result<(), String> {
    let afar = args.contains(&"--afar");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    let done = runtime.block_on(async {
        // Windows may have its Forge in WSL: what comes in goes on to there, as it is
        match machines::usual() {
            Ok(Route::Far(program)) => program
                .pass_on(tokio::io::stdin(), tokio::io::stdout())
                .await
                .map_err(|e| e.to_string()),
            Ok(Route::Home(home)) => serve(Ok(home), afar).await,
            Err(why) => serve(Err(why), afar).await,
        }
    });
    runtime.shutdown_background(); // a read of stdin that never ends does not hold it
    done
}

async fn serve(home: Result<std::path::PathBuf, Failure>, afar: bool) -> Result<(), String> {
    let text = |e: std::io::Error| e.to_string();
    let (mut from, mut to) = (tokio::io::stdin(), tokio::io::stdout());
    if afar {
        to.write_all(MARK).await.map_err(text)?;
        to.flush().await.map_err(text)?;
    }
    let mut hello = wire::read(&mut from).await.map_err(text)?;
    let mut away = false;
    // the environment that matters is the one of the system where the engine and the agents are; over ssh or from
    // Windows this program did not get what the user's shell sets
    let env = if afar { shell_environment().await } else { None };
    let mut env: BTreeMap<String, String> = env.unwrap_or_else(|| std::env::vars().collect());
    for name in OF_SSH {
        env.remove(name);
    }
    if let Frame::Message(Message::Hello {
        env: said, away: is, ..
    }) = &mut hello
    {
        said.clone_from(&env);
        away = *is;
    }
    let opened = async {
        let home = home?;
        if away && place::read(&home).is_none() && place::is_elevated() {
            // everything it runs, for the user who later sits there too, would be an administrator's
            let why =
                "Forge is closed there, and ssh would start it as an administrator: open Forge on that computer first";
            return Err(failure("elevated", why));
        }
        Client::connect_with(&home, "relay", env).await?;
        let gone = || failure("gone", "the engine left");
        let address = place::read(&home).ok_or_else(gone)?.address;
        place::connect(&address).await.map_err(|_| gone())
    };
    let mut engine = match opened.await {
        Ok(engine) => engine,
        Err(error) => {
            let refused = Frame::Message(Message::Failed { id: 0, error });
            return wire::write(&mut to, &refused).await.map_err(text);
        }
    };
    wire::write(&mut engine, &hello).await.map_err(text)?;
    let (answers, asks) = tokio::io::split(engine);
    let done = tokio::select! {
        r = copy(from, asks, afar.then_some(LOST)) => r,
        r = copy(answers, to, None) => r,
    };
    done.map_err(text)
}

/// Each piece goes out as it comes.
async fn copy(
    mut from: impl AsyncRead + Unpin,
    mut to: impl AsyncWrite + Unpin,
    most: Option<Duration>,
) -> std::io::Result<()> {
    let mut piece = vec![0; 64 * 1024];
    loop {
        let read = from.read(&mut piece);
        let n = match most {
            None => read.await?,
            Some(most) => match timeout(most, read).await {
                Ok(n) => n?,
                Err(_) => return Ok(()),
            },
        };
        if n == 0 {
            return Ok(());
        }
        to.write_all(&piece[..n]).await?;
        to.flush().await?;
    }
}

/// `forge-core hold`: stays while the engine of this side does. WSL ends a distro when no program of Windows uses it, even
/// with an agent at work; this is that program, started apart from the window.
pub fn hold() -> Result<(), String> {
    let home = home::home()?;
    let file = std::fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(home.join("local").join("hold.lock"))
        .map_err(|e| e.to_string())?;
    if file.try_lock().is_err() {
        return Ok(()); // there is already one
    }
    while place::read(&home).is_some_and(|p| place::is_running(&p)) {
        std::thread::sleep(Duration::from_secs(2));
    }
    Ok(())
}
