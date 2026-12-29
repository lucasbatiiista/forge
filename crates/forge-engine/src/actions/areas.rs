//! The groups above the projects.

use serde_json::{Map, Value, json};

use super::{
    Action,
    schema::{Field, Kind::*, may, need},
};
use crate::projects::{areas, project};

const FOCUS: &[Field] = &[
    may("wipEnabled", Flag, "Whether there is a limit of active projects"),
    may("wipLimit", Whole, "How many active projects, 1 to 20"),
    may("coolingDays", Whole, "Days without work until a project cools, 1 to 90"),
    may(
        "deadlineHorizonDays",
        Whole,
        "How many days ahead deadlines show, 1 to 90",
    ),
];
const AREA: &[Field] = &[
    may("id", Text, "Of an area that exists; left out in a new one"),
    need("name", Text, "Up to 30 characters"),
    may("color", Choice(&areas::COLORS), "Its color"),
    may("icon", Choice(&areas::ICONS), "Its icon"),
    may("focus", Object(FOCUS), "Its own limits"),
];

pub const ACTIONS: &[Action] = &[
    Action::read(
        "area.list",
        "List areas",
        "The areas, what each holds, and the one chosen on this machine",
        &[],
        |c| {
            let all = areas::read(&c.home);
            let counts: Map<String, Value> = areas::counts(&c.home, &project::ids(&c.home)?)?
                .into_iter()
                .map(|(id, n)| (id, json!(n)))
                .collect();
            let current = areas::current(&c.home, &all);
            Ok(json!({
                "areas": all, "current": current, "counts": counts, "colors": areas::COLORS, "icons": areas::ICONS
            }))
        },
    )
    .gives("Areas")
    .by_tool("list_areas"),
    Action::write(
        "area.save",
        "Change the areas",
        "Save the whole list of areas, in its order, as it should be: one without an id is new, and one left out is removed, which is refused while it holds something. Read list_areas first and send back every area to keep.",
        &[need("areas", List(&Object(AREA)), "Every area, in order")],
        |c| Ok(json!({ "areas": areas::save(&c.home, &c.input["areas"], &project::ids(&c.home)?)? })),
    )
    .gives("{ areas: Area[] }")
    .tool("save_areas"),
    Action::write(
        "area.choose",
        "Choose the current area",
        "The area the app and the terminal show on this machine, or \"all\"",
        &[need("area", Text, "Area id, or \"all\"")],
        |c| Ok(json!(areas::set_current(&c.home, &c.input["area"])?)),
    )
    .gives("string")
    .tool("choose_area"),
];
