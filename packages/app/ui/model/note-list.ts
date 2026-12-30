/* The rules of the Notes page's list, without the screen. */

/** What the list has of a project. `failed`: whether nothing of it, or only some, could be read now. */
export type Listed<E> = { entries: E[]; order: Record<string, string[]>; failed: "all" | "some" | null };

/** What was read now, and what was already there of what could not be. `answer`: null when the whole call failed. */
export function afterReading<E extends { path: string }>(
  before: Listed<E> | undefined,
  answer: { entries: E[]; order: Record<string, string[]>; unread: string[] } | null,
): Listed<E> {
  const was = before ?? { entries: [], order: {}, failed: null };
  if (!answer) return { ...was, failed: "all" };
  const { entries, order, unread } = answer;
  if (!unread.length) return { entries, order, failed: null };
  const now = new Set(entries.map((e) => e.path));
  const whole = unread.includes("");
  const kept = was.entries.filter(
    (e) => !now.has(e.path) && (whole || unread.some((u) => e.path === u || e.path.startsWith(`${u}/`))),
  );
  return {
    entries: [...entries, ...kept],
    order: whole ? was.order : order, // it is in the folder that did not open
    failed: entries.every((e) => unread.includes(e.path)) ? "all" : "some",
  };
}

/** Where a new note or folder can go: the project in the filter, or else every one, whether it has notes or not. */
export function placesToCreate<P extends { id: string }>(scopes: P[], filter: string): P[] {
  const chosen = scopes.filter((p) => p.id === filter);
  return chosen.length ? chosen : scopes;
}

type Lists = Record<string, Listed<unknown> | undefined>;

/** Read in full, with no note and no folder. */
const isEmpty = (l: Listed<unknown> | undefined) => !!l && !l.entries.length && !l.failed;

/** Who is in the list: the project in the filter, or else those already read that are not empty, and after them the
    empty ones that `withEmpty` asks for (a drag shows them), so that the others do not move. */
export function listedProjects<P extends { id: string }>(
  scopes: P[],
  lists: Lists,
  filter: string,
  withEmpty: (id: string) => boolean = () => false,
): P[] {
  if (scopes.some((p) => p.id === filter)) return placesToCreate(scopes, filter);
  return [
    ...scopes.filter((p) => lists[p.id] && !isEmpty(lists[p.id])),
    ...scopes.filter((p) => isEmpty(lists[p.id]) && withEmpty(p.id)),
  ];
}

const EDGE = 48;

/** How fast the list scrolls during a drag, in pixels per second (up is negative): only with the pointer inside it and
    near its top or bottom, faster the nearer it is. */
export function edgeSpeed(y: number, top: number, bottom: number): number {
  if (y < top || y > bottom) return 0;
  const speed = (distance: number) => 300 + 600 * (1 - distance / EDGE);
  if (y - top < EDGE) return -speed(y - top);
  if (bottom - y < EDGE) return speed(bottom - y);
  return 0;
}

/** What the page says is empty, once it was read: the project in the filter, or everything in the area seen. */
export function emptyNotice(scopes: { id: string }[], lists: Lists, filter: string): "project" | "all" | null {
  const seen = placesToCreate(scopes, filter);
  if (!seen.length || !seen.every((p) => isEmpty(lists[p.id]))) return null;
  return seen.some((p) => p.id === filter) ? "project" : "all";
}
