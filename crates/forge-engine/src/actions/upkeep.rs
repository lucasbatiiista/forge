//! Keeping the home on every machine, and Forge up to date.

use serde_json::{Value, json};

use super::{
    Action, Context,
    schema::{Kind::*, may, need},
};
use crate::{
    error::{Result, invalid},
    setup, sync, update,
};

fn keep(c: &Context) -> Result<Option<sync::Keep>> {
    let given = c.input.get("keep").filter(|k| !k.is_null());
    given.map_or(Ok(None), |k| {
        serde_json::from_value(k.clone())
            .map(Some)
            .or_else(|_| invalid("keep is mine or theirs"))
    })
}

pub const ACTIONS: &[Action] = &[
    Action::work(
        "setup.get",
        "What of Forge is here",
        "The app, the terminal's command and the agents that have Forge, on this machine",
        &[],
        |_| Ok(json!(setup::read())),
    )
    .gives("Setup")
    .no_tool("what is installed is the user's choice, in the app or in a terminal")
    .no_command("the terminal has forge setup"),
    Action::work(
        "setup.save",
        "Choose what of Forge is here",
        "Install or remove the app and the terminal's command; what is left out stays as it is",
        &[
            may("app", Flag, "The app and its shortcut"),
            may("terminal", Flag, "The forge command"),
        ],
        |c| {
            if !crate::update::is_installed() {
                return Err(crate::error::Error::new(
                    crate::error::Code::Unsupported,
                    "this Forge runs from source",
                ));
            }
            let want = |on: bool| -> Vec<setup::Part> {
                let all = [("app", setup::Part::App), ("terminal", setup::Part::Terminal)];
                all.into_iter().filter(|(k, _)| c.input[*k] == on).map(|(_, p)| p).collect()
            };
            setup::add(&want(true), &setup::From::Release)?;
            want(false).into_iter().try_for_each(setup::remove)?;
            setup::enter_path();
            Ok(json!(setup::read()))
        },
    )
    .gives("Setup")
    .no_tool("what is installed is the user's choice, in the app or in a terminal")
    .no_command("the terminal has forge setup"),
    // with git, or the network: never while others wait for their turn
    Action::work(
        "sync.status",
        "How the sync is",
        "Whether the home goes to a git repository of the user's, the last sync, and what waits to be sent",
        &[],
        |c| Ok(json!(sync::status(&c.home)?)),
    )
    .gives("SyncStatus")
    .tool("sync_status"),
    Action::work(
        "sync.enable",
        "Turn the sync on",
        "Keep this machine's Forge in a git repository of the user's own, which must be private. What another machine sent there is brought here. Only when the user asks, with the address they give.",
        &[need("remote", Text, "The repository's SSH or HTTPS address")],
        |c| Ok(json!(sync::enable(&c.home, &c.input["remote"])?)),
    )
    .gives("SyncStatus")
    .tool("enable_sync"),
    Action::work(
        "sync.run",
        "Sync now",
        "Send what changed here and bring what changed on the other machines. When both changed the same files, nothing is lost and they are named: ask the user which side to keep.",
        &[may(
            "keep",
            Choice(&["mine", "theirs"]),
            "After a conflict, the side the user chose: this machine's or the other's",
        )],
        |c| Ok(json!(sync::run(&c.home, keep(c)?)?)),
    )
    .gives("SyncStatus & { sent: boolean; received: boolean }")
    .tool("sync_now"),
    Action::write(
        "sync.save-preferences",
        "Change when it syncs",
        "Whether Forge syncs by itself, and how often it looks for what other machines sent",
        &[
            may("auto", Flag, "By itself, after each change and now and then"),
            may("intervalMinutes", Whole, "1 to 120"),
        ],
        |c| Ok(json!(sync::write_prefs(&c.home, &c.input)?)),
    )
    .gives("{ auto: boolean; intervalMinutes: number }")
    .tool("save_sync_preferences"),
    Action::work(
        "update.status",
        "Forge's version",
        "The version here and the newest one, as of the last check",
        &[],
        |c| Ok(json!(update::status(&c.home, false))),
    )
    .gives("UpdateStatus")
    .by_tool("check_update"),
    Action::work(
        "update.check",
        "Check for a Forge update",
        "Ask GitHub now whether there is a newer Forge",
        &[],
        |c| Ok(json!(update::status(&c.home, true))),
    )
    .gives("UpdateStatus")
    .by_tool("check_update"),
    Action::work(
        "update.install",
        "Install the newest Forge",
        "Replace the programs installed here by the newest ones. The engine at work goes on until nothing runs",
        &[],
        |c| Ok(json!(update::apply(|version| c.link.event(json!({ "starting": version })))?)),
    )
    .gives("{ current: string; latest: string; newer: boolean; page: string; updated: boolean }")
    .by_tool("install_update"),
    Action::write(
        "update.save-preferences",
        "Change when it looks for updates",
        "Whether Forge looks for a newer version by itself, and how often. It never installs one by itself",
        &[
            may("check", Flag, "By itself"),
            may("intervalMinutes", Whole, "30, 60, 360, 720, 1440 or 10080"),
        ],
        |c| Ok(json!(update::write_prefs(&c.home, &c.input)?)),
    )
    .gives("{ check: boolean; intervalMinutes: number }")
    .tool("save_update_preferences"),
];

/// The agents' two, with what is of use in a conversation.
pub(super) fn check(c: &Context) -> Result<Value> {
    let u = update::status(&c.home, true);
    if let Some(e) = u.error {
        return invalid(e);
    }
    Ok(json!({
        "current": u.current, "latest": u.latest, "newer": u.newer, "page": u.page, "from_source": !u.compiled
    }))
}
pub(super) fn install(_: &Context) -> Result<Value> {
    let u = update::apply(|_| {})?;
    let note = if u.updated {
        "Close and open Forge, and the agent's session, to use it."
    } else {
        "Already the newest version."
    };
    Ok(json!({ "previous": u.current, "latest": u.latest, "updated": u.updated, "note": note }))
}
