//! `forge overview`: how the projects of the current area stand.

use serde_json::{Value, json};

use crate::{
    engine,
    failure::Result,
    lang::{t, tv},
    out::{self, Look},
    text::{self, day, line, moment, pad, width},
};

pub async fn run(args: Vec<String>) -> Result<()> {
    let as_json = super::flags(&args, &["--json"])?[0];
    let client = engine::connect().await?;
    let home = client.call("home.get", json!({})).await?;
    if as_json {
        out::line(&out::envelope(&home));
    } else {
        out::line(&render(&home, Look::of_output()));
    }
    Ok(())
}

/// One thing to know about a project: it is cooling, or its deadline is near.
pub fn signal(s: &Value) -> String {
    let days = s["days"].as_i64().unwrap_or(0);
    match s["kind"].as_str().unwrap_or_default() {
        "cooling" => tv("signal.cooling", &[("n", &days)]),
        "overdue" => tv("signal.overdue", &[("n", &days)]),
        "due-soon" if days == 0 => t("signal.due-today").into(),
        "due-soon" => tv("signal.due-soon", &[("n", &days)]),
        "invalid-pulse" => tv(
            "signal.invalid",
            &[("why", &line(s["reason"].as_str().unwrap_or_default()))],
        ),
        other => line(other),
    }
}

/// Only a deadline that is near is no problem yet.
pub fn is_warning(s: &Value) -> bool {
    s["kind"] != "due-soon"
}

fn render(d: &Value, look: Look) -> String {
    let projects = d["projects"].as_array().map(Vec::as_slice).unwrap_or_default();
    let text = |v: &Value| line(v.as_str().unwrap_or_default());
    let signals = |p: &Value| p["signals"].as_array().cloned().unwrap_or_default();
    let with = |status: &'static str| projects.iter().filter(move |p| p["status"] == status);
    let named = projects
        .iter()
        .filter(|p| p["status"] != "paused" && p["status"] != "planned");
    let size = named.map(|p| width(&text(&p["name"]))).fold(12, usize::max).min(32) + 2;
    let ago = |p: &Value| match p["lastSession"]["days"].as_i64() {
        None => "—".to_string(),
        Some(0) => t("today").into(),
        Some(n) => format!("{n}d"),
    };
    let today = text::now().date();
    let date = moment(d["now"].as_str().unwrap_or_default()).map_or(today, |at| at.date());

    let active = with("active").count();
    let limits = &d["limits"];
    let count = if limits["wipEnabled"] == true {
        format!("{active}/{}", limits["wipLimit"])
    } else {
        active.to_string()
    };
    let over = if d["summary"]["overWip"] == true {
        look.amber(&format!("  {}", t("overview.over")))
    } else {
        String::new()
    };
    let mut out = vec![
        format!(
            "{} · {} · {}",
            look.bold("forge"),
            text(&d["machine"]["name"]),
            day(date, today)
        ),
        String::new(),
        format!("{}{over}", look.bold(&format!("{} ({count})", t("group.active")))),
    ];
    for p in with("active") {
        let signals = signals(p);
        let warns = signals.iter().any(is_warning);
        let tone = |s: String| if warns { look.amber(&s) } else { s };
        let headline = Some(text(&p["headline"])).filter(|h| !h.is_empty());
        let headline = headline.unwrap_or_else(|| "—".into());
        out.push(tone(format!(
            "  {}{headline} · {}",
            pad(&text(&p["name"]), size),
            ago(p)
        )));
        if !signals.is_empty() {
            let all: Vec<String> = signals.iter().map(signal).collect();
            out.push(format!("  {}{}", " ".repeat(size), tone(all.join(" · "))));
        }
    }
    let mut section = |title: &str, lines: Vec<String>| {
        if !lines.is_empty() {
            out.extend([String::new(), look.bold(title)]);
            out.extend(lines);
        }
    };
    let waiting = with("waiting").map(|p| format!("  {}{}", pad(&text(&p["name"]), size), text(&p["waitingOn"])));
    section(t("group.waiting"), waiting.collect());
    let is_due = |s: &Value| s["kind"] == "due-soon" || s["kind"] == "overdue";
    let due = projects.iter().filter(|p| signals(p).iter().any(is_due));
    let due = due.map(|p| format!("  {}  {}", text(&p["deadline"]), text(&p["name"])));
    section(t("group.due"), due.collect());
    let counts = [("group.planned", "planned"), ("group.paused", "paused")];
    let counts = counts.map(|(key, status)| format!("{}: {}", t(key), with(status).count()));
    out.extend([String::new(), look.dim(&counts.join(" · "))]);
    if projects.is_empty() {
        out.extend([String::new(), t("overview.none").into()]);
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_summary_of_the_projects() {
        let p = |name: &str, status: &str, signals: Value| {
            json!({
                "id": name, "name": name, "status": status, "headline": "Doing\x1b[2J", "deadline": "2027-01-02",
                "waitingOn": "Ana", "lastSession": { "days": 8 }, "signals": signals
            })
        };
        let home = json!({
            "machine": { "name": "laptop" }, "now": "2026-12-28T22:00:43-03:00",
            "limits": { "wipEnabled": true, "wipLimit": 1 }, "summary": { "overWip": true },
            "projects": [
                p("Loja", "active", json!([{ "kind": "cooling", "days": 8 }, { "kind": "due-soon", "days": 5 }])),
                p("Casa", "waiting", json!([])),
                p("Livro", "paused", json!([])),
            ],
        });
        let text = render(
            &home,
            Look {
                color: false,
                width: None,
            },
        );
        assert!(text.contains("Active (1/1)  over the limit"), "{text}");
        assert!(
            text.contains("  Loja          Doing · 8d\n                cooling (8d) · due in 5d"),
            "{text}"
        );
        assert!(text.contains("Waiting\n  Casa          Ana"), "{text}");
        assert!(text.contains("Due soon\n  2027-01-02  Loja"), "{text}");
        assert!(text.ends_with("Planned: 0 · Paused: 1"), "{text}");
        assert!(!text.contains('\x1b'));
    }
}
