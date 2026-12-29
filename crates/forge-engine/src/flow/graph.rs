//! Deliveries and what each depends on: the proposed list of a split, the work units of a plan, the intents of a project.

use std::collections::{HashMap, HashSet};

use super::types::{IntentView, PlanUnit, SplitItem};

pub trait Node {
    fn key(&self) -> &str;
    fn depends_on(&self) -> &[String];
}
impl Node for SplitItem {
    fn key(&self) -> &str {
        &self.key
    }
    fn depends_on(&self) -> &[String] {
        &self.depends_on
    }
}
impl Node for PlanUnit {
    fn key(&self) -> &str {
        &self.key
    }
    fn depends_on(&self) -> &[String] {
        &self.depends_on
    }
}
impl Node for (String, Vec<String>) {
    fn key(&self) -> &str {
        &self.0
    }
    fn depends_on(&self) -> &[String] {
        &self.1
    }
}

type Deps<'a> = HashMap<&'a str, &'a [String]>;

/// The keys around a cycle (a, b, a), if there is one.
pub fn cycle_in(nodes: &[impl Node]) -> Option<Vec<String>> {
    fn visit<'a>(
        key: &'a str,
        deps: &Deps<'a>,
        clean: &mut HashSet<&'a str>,
        path: &mut Vec<&'a str>,
    ) -> Option<Vec<String>> {
        if clean.contains(key) {
            return None;
        }
        let next = *deps.get(key)?;
        if let Some(at) = path.iter().position(|k| *k == key) {
            return Some(path[at..].iter().chain([&key]).map(ToString::to_string).collect());
        }
        path.push(key);
        if let Some(found) = next.iter().find_map(|d| visit(d, deps, clean, path)) {
            return Some(found);
        }
        path.pop();
        clean.insert(key);
        None
    }
    let deps: Deps = nodes.iter().map(|n| (n.key(), n.depends_on())).collect();
    let mut clean = HashSet::new();
    nodes
        .iter()
        .find_map(|n| visit(n.key(), &deps, &mut clean, &mut Vec::new()))
}

/// The intents of a project for `cycle_in`: a parent is done when its children are, so it counts as depending on them.
pub fn relation_nodes(all: &[IntentView]) -> Vec<(String, Vec<String>)> {
    let under = |i: &IntentView| {
        let of = |c: &&IntentView| c.parent.as_ref().is_some_and(|p| p.name == i.name);
        all.iter().filter(of).map(|c| c.name.clone()).collect::<Vec<_>>()
    };
    let deps = |i: &IntentView| i.depends_on.iter().map(|d| d.name.clone()).chain(under(i)).collect();
    all.iter().map(|i| (i.name.clone(), deps(i))).collect()
}

/// 1 for what depends on nothing; otherwise one more than the highest it depends on. Those of one phase can run in
/// parallel. A dependency outside the list does not count; a cycle, which no write allows, does not hang.
pub fn phases_of(nodes: &[impl Node]) -> HashMap<String, usize> {
    fn visit<'a>(key: &'a str, deps: &Deps<'a>, above: &mut Vec<&'a str>, out: &mut HashMap<String, usize>) -> usize {
        if let Some(known) = out.get(key) {
            return *known;
        }
        let Some(next) = deps.get(key).filter(|_| !above.contains(&key)) else {
            return 0;
        };
        above.push(key);
        let phase = 1 + next.iter().map(|d| visit(d, deps, above, out)).max().unwrap_or(0);
        above.pop();
        out.insert(key.to_string(), phase);
        phase
    }
    let deps: Deps = nodes.iter().map(|n| (n.key(), n.depends_on())).collect();
    let mut out = HashMap::new();
    for n in nodes {
        visit(n.key(), &deps, &mut Vec::new(), &mut out);
    }
    out
}

/// The keys in the order to create them: by phase, and inside a phase as listed.
pub fn creation_order(items: &[impl Node]) -> Vec<String> {
    let phases = phases_of(items);
    let mut keys: Vec<String> = items.iter().map(|x| x.key().to_string()).collect();
    keys.sort_by_key(|k| phases.get(k).copied());
    keys
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(all: &[(&str, &[&str])]) -> Vec<(String, Vec<String>)> {
        let node = |(k, d): &(&str, &[&str])| (k.to_string(), d.iter().map(ToString::to_string).collect());
        all.iter().map(node).collect()
    }

    #[test]
    fn phases_order_and_cycles() {
        let items = list(&[
            ("charges", &["base"]),
            ("base", &[]),
            ("categories", &["base"]),
            ("summary", &["charges", "categories"]),
        ]);
        let phases = phases_of(&items);
        let of = |k: &str| phases[k];
        assert_eq!(
            (of("base"), of("charges"), of("categories"), of("summary")),
            (1, 2, 2, 3)
        );
        assert_eq!(creation_order(&items), ["base", "charges", "categories", "summary"]);
        assert_eq!(cycle_in(&items), None);
        let round = list(&[("a", &["b"]), ("b", &["c"]), ("c", &["a"])]);
        assert_eq!(cycle_in(&round).unwrap(), ["a", "b", "c", "a"]);
        assert_eq!(phases_of(&round).len(), 3);
    }
}
