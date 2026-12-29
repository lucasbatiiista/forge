//! What goes through the channel: a length (4 bytes, little endian), a kind (1 byte) and the content. Messages are JSON;
//! bytes (the terminal, videos, uploads) go as they are, after the number of the call they belong to.

use std::{collections::BTreeMap, io};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const MAX: usize = 64 * 1024 * 1024;
const JSON: u8 = 1;
const BYTES: u8 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Failure {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Message {
    /// First, from an entry. `env`: what the programs the engine runs for it need (PATH, keys).
    Hello {
        protocol: u32,
        version: String,
        entry: String,
        env: BTreeMap<String, String>,
        /// The screen is of another computer: nothing may open on the one of the engine.
        #[serde(default)]
        away: bool,
    },
    /// First, from the engine.
    Welcome {
        protocol: u32,
        version: String,
        build: String,
        pid: u32,
        home: String,
        /// Which actions it has: two builds of one version may differ.
        #[serde(default)]
        catalogue: String,
    },
    /// `agent`: the name of the one on the other side of the MCP server.
    Call {
        id: u32,
        action: String,
        input: Value,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        agent: Option<String>,
    },
    /// The end of a call.
    Done {
        id: u32,
        value: Value,
    },
    Failed {
        id: u32,
        error: Failure,
    },
    /// Something that happened during a call that goes on.
    Event {
        id: u32,
        value: Value,
    },
    /// From an entry: it no longer wants the call. The engine still answers with its end.
    Cancel {
        id: u32,
    },
    /// From an entry of a newer version: leave when nothing runs. `left`: it is going now.
    Leave,
    Leaving {
        left: bool,
    },
}

#[derive(Debug, Clone)]
pub enum Frame {
    Message(Message),
    Bytes { id: u32, data: Vec<u8> },
}

fn bad(why: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why.into())
}

pub async fn read<R: AsyncRead + Unpin>(from: &mut R) -> io::Result<Frame> {
    let size = from.read_u32_le().await? as usize;
    if size == 0 || size > MAX {
        return Err(bad("not a message of Forge"));
    }
    let kind = from.read_u8().await?;
    let mut content = vec![0; size - 1];
    from.read_exact(&mut content).await?;
    match kind {
        JSON => serde_json::from_slice(&content)
            .map(Frame::Message)
            .map_err(|e| bad(e.to_string())),
        BYTES if content.len() >= 4 => {
            let data = content.split_off(4);
            Ok(Frame::Bytes {
                id: u32::from_le_bytes([content[0], content[1], content[2], content[3]]),
                data,
            })
        }
        _ => Err(bad("not a message of Forge")),
    }
}

pub async fn write<W: AsyncWrite + Unpin>(to: &mut W, frame: &Frame) -> io::Result<()> {
    let (kind, content) = match frame {
        Frame::Message(m) => (JSON, serde_json::to_vec(m).map_err(|e| bad(e.to_string()))?),
        Frame::Bytes { id, data } => (BYTES, [&id.to_le_bytes()[..], data].concat()),
    };
    if content.len() >= MAX {
        return Err(bad("the answer is too big"));
    }
    let mut out = Vec::with_capacity(content.len() + 5);
    out.extend_from_slice(&(content.len() as u32 + 1).to_le_bytes());
    out.push(kind);
    out.extend_from_slice(&content);
    to.write_all(&out).await?;
    to.flush().await
}
