/* The Home's grid flows like text: widgets go left to right and then down, in the user's order, and the others make room
   around the one being dragged. A widget is never pulled back before the ones it comes after, or a small one dragged
   down would always return to the space it left. */

export type Cell = { i: string; x: number; y: number; w: number; h: number };

const overlaps = (a: Omit<Cell, "i">, b: Cell) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const reading = (a: Omit<Cell, "i">, b: Omit<Cell, "i">) => a.y - b.y || a.x - b.x;

/* in the order given, each in the first place it fits after the one before it */
function placed<T extends Cell>(cells: readonly T[], cols: number): T[] {
  const out: T[] = [];
  for (const c of cells) {
    const w = Math.min(c.w, cols);
    let { x, y } = out.at(-1) ?? { x: 0, y: 0 };
    while (x + w > cols || out.some((o) => overlaps({ x, y, w, h: c.h }, o))) {
      if (x + w >= cols) [x, y] = [0, y + 1];
      else x++;
    }
    out.push({ ...c, x, y, w });
  }
  return out;
}

/* each one straight up, as far as it goes */
function lifted<T extends Cell>(cells: readonly T[]): T[] {
  const out: T[] = [];
  for (const c of [...cells].sort(reading)) {
    let y = c.y;
    while (y > 0 && !out.some((o) => overlaps({ ...c, y: y - 1 }, o))) y--;
    out.push({ ...c, y });
  }
  return out.sort(reading);
}

const same = (a: readonly Cell[], b: readonly Cell[]) =>
  a.every((c, n) => c.i === b[n]!.i && c.x === b[n]!.x && c.y === b[n]!.y);

/* One that goes up can read before others now: again until nothing moves, so what already flows is left as it is. */
function settled<T extends Cell>(cells: readonly T[], cols: number): T[] {
  let now = lifted(placed(cells, cols));
  for (let n = 0; n < 40; n++) {
    const next = lifted(placed(now, cols));
    if (same(next, now)) break;
    now = next;
  }
  return now;
}

/* every turn the widget could take among the others, and the one whose place is the best */
function inTurn<T extends Cell>(rest: T[], it: T, cols: number, better: (a: Cell, b: Cell) => boolean): T[] {
  let best: { next: T[]; at: T } | null = null;
  for (let n = 0; n <= rest.length; n++) {
    const next = settled([...rest.slice(0, n), it, ...rest.slice(n)], cols);
    const at = next.find((c) => c.i === it.i)!;
    if (!best || better(at, best.at)) best = { next, at };
  }
  return best!.next;
}

/* `dragged`: the widget being dragged, at the place the pointer has it. It takes the turn that puts it nearest to there. */
export function flowed<T extends Cell>(cells: readonly T[], cols: number, dragged?: string): T[] {
  const it = cells.find((c) => c.i === dragged);
  const rest = cells.filter((c) => c !== it).sort(reading);
  if (!it) return settled(rest, cols);
  if (it.y >= Math.max(0, ...rest.map((c) => c.y + c.h))) return settled([...rest, it], cols); // below all of them
  /* a column is about twice as wide as a row is tall */
  const far = (c: Cell) => Math.hypot((c.x - it.x) * 2, c.y - it.y);
  return inTurn(rest, it, cols, (a, b) => far(a) < far(b));
}

/* A new widget takes the first empty space it fits, without moving the others; with none, it goes after them. */
export function added<T extends Cell>(cells: readonly T[], it: T, cols: number): T[] {
  const now = flowed(cells, cols);
  const bottom = Math.max(0, ...now.map((c) => c.y + c.h));
  for (let y = 0; y < bottom; y++)
    for (let x = 0; x + it.w <= cols; x++) {
      if (now.some((c) => overlaps({ ...it, x, y }, c))) continue;
      const next = settled([...now, { ...it, x, y }].sort(reading), cols);
      if (now.every((c) => next.some((n) => n.i === c.i && n.x === c.x && n.y === c.y))) return next;
    }
  return settled([...now, it], cols);
}
