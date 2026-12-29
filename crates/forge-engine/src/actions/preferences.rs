//! The user, this machine, and what Forge does by itself.

use std::fs;

use serde_json::{Map, Value, json};

use super::{
    Action, Context,
    notes::whole,
    schema::{Field, Kind::*, may, need},
};
use crate::{
    clear,
    config::{self, LIMITS, MACHINE_NAME_MAX, NAME_MAX},
    data, disk,
    error::{Result, invalid},
    picture, places,
    projects::{settings, task_widget, validity},
    text::{len, one_line},
};

const LIMIT_FIELDS: &[Field] = &[
    may("wipEnabled", Flag, "Whether there is a limit of active projects"),
    may("wipLimit", Whole, "How many active projects, 1 to 20"),
    may("coolingDays", Whole, "Days without work until a project cools, 1 to 90"),
    may(
        "deadlineHorizonDays",
        Whole,
        "How many days ahead deadlines show, 1 to 90",
    ),
];

pub(super) const SOURCE: Field = may(
    "source",
    Text,
    "Path of a PNG, JPEG, WebP or GIF on this machine; its middle is used",
);

fn profile(c: &Context) -> Value {
    let ranges: Map<String, Value> = LIMITS
        .iter()
        .filter_map(|(k, _, range)| Some(((*k).to_string(), json!((*range)?))))
        .collect();
    let photo = c.home.join("avatar.webp");
    json!({
        "name": config::user_name(&c.home),
        "limits": config::limits(&c.home),
        "limitRange": ranges,
        "avatar": photo.exists().then(|| disk::mtime(&photo).round()),
    })
}

fn machine(c: &Context) -> Value {
    let system = gethostname::gethostname().to_string_lossy().into_owned();
    json!({ "name": config::machine_name(&c.home), "hostname": system, "max": MACHINE_NAME_MAX, "closeToTray": config::close_to_tray(&c.home) })
}

/// Whether whoever asks was started with a folder of its own: it would not follow the data.
fn has_own_folder(c: &Context) -> bool {
    c.env.get("FORGE_HOME").is_some_and(|h| !h.is_empty())
}
const FOLDER: Field = need(
    "path",
    Text,
    "Full path of the folder that will hold .forge, or of one that is Forge's already",
);

/// A small image: one the app sends, already cut, or the middle of one of this machine.
pub(super) fn picture_of(c: &Context) -> Result<Vec<u8>> {
    if c.has("source") {
        return picture::square(&super::files::source(c)?);
    }
    let bytes = whole(c, 1024 * 1024)?;
    picture::check(&bytes)?;
    Ok(bytes)
}

fn validity_now(c: &Context) -> Value {
    json!({ "ttlMinutes": validity::read(&c.home), "range": validity::RANGE })
}

pub const ACTIONS: &[Action] = &[
    Action::read(
        "profile.get",
        "The user",
        "The user's name, photo and general limits",
        &[],
        |c| Ok(profile(c)),
    )
    .gives("Profile")
    .tool("get_profile"),
    Action::write(
        "profile.save",
        "Change the user's name or limits",
        "Change the user's name, or the limits of the areas without their own",
        &[
            may("name", Text, "Up to 40 characters"),
            may("limits", Object(LIMIT_FIELDS), "What is left out stays"),
        ],
        |c| {
            let name = one_line(c.text("name"));
            if c.has("name") && (name.is_empty() || len(&name) > NAME_MAX) {
                return invalid(format!("the name must have 1 to {NAME_MAX} characters"));
            }
            if c.input["limits"].as_object().is_some_and(|l| !l.is_empty()) {
                config::write_limits(&c.home, &c.input["limits"])?;
            }
            if !name.is_empty() {
                config::write_user_name(&c.home, &name)?;
            }
            Ok(profile(c))
        },
    )
    .gives("Profile")
    .tool("save_profile"),
    Action::work(
        "profile.set-photo",
        "Change the user's photo",
        "Use an image of this machine as the user's photo, only when the user asked for it",
        &[SOURCE],
        |c| {
            let bytes = picture_of(c)?;
            let _turn = super::writing();
            fs::write(c.home.join("avatar.webp"), bytes)?;
            Ok(profile(c))
        },
    )
    .gives("Profile")
    .tool("set_profile_photo"),
    Action::write(
        "profile.remove-photo",
        "Remove the user's photo",
        "Go back to the user's initials",
        &[],
        |c| {
            let photo = c.home.join("avatar.webp");
            if photo.exists() {
                fs::remove_file(photo)?;
            }
            Ok(profile(c))
        },
    )
    .gives("Profile")
    .tool("remove_profile_photo"),
    Action::work("profile.photo", "The user's photo", "The image itself", &[], |c| {
        super::projects::send_picture(c, &c.home.join("avatar.webp"))
    })
    .gives("Served")
    .no_tool("it is the file avatar.webp of the home, which an agent opens by itself"),
    Action::read(
        "machine.get",
        "This machine",
        "Its name in Forge, and what closing the window does",
        &[],
        |c| Ok(machine(c)),
    )
    .gives("Machine")
    .tool("get_machine"),
    Action::write(
        "machine.save",
        "Change this machine",
        "Change this machine's name, shown in what is done on it, or what closing the window does",
        &[
            may("name", Text, "Up to 40 characters; empty: the system's own"),
            may(
                "closeToTray",
                Flag,
                "Whether closing the window leaves the app in the system's tray (the default) instead of ending it",
            ),
        ],
        |c| {
            if c.has("name") {
                config::write_machine_name(&c.home, c.text("name"))?;
            }
            if let Some(stays) = c.input["closeToTray"].as_bool() {
                config::write_close_to_tray(&c.home, stays)?;
            }
            Ok(machine(c))
        },
    )
    .gives("Machine")
    .tool("save_machine"),
    Action::read(
        "data.folder",
        "The folder of the data",
        "Where Forge keeps the user's data on this machine, and whether it can change",
        &[],
        |c| Ok(json!(data::read(&c.home, has_own_folder(c)))),
    )
    .gives("DataFolder")
    .tool("get_data_folder"),
    Action::work(
        "data.open",
        "Open the folder of the data",
        "Open the folder with the user's data in the system's file manager",
        &[],
        |c| {
            places::reveal(&c.home, true)?;
            Ok(json!({ "path": c.home }))
        },
    )
    .gives("{ path: string }")
    .tool("open_data_folder"),
    Action::read(
        "data.check",
        "What a new folder for the data would be",
        "The whole path the data would go to, and whether data of Forge is already there; nothing changes",
        &[FOLDER],
        |c| Ok(json!(data::target(&c.home, c.text("path"))?)),
    )
    .gives("DataTarget")
    .tool("check_data_folder"),
    Action::work(
        "data.move",
        "Move the data to another folder",
        "Take all of the user's data to another folder of this machine and use it from there, only when the user asked \
         for it. The old folder goes away once everything arrived",
        &[
            FOLDER,
            may(
                "useExisting",
                Flag,
                "When data of Forge is already there: use it as it is, and leave the current data where it is",
            ),
        ],
        |c| {
            let to = data::change(&c.home, has_own_folder(c), c.text("path"), c.flag("useExisting"))?;
            Ok(json!(to))
        },
    )
    .gives("DataTarget")
    .tool("move_data_folder"),
    Action::read(
        "data.clear-preview",
        "What can be cleared",
        "Each part of the user's data that can be cleared, how much there is of it and what must go along, and \
         whether the data is also in a repository of the sync; nothing changes",
        &[],
        |c| Ok(json!(clear::preview(&c.home)?)),
    )
    .gives("ClearPreview")
    .tool("preview_clear_data"),
    Action::work(
        "data.clear",
        "Clear the user's data or settings",
        "Delete for good the parts of the user's data that they chose: there is no trash and no way back. Only when the \
         user asked to clear their data: show them what preview_clear_data says first, and let them say which parts go and type the \
         confirmation themselves. With sync on and kept, what is deleted also goes from their other machines",
        &[
            need(
                "parts",
                List(&Text),
                "What goes, by the ids of the preview; \"all\" for everything",
            ),
            need("confirm", Text, "What the user typed: clear data"),
            may(
                "loseUnsaved",
                Flag,
                "Also delete the folders of intents with changes in no commit; without it they are refused",
            ),
        ],
        |c| {
            let done = clear::run(&c.home, &c.input["parts"], c.text("confirm"), c.flag("loseUnsaved"))?;
            Ok(json!(done))
        },
    )
    .gives("ClearDone")
    .tool("clear_data"),
    Action::read("home.layout", "The Home's layout", "Where each widget is", &[], |c| {
        Ok(json!({ "layout": config::home_layout(&c.home) }))
    })
    .gives("{ layout: Layout | null }")
    .no_tool("the places of the widgets are only seen in the app")
    .no_command("the places of the widgets are only seen in the app"),
    Action::write(
        "home.save-layout",
        "Save the Home's layout",
        "Where each widget is",
        &[need("layout", Any, "The widgets of each width")],
        |c| match config::clean_layout(&c.input["layout"]) {
            Some(layout) => {
                config::write_home_layout(&c.home, &layout)?;
                Ok(json!({ "layout": layout }))
            }
            None => invalid("the layout is not valid"),
        },
    )
    .gives("{ layout: Layout }")
    .no_tool("the places of the widgets are only changed by dragging them in the app")
    .no_command("the places of the widgets are only changed by dragging them in the app"),
    Action::read(
        "home.tasks-widget",
        "The Home's Tasks widget",
        "How it groups, sorts and filters",
        &[],
        |c| Ok(json!(task_widget::read(&c.home))),
    )
    .gives("TaskWidget")
    .no_tool("it is how one widget of the app shows its tasks")
    .no_command("it is how one widget of the app shows its tasks"),
    Action::write(
        "home.save-tasks-widget",
        "Change the Home's Tasks widget",
        "How it groups, sorts and filters",
        &[need("choices", Any, "What changes")],
        |c| Ok(json!(task_widget::write(&c.home, &c.input["choices"])?)),
    )
    .gives("TaskWidget")
    .no_tool("it is how one widget of the app shows its tasks")
    .no_command("it is how one widget of the app shows its tasks"),
    Action::read(
        "summary.validity",
        "How long a summary holds",
        "For the projects without their own, in minutes; 0: only when asked",
        &[],
        |c| Ok(validity_now(c)),
    )
    .gives("Validity")
    .by_tool("set_summary_validity"),
    Action::write(
        "summary.set-validity",
        "Set how long a summary holds",
        "For the projects without their own",
        &[need("minutes", Whole, "5 to 43200, or 0 for only when asked")],
        |c| {
            validity::write(&c.home, &c.input["minutes"])?;
            Ok(validity_now(c))
        },
    )
    .gives("Validity")
    .by_tool("set_summary_validity"),
    Action::work(
        "folder.can-pick",
        "Whether there is a folder dialog",
        "Whether this system has one",
        &[],
        |_| Ok(json!({ "available": places::can_pick() })),
    )
    .gives("{ available: boolean }")
    .no_tool("an agent gives the path of a folder")
    .no_command("a path is typed in the terminal"),
    Action::work(
        "folder.pick",
        "Choose a folder",
        "The system's folder dialog; null when it was closed without choosing",
        &[
            may("title", Text, "What it is for"),
            may("start", Text, "Where it opens"),
        ],
        |c| {
            let cut = |t: &str| crate::text::cut(t.trim(), 1000).to_string();
            let title = Some(cut(c.text("title"))).filter(|t| !t.is_empty());
            let start = settings::expand(&cut(c.text("start")));
            let picked = places::pick_folder(title.as_deref().unwrap_or("Forge"), Some(&start))?;
            Ok(json!({ "path": picked.map(|p| settings::tilde(&p)) }))
        },
    )
    .gives("{ path: string | null }")
    .no_tool("an agent gives the path of a folder")
    .no_command("a path is typed in the terminal"),
];
