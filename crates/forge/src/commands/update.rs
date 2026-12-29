//! `forge update`: the newest version in place of this one.

use serde_json::{Value, json};

use super::generic::progress;
use crate::{
    engine::{self, Bytes},
    failure::{Fail, Result},
    lang::{t, tv},
    out,
};

pub async fn run(args: Vec<String>) -> Result<()> {
    let [only_check, as_json] = super::flags(&args, &["--check", "--json"])?[..] else {
        return Ok(());
    };
    let client = engine::connect().await?;
    let is = client.call("update.check", json!({})).await?;
    if let Some(why) = is["error"].as_str() {
        return Err(Fail::environment("unreachable", why));
    }
    let answer = if only_check || is["newer"] != true {
        is
    } else {
        let heard = |v: &Value| out::aside(&progress(v));
        engine::run(&client, "update.install", json!({}), false, Bytes::No, heard).await?
    };
    if as_json {
        out::line(&out::envelope(&answer));
        return Ok(());
    }
    let (current, latest) = (text(&answer, "current"), text(&answer, "latest"));
    let versions: [(&str, &dyn std::fmt::Display); 2] = [("current", &current), ("latest", &latest)];
    out::line(&match () {
        () if answer["updated"] == true => tv("update.done", &versions),
        () if answer["newer"] == true => tv("update.newer", &versions),
        () if answer["compiled"] == false => tv("update.source", &[("current", &current)]),
        () => tv("update.none", &[("current", &current)]),
    });
    if only_check && answer["newer"] == true {
        out::line(t("update.how"));
    }
    Ok(())
}

fn text(v: &Value, name: &str) -> String {
    v[name].as_str().unwrap_or("—").into()
}
