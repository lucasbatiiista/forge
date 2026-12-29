//! The open formats in the user's home. What is read and written here must match, byte for byte, what the TypeScript
//! engine did with Bun: files, hashes and approvals made by it are still in use (tests/formats.rs).

pub mod toml;
pub mod yaml;

use serde_json::{Number, Value};

/// A number as JavaScript prints it: `1`, never `1.0`; `1e+21`.
pub fn number(n: &Number) -> String {
    if n.is_i64() || n.is_u64() {
        let whole = n.to_string();
        if whole.trim_start_matches('-').len() <= 15 {
            return whole;
        }
    }
    float(n.as_f64().unwrap_or(0.0))
}

pub fn float(f: f64) -> String {
    ryu_js::Buffer::new().format(f).to_string()
}

/// A whole number is kept as an integer, so it is written like one. JSON has no infinity nor NaN: null, as in
/// `JSON.stringify`.
pub fn from_f64(f: f64) -> Value {
    if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
        Value::from(f as i64)
    } else {
        Number::from_f64(f).map_or(Value::Null, Value::Number)
    }
}
