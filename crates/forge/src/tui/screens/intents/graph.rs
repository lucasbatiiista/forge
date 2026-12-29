//! A list whose items depend on each other: the deliveries of a split and the work units of a plan. The items stay as the
//! engine gave them, so that what is not known here goes back as it came.

use serde_json::{Value, json};

pub fn key(x: &Value) -> &str {
    x["key"].as_str().unwrap_or_default()
}
pub fn strings(x: &Value) -> Vec<String> {
    let all = x.as_array().into_iter().flatten();
    all.filter_map(|v| v.as_str().map(str::to_string)).collect()
}
fn deps(x: &Value) -> Vec<String> {
    strings(&x["depends_on"])
}
fn once(mut all: Vec<String>) -> Vec<String> {
    let mut seen = Vec::new();
    all.retain(|x| {
        !seen.contains(x) && {
            seen.push(x.clone());
            true
        }
    });
    all
}

/// 1 for what depends on nothing; else one more than the highest it depends on. Those of one phase can go together. None:
/// it depends on itself, through others or not.
fn phase(items: &[Value], k: &str, above: &mut Vec<String>) -> Option<usize> {
    if above.iter().any(|a| a == k) {
        return None;
    }
    let item = items.iter().find(|x| key(x) == k)?;
    above.push(k.into());
    let mut most = 0;
    for d in deps(item).iter().filter(|d| items.iter().any(|x| key(x) == **d)) {
        most = most.max(phase(items, d, above)?);
    }
    above.pop();
    Some(most + 1)
}
pub fn phase_of(items: &[Value], k: &str) -> Option<usize> {
    phase(items, k, &mut Vec::new())
}
pub fn has_circle(items: &[Value]) -> bool {
    items.iter().any(|x| phase_of(items, key(x)).is_none())
}

/// Without one: what depended on it depends on what it depended on.
pub fn remove(items: &[Value], k: &str) -> Vec<Value> {
    let gone = items.iter().find(|x| key(x) == k).map(deps).unwrap_or_default();
    let mut out: Vec<Value> = items.iter().filter(|x| key(x) != k).cloned().collect();
    for x in &mut out {
        let me = key(x).to_string();
        let new = deps(x)
            .into_iter()
            .flat_map(|d| if d == k { gone.clone() } else { vec![d] });
        x["depends_on"] = json!(once(new.filter(|d| *d != me).collect()));
    }
    out
}

/// `from` goes into `into`, which keeps its title. None: another one stands between them.
pub fn merge(items: &[Value], from: &str, into: &str) -> Option<Vec<Value>> {
    let a = items.iter().find(|x| key(x) == from)?;
    let mut out: Vec<Value> = items.iter().filter(|x| key(x) != from).cloned().collect();
    for x in &mut out {
        if key(x) != into {
            let new = deps(x).into_iter().map(|d| if d == from { into.into() } else { d });
            x["depends_on"] = json!(once(new.collect()));
            continue;
        }
        let both = [&x["description"], &a["description"]].map(|d| d.as_str().unwrap_or_default().to_string());
        let said: Vec<String> = both.into_iter().filter(|d| !d.trim().is_empty()).collect();
        x["description"] = json!(said.join("\n\n"));
        let new = [deps(x), deps(a)].concat();
        x["depends_on"] = json!(once(new.into_iter().filter(|d| d != from && d != into).collect()));
        for list in ["criteria", "repos"] {
            if x[list].is_array() {
                let mut all = once([strings(&x[list]), strings(&a[list])].concat());
                if list == "criteria" {
                    all.sort_by_key(|c| c.get(1..).and_then(|n| n.parse::<u32>().ok()).unwrap_or(u32::MAX));
                }
                x[list] = json!(all);
            }
        }
    }
    (!has_circle(&out)).then_some(out)
}

pub fn free_key(items: &[Value], base: &str) -> String {
    let stem: String = base.chars().take(34).collect();
    let stem = stem.trim_end_matches('-');
    let mut n = 2;
    while items.iter().any(|x| key(x) == format!("{stem}-{n}")) {
        n += 1;
    }
    format!("{stem}-{n}")
}

/// A second one right after it, still to be written. What depended on this one depends on both. Its key comes too.
pub fn split(items: &[Value], k: &str) -> Option<(Vec<Value>, String)> {
    let at = items.iter().position(|x| key(x) == k)?;
    let made = free_key(items, k);
    let mut out = items.to_vec();
    for x in &mut out {
        let mut all = deps(x);
        if all.iter().any(|d| d == k) {
            all.push(made.clone());
            x["depends_on"] = json!(all);
        }
    }
    let one = &items[at];
    let new = json!({ "key": made, "title": "", "description": "", "criteria": [], "repos": one["repos"],
        "depends_on": one["depends_on"] });
    out.insert(at + 1, new);
    Some((out, made))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(key: &str, deps: &[&str]) -> Value {
        json!({ "key": key, "title": key, "description": key, "criteria": [], "repos": [], "depends_on": deps, "x": 1 })
    }

    #[test]
    fn a_list_keeps_its_order_when_it_changes() {
        let all = [item("a", &[]), item("b", &["a"]), item("c", &["b"])];
        let phases: Vec<_> = all.iter().map(|x| phase_of(&all, key(x))).collect();
        assert_eq!(phases, [Some(1), Some(2), Some(3)]);
        assert_eq!(deps(&remove(&all, "b")[1]), ["a"]);
        // c needs b, which needs a: a and c cannot be one
        assert!(merge(&all, "a", "c").is_none());
        let mut one = all.to_vec();
        one[1]["criteria"] = json!(["C10"]);
        one[0]["criteria"] = json!(["C2"]);
        let one = merge(&one, "a", "b").unwrap();
        assert_eq!((one.len(), &one[0]["description"]), (2, &json!("b\n\na")));
        assert_eq!((&one[0]["criteria"], &one[0]["x"]), (&json!(["C2", "C10"]), &json!(1)));
        let (two, made) = split(&all, "b").unwrap();
        assert_eq!((made.as_str(), deps(&two[3])), ("b-2", vec!["b".into(), "b-2".into()]));
        assert!(has_circle(&[item("a", &["b"]), item("b", &["a"])]));
    }
}
