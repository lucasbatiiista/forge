//! What an action takes, said once: the tools of the agents, the flags of the terminal and the types of the app come
//! from here.

use serde_json::{Map, Value, json};

#[derive(Debug, Clone, Copy)]
pub enum Kind {
    Text,
    /// A project, by its id or name, or the tasks and notes of no project (`_general`). An action gets its id.
    Scope,
    Choice(&'static [&'static str]),
    Whole,
    Number,
    Flag,
    List(&'static Kind),
    Object(&'static [Field]),
    /// Anything the action checks by itself.
    Any,
}

#[derive(Debug, Clone, Copy)]
pub struct Field {
    /// In camelCase; the tools write it in snake_case, the terminal as `--kebab-case`.
    pub name: &'static str,
    pub kind: Kind,
    pub about: &'static str,
    pub required: bool,
    /// Null means something: usually "as the general setting says", or none.
    pub nullable: bool,
}

pub const fn need(name: &'static str, kind: Kind, about: &'static str) -> Field {
    Field {
        name,
        kind,
        about,
        required: true,
        nullable: false,
    }
}

pub const fn may(name: &'static str, kind: Kind, about: &'static str) -> Field {
    Field {
        required: false,
        ..need(name, kind, about)
    }
}

impl Field {
    pub const fn or_null(mut self) -> Self {
        self.nullable = true;
        self
    }
    /// The same field with other words.
    pub const fn about(mut self, about: &'static str) -> Self {
        self.about = about;
        self
    }
    pub const fn required(mut self) -> Self {
        self.required = true;
        self
    }
    /// As the terminal shows it.
    pub fn flag(&self) -> String {
        cased(self.name, '-').replace('_', "-")
    }
}

/// `moveTo` → `move_to` or `move-to`.
pub fn cased(name: &str, with: char) -> String {
    name.chars().fold(String::new(), |mut out, c| {
        if c.is_ascii_uppercase() {
            out.push(with);
        }
        out.push(c.to_ascii_lowercase());
        out
    })
}

/// What a list or a text a program can call needs to know about a value.
fn schema_of(kind: Kind) -> Map<String, Value> {
    let v = match kind {
        Kind::Text | Kind::Scope => json!({ "type": "string" }),
        Kind::Choice(all) => json!({ "type": "string", "enum": all }),
        Kind::Whole => json!({ "type": "integer" }),
        Kind::Number => json!({ "type": "number" }),
        Kind::Flag => json!({ "type": "boolean" }),
        Kind::List(of) => json!({ "type": "array", "items": schema_of(*of) }),
        Kind::Object(fields) => object(fields),
        Kind::Any => json!({}),
    };
    match v {
        Value::Object(o) => o,
        _ => Map::new(),
    }
}

/// The JSON Schema of an input, with its names in snake_case.
pub fn object(fields: &[Field]) -> Value {
    let mut properties = Map::new();
    for f in fields {
        let mut one = schema_of(f.kind);
        if f.nullable && one.contains_key("type") {
            let kind = one["type"].clone();
            one.insert("type".into(), json!([kind, "null"]));
        }
        if !f.about.is_empty() {
            one.insert("description".into(), json!(f.about));
        }
        properties.insert(cased(f.name, '_'), Value::Object(one));
    }
    let required: Vec<String> = fields
        .iter()
        .filter(|f| f.required)
        .map(|f| cased(f.name, '_'))
        .collect();
    let mut out = json!({ "type": "object", "properties": properties });
    if !required.is_empty() {
        out["required"] = json!(required);
    }
    out
}

/// An input written with the names of a tool or of a flag, back to the action's own. What it does not know stays as it is.
pub fn named(fields: &[Field], input: &Value) -> Value {
    fn value(kind: Kind, v: &Value) -> Value {
        match (kind, v) {
            (Kind::List(of), Value::Array(l)) => l.iter().map(|x| value(*of, x)).collect(),
            (Kind::Object(fields), Value::Object(_)) => named(fields, v),
            _ => v.clone(),
        }
    }
    let Some(input) = input.as_object() else {
        return json!({});
    };
    let mut out = Map::new();
    for (k, v) in input {
        let plain = k.replace('-', "_");
        match fields.iter().find(|f| f.name == k || cased(f.name, '_') == plain) {
            Some(f) => out.insert(f.name.into(), value(f.kind, v)),
            None => out.insert(k.clone(), v.clone()),
        };
    }
    Value::Object(out)
}

/// The first field given that is none of these, and those there are where it was: `named` ran before.
pub fn unknown(fields: &[Field], input: &Value) -> Option<(String, Vec<String>)> {
    fn inside(kind: Kind, v: &Value) -> Option<(String, Vec<String>)> {
        match (kind, v) {
            (Kind::List(of), Value::Array(l)) => l.iter().find_map(|x| inside(*of, x)),
            (Kind::Object(fields), Value::Object(_)) => unknown(fields, v),
            _ => None,
        }
    }
    input
        .as_object()?
        .iter()
        .find_map(|(k, v)| match fields.iter().find(|f| f.name == k) {
            Some(f) => inside(f.kind, v),
            None => Some((k.clone(), fields.iter().map(|f| cased(f.name, '_')).collect())),
        })
}

/// An input for the terminal: the flags of a command.
pub fn flags(fields: &[Field]) -> Value {
    fn of(kind: Kind) -> Value {
        match kind {
            Kind::Text => json!({ "is": "text" }),
            Kind::Scope => json!({ "is": "project" }),
            Kind::Choice(all) => json!({ "is": "choice", "of": all }),
            Kind::Whole | Kind::Number => json!({ "is": "number" }),
            Kind::Flag => json!({ "is": "flag" }),
            Kind::List(k) => json!({ "is": "list", "of": of(*k) }),
            Kind::Object(fields) => json!({ "is": "object", "of": flags(fields) }),
            Kind::Any => json!({ "is": "json" }),
        }
    }
    let one = |f: &Field| {
        json!({
            "name": f.name, "flag": f.flag(), "kind": of(f.kind), "about": f.about,
            "required": f.required, "nullable": f.nullable,
        })
    };
    fields.iter().map(one).collect()
}

/// The type of an input for the app, in TypeScript.
pub fn typescript(fields: &[Field]) -> String {
    fn of(kind: Kind) -> String {
        match kind {
            Kind::Text | Kind::Scope => "string".into(),
            Kind::Choice(all) => all.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(" | "),
            Kind::Whole | Kind::Number => "number".into(),
            Kind::Flag => "boolean".into(),
            Kind::List(k) => match of(*k) {
                t if t.contains(' ') => format!("({t})[]"),
                t => format!("{t}[]"),
            },
            Kind::Object(fields) => typescript(fields),
            Kind::Any => "unknown".into(),
        }
    }
    if fields.is_empty() {
        return "Record<string, never>".into();
    }
    let one = |f: &Field| {
        let (mark, null) = (
            if f.required { "" } else { "?" },
            if f.nullable { " | null" } else { "" },
        );
        format!("{}{mark}: {}{null}", f.name, of(f.kind))
    };
    format!("{{ {} }}", fields.iter().map(one).collect::<Vec<_>>().join("; "))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIELDS: &[Field] = &[
        need("project", Kind::Scope, "Where"),
        may("moveTo", Kind::Text, "").or_null(),
        may(
            "items",
            Kind::List(&Kind::Object(&[need("dependsOn", Kind::Text, "")])),
            "",
        ),
    ];

    #[test]
    fn one_definition_gives_every_shape() {
        let schema = object(FIELDS);
        assert_eq!(schema["required"], json!(["project"]));
        assert_eq!(schema["properties"]["move_to"]["type"], json!(["string", "null"]));
        assert_eq!(
            typescript(FIELDS),
            "{ project: string; moveTo?: string | null; items?: ({ dependsOn: string })[] }"
        );
        let back = named(
            FIELDS,
            &json!({ "move-to": "a", "items": [{ "depends_on": "b" }], "other": 1 }),
        );
        assert_eq!(
            back,
            json!({ "moveTo": "a", "items": [{ "dependsOn": "b" }], "other": 1 })
        );
    }
}
