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
