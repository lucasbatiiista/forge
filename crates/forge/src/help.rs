//! `--help`, at every level, from the definitions of the engine and the commands written by hand.

use crate::{
    catalogue::{Action, Catalogue, Field, Kind},
    commands::OWN,
    lang::{t, tv},
    out::Look,
    text::{pad, width},
};

fn rows(all: &[(String, String)], look: Look) -> Vec<String> {
    let size = all.iter().map(|(a, _)| width(a)).max().unwrap_or(0).min(34);
    let room = look.width.unwrap_or(100).clamp(50, 100) - 4;
    all.iter()
        .flat_map(|(name, about)| {
            let fits = width(name) <= size;
            let mut lines = wrap(about, room.saturating_sub(size).max(20)).into_iter();
            let first = if fits {
                lines.next().unwrap_or_default()
            } else {
                String::new()
            };
            let head = format!("  {}  {first}", if fits { pad(name, size) } else { name.clone() });
            let rest = lines.map(move |l| format!("  {}  {l}", " ".repeat(size)));
            std::iter::once(head.trim_end().to_string())
                .chain(rest)
                .collect::<Vec<_>>()
        })
        .collect()
}

pub fn wrap(text: &str, room: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in text.split_whitespace() {
        match out.last_mut() {
            Some(l) if width(l) + 1 + width(word) <= room => {
                l.push(' ');
                l.push_str(word);
            }
            _ => out.push(word.into()),
        }
    }
    out
}

/// Everything there is. Without the engine, only what does not need it.
pub fn all(catalogue: Option<&Catalogue>, look: Look) -> String {
    let own: Vec<_> = OWN
        .iter()
        .map(|c| (c.usage.to_string(), t(c.about).to_string()))
        .collect();
    let mut out = vec![
        t("help.about").to_string(),
        String::new(),
        look.bold(t("help.commands")),
    ];
    out.extend(rows(&own, look));
    match catalogue {
        Some(all) => {
            out.extend([String::new(), look.bold(t("help.areas"))]);
            let areas: Vec<_> = all
                .areas()
                .into_iter()
                .map(|a| {
                    let verbs: Vec<_> = all.verbs(a).map(|x| x.parts().1).collect();
                    (format!("forge {a}"), verbs.join(", "))
                })
                .collect();
            out.extend(rows(&areas, look));
        }
        None => out.extend([String::new(), t("help.no-engine").into()]),
    }
    out.extend([String::new(), look.dim(t("help.more"))]);
    out.join("\n")
}

pub fn area(catalogue: &Catalogue, area: &str, look: Look) -> String {
    let mut out = vec![look.bold(&format!("forge {area}")), String::new()];
    let own = OWN.iter().filter(|c| c.usage.split(' ').nth(1) == Some(area));
    let own = own.map(|c| (c.usage.to_string(), t(c.about).to_string()));
    let verbs = catalogue
        .verbs(area)
        .map(|a| (format!("forge {}", usage(a)), a.title.clone()));
    out.extend(rows(&own.chain(verbs).collect::<Vec<_>>(), look));
    out.extend([String::new(), look.dim(&tv("help.more-area", &[("area", &area)]))]);
    out.join("\n")
}

fn usage(a: &Action) -> String {
    let (area, verb) = a.parts();
    let needs = a.input.iter().filter(|f| f.required).map(|f| format!(" <{}>", f.flag));
    format!("{area} {verb}{}", needs.collect::<String>())
}

fn takes(f: &Field) -> String {
    fn of(kind: &Kind) -> String {
        match kind {
            Kind::Text => t("kind.text").into(),
            Kind::Project => t("kind.project").into(),
            Kind::Choice(all) if all.len() <= 5 => all.join("|"),
            Kind::Choice(_) => t("kind.choice").into(),
            Kind::Number => t("kind.number").into(),
            Kind::Flag => String::new(),
            Kind::List(of_) => of(of_),
            Kind::Object(_) | Kind::Json => "JSON".into(),
        }
    }
    match (&f.kind, of(&f.kind)) {
        (Kind::Flag, _) => format!("--{0}, --no-{0}", f.flag),
        (_, of) => format!("--{} <{of}>", f.flag),
    }
}

/// The keys of an object, as they are typed in JSON.
fn inside(kind: &Kind) -> Option<String> {
    match kind {
        Kind::List(of) => inside(of),
        Kind::Object(fields) => {
            let one = |f: &Field| {
                let mark = if f.required { "" } else { "?" };
                match (&f.kind, inside(&f.kind)) {
                    (_, Some(more)) => format!("{}{mark}: {more}", f.name),
                    (Kind::Choice(all), _) => format!("{}{mark}: {}", f.name, all.join("|")),
                    _ => format!("{}{mark}", f.name),
                }
            };
            Some(format!(
                "{{ {} }}",
                fields.iter().map(one).collect::<Vec<_>>().join(", ")
            ))
        }
        _ => None,
    }
}

pub fn verb(a: &Action, look: Look) -> String {
    let more = if a.input.iter().any(|f| !f.required) {
        " [--…]"
    } else {
        ""
    };
    let mut out = vec![
        look.bold(&format!("forge {}{more}", usage(a))),
        String::new(),
        format!("{}.", a.title),
    ];
    out.extend(wrap(&a.about, look.width.unwrap_or(100).clamp(40, 100)));
    let mut flags: Vec<(String, String)> = a
        .input
        .iter()
        .map(|f| {
            let mut about = f.about.clone();
            let mut add = |s: String| {
                about = if about.is_empty() { s } else { format!("{about} ({s})") };
            };
            if let Kind::Choice(all) = &f.kind
                && all.len() > 5
            {
                add(all.join(", "));
            }
            if let Some(keys) = inside(&f.kind) {
                add(keys);
            }
            if matches!(f.kind, Kind::List(_)) {
                add(t("help.repeat").into());
            }
            if f.required {
                add(t("help.required").into());
            }
            if f.nullable {
                add(t("help.null").into());
            }
            (takes(f), about)
        })
        .collect();
    if a.takes_file() {
        flags.push((format!("--file <{}>", t("kind.path")), t("help.file").into()));
    }
    if a.file {
        flags.push((format!("--out <{}>", t("kind.path")), t("help.out").into()));
    }
    flags.push(("--json".into(), t("help.json").into()));
    out.extend([String::new(), look.bold(t("help.flags"))]);
    out.extend(rows(&flags, look));
    if a.input
        .iter()
        .any(|f| matches!(f.kind, Kind::Text | Kind::List(_) | Kind::Object(_) | Kind::Json))
    {
        out.extend([String::new(), look.dim(t("help.texts"))]);
    }
    out.join("\n")
}
