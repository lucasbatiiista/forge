/* The rules of the Notes page's list, without the screen. */

/** Where a new note or folder can go: the project in the filter, or else every one, whether it has notes or not. */
export function placesToCreate<P extends { id: string }>(scopes: P[], filter: string): P[] {
  const chosen = scopes.filter((p) => p.id === filter);
  return chosen.length ? chosen : scopes;
}
