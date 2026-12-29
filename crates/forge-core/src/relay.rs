//! `forge-core relay`: passes the channel on over stdin and stdout, for an app that runs on another system than the
//! engine. Only Forge Dev uses it, from Windows to WSL.

use forge_protocol::{
    client::{Client, failure},
    home, place,
    wire::{self, Frame, Message},
};

pub fn run() -> Result<(), String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    let done = runtime.block_on(async {
        let (mut from, mut to) = (tokio::io::stdin(), tokio::io::stdout());
        // the environment that matters is the one of the system where the engine and the agents are
        let mut hello = wire::read(&mut from).await.map_err(|e| e.to_string())?;
        if let Frame::Message(Message::Hello { env, .. }) = &mut hello {
            *env = std::env::vars().collect();
        }
        let home = match home::home() {
            Ok(home) => home,
            Err(why) => {
                let refused = Frame::Message(Message::Failed {
                    id: 0,
                    error: failure("home", why),
                });
                return wire::write(&mut to, &refused).await.map_err(|e| e.to_string());
            }
        };
        if let Err(error) = Client::connect(&home, "relay").await {
            let refused = Frame::Message(Message::Failed { id: 0, error });
            return wire::write(&mut to, &refused).await.map_err(|e| e.to_string());
        }
        let address = place::read(&home).ok_or("the engine left")?.address;
        let mut engine = place::connect(&address).await.map_err(|e| e.to_string())?;
        wire::write(&mut engine, &hello).await.map_err(|e| e.to_string())?;
        let (mut answers, mut asks) = tokio::io::split(engine);
        tokio::select! {
            r = tokio::io::copy(&mut from, &mut asks) => r,
            r = async {
                // each piece goes out as it comes
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut piece = vec![0; 64 * 1024];
                loop {
                    let n = answers.read(&mut piece).await?;
                    if n == 0 { return Ok(0) }
                    to.write_all(&piece[..n]).await?;
                    to.flush().await?;
                }
            } => r,
        }
        .map(drop)
        .map_err(|e| e.to_string())
    });
    runtime.shutdown_background(); // a read of stdin that never ends does not hold it
    done
}
