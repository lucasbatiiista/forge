//! Reading TOML. Forge writes it one section at a time, as text (see the profile), never by serializing a document.

use serde_json::{Map, Value};
use toml_edit::{DocumentMut, Item, Table, TableLike, Value as Toml};

const MAX_SAFE: i64 = 9_007_199_254_740_991;

pub fn parse(text: &str) -> Result<Value, String> {
    let doc = text
        .parse::<DocumentMut>()
        .map_err(|e| format!("TOML Parse error: {}", e.message()))?;
    table(doc.as_table() as &Table)
}

fn table(t: &dyn TableLike) -> Result<Value, String> {
    let mut out = Map::new();
    for (k, item) in t.iter() {
        let v = match item {
            Item::None => continue,
            Item::Value(v) => value(v)?,
            Item::Table(t) => table(t)?,
            Item::ArrayOfTables(list) => Value::Array(list.iter().map(|t| table(t)).collect::<Result<_, _>>()?),
        };
        out.insert(k.to_string(), v);
    }
    Ok(Value::Object(out))
}

fn value(v: &Toml) -> Result<Value, String> {
    Ok(match v {
        Toml::String(s) => Value::from(s.value().as_str()),
        Toml::Integer(n) if n.value().abs() > MAX_SAFE => {
            return Err("TOML Parse error: Integer cannot be losslessly represented as a JavaScript number".into());
        }
        Toml::Integer(n) => Value::from(*n.value()),
        Toml::Float(f) => super::from_f64(*f.value()),
        Toml::Boolean(b) => Value::from(*b.value()),
        // no key of Forge is a date; the engine before this one read an empty object
        Toml::Datetime(_) => Value::Object(Map::new()),
        Toml::Array(a) => Value::Array(a.iter().map(value).collect::<Result<_, _>>()?),
        Toml::InlineTable(t) => table(t)?,
    })
}
