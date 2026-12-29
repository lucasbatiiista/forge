/* Where the requirements of a project's intents go, when in one of its repos (S22). Pure: the page uses it too. */

/* one of the project's repos, by key, and the folder of each intent in it */
export type Documents = { repo: string; path: string };
export const DOCUMENTS_PATH = "docs/intents/{id}-{slug}";

export const fillPath = (path: string, id: string, slug: string) =>
  path.replaceAll("{id}", id).replaceAll("{slug}", slug);

/* the project's only repo, or the one for documents when there are several */
export function suggestedRepo<T extends { name: string; key?: string }>(repos: T[]): T | null {
  if (repos.length === 1) return repos[0]!;
  return (
    repos.find((r) => [r.name, r.key ?? ""].some((n) => /(^|[-_./])(docs?|documentation|documentacao)$/i.test(n))) ??
    null
  );
}
