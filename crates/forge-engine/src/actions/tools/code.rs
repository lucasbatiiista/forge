//! The project's files, for an agent inside the app that has no tool for them. Only in the server Forge starts for that
//! conversation: any other agent looks with its own.

use serde_json::json;

use super::{
    super::{
        Context,
        schema::{Kind::*, may, need},
        tasks::PROJECT,
    },
    Does::*,
    Tool, tool,
    views::given,
};
use crate::flow::code;

const LINES: usize = 600;

fn number(c: &Context, name: &str, default: usize) -> usize {
    let n = c.input[name].as_u64().filter(|n| *n > 0);
    n.map_or(default, |n| usize::try_from(n).unwrap_or(usize::MAX))
}

pub(super) const TOOLS: &[Tool] = &[
    tool(
        "list_files",
        "List a project's files",
        "The files of the project's implementation folder that git does not ignore. Read one with your own tool.",
        Read,
        &[
            PROJECT,
            may(
                "path",
                Text,
                "A folder inside the project; without it, the whole project",
            ),
            may(
                "pattern",
                Text,
                "Only names that match, e.g. \"*.md\" or \"src/**/*.ts\"",
            ),
        ],
        |c| {
            let (path, pattern) = (given(c, "path")?, given(c, "pattern")?);
            Ok(json!(code::list(&c.home, c.project(), path, pattern)?))
        },
    ),
    tool(
        "search_files",
        "Search in a project's files",
        "The lines of the project's files that contain a text, ignoring case.",
        Read,
        &[
            PROJECT,
            need("text", Text, "What to look for, as it is written"),
            may(
                "path",
                Text,
                "A folder or a file inside the project; without it, the whole project",
            ),
            may("pattern", Text, "Only files whose name matches, e.g. \"*.ts\""),
        ],
        |c| {
            let (path, pattern) = (given(c, "path")?, given(c, "pattern")?);
            Ok(json!(code::search(
                &c.home,
                c.project(),
                c.text("text"),
                path,
                pattern
            )?))
        },
    ),
    tool(
        "read_file",
        "Read a project's file",
        "The text of a file of the project, up to 600 lines at a time. `lines` is how many it has.",
        Read,
        &[
            PROJECT,
            need(
                "path",
                Text,
                "The file, from the project's implementation folder or as an absolute path",
            ),
            may("from", Whole, "First line, from 1"),
            may("count", Whole, "How many lines"),
        ],
        |c| {
            let (from, count) = (number(c, "from", 1), number(c, "count", LINES));
            Ok(json!(code::read(&c.home, c.project(), c.text("path"), from, count)?))
        },
    ),
];
