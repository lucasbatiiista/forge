/* Deliveries and what each depends on: the proposed list of a split, and the intents of a project. No node imports: the
   page edits the list with these too. */
type Node = { key: string; depends_on: readonly string[] };

/* the keys around a cycle (a, b, a), or null */
export function cycleIn(nodes: readonly Node[]): string[] | null {
  const deps = new Map(nodes.map((n) => [n.key, n.depends_on]));
  const clean = new Set<string>();
  const path: string[] = [];
  const visit = (key: string): string[] | null => {
    if (clean.has(key) || !deps.has(key)) return null;
    const at = path.indexOf(key);
    if (at >= 0) return [...path.slice(at), key];
    path.push(key);
    for (const d of deps.get(key)!) {
      const found = visit(d);
      if (found) return found;
    }
    path.pop();
    clean.add(key);
    return null;
  };
  for (const n of nodes) {
    const found = visit(n.key);
    if (found) return found;
  }
  return null;
}

type Related = { ref: string; dependsOn: readonly { ref: string }[]; parent: { ref: string } | null };

/* the intents of a project for `cycleIn`: a parent is done when its children are, so it counts as depending on them */
export const relationNodes = (all: readonly Related[]): Node[] =>
  all.map((i) => ({
    key: i.ref,
    depends_on: [...i.dependsOn.map((d) => d.ref), ...all.filter((c) => c.parent?.ref === i.ref).map((c) => c.ref)],
  }));

/* 1 for what depends on nothing; otherwise one more than the highest it depends on (S48). Those of one phase can run in
   parallel. A dependency outside the list does not count; a cycle, which no write allows, does not hang. */
export function phasesOf(nodes: readonly Node[]): Map<string, number> {
  const deps = new Map(nodes.map((n) => [n.key, n.depends_on]));
  const out = new Map<string, number>();
  const visit = (key: string, above: readonly string[]): number => {
    const known = out.get(key);
    if (known) return known;
    if (above.includes(key)) return 0;
    const inside = deps.get(key)!.filter((d) => deps.has(d));
    const phase = 1 + Math.max(0, ...inside.map((d) => visit(d, [...above, key])));
    out.set(key, phase);
    return phase;
  };
  for (const n of nodes) visit(n.key, []);
  return out;
}

/* the order to create them in: by phase, and inside a phase as listed */
export function creationOrder<T extends Node>(items: readonly T[]): T[] {
  const phase = phasesOf(items);
  return [...items].sort((a, b) => phase.get(a.key)! - phase.get(b.key)!);
}

/* without one item; what depended on it now depends on what it depended on */
export function removeItem<T extends Node>(items: readonly T[], key: string): T[] {
  const gone = items.find((x) => x.key === key);
  if (!gone) return [...items];
  return items
    .filter((x) => x.key !== key)
    .map((x) =>
      x.depends_on.includes(key)
        ? {
            ...x,
            depends_on: [...new Set(x.depends_on.flatMap((d) => (d === key ? gone.depends_on : [d])))].filter(
              (d) => d !== x.key,
            ),
          }
        : x,
    );
}

/* `from` goes into `into`, which keeps its title; null when the result would depend on itself through a third one */
export function mergeItems<T extends Node & { description: string }>(
  items: readonly T[],
  from: string,
  into: string,
): T[] | null {
  const a = items.find((x) => x.key === from);
  const b = items.find((x) => x.key === into);
  if (!a || !b || from === into) return null;
  const merged = items
    .filter((x) => x.key !== from)
    .map((x) =>
      x.key === into
        ? {
            ...x,
            description: [b.description, a.description].filter((d) => d.trim()).join("\n\n"),
            depends_on: [...new Set([...b.depends_on, ...a.depends_on])].filter((d) => d !== from && d !== into),
          }
        : { ...x, depends_on: [...new Set(x.depends_on.map((d) => (d === from ? into : d)))] },
    );
  return cycleIn(merged) ? null : merged;
}
