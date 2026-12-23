/* "Ideias do mapa" → "ideias-do-mapa", cut between words: how Forge calls the files it names itself (also on the page) */
export function slugOf(text: string, max = 60): string {
  const slug = text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= max) return slug;
  return slug
    .slice(0, max + 1)
    .replace(/-[^-]*$/, "")
    .slice(0, max);
}

/* a path as it goes in a markdown link: spaces and parentheses would end it */
export const encodePath = (path: string) =>
  path
    .split("/")
    .map((p) => encodeURIComponent(p).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")))
    .join("/");
export const decodePath = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path; // written by hand
  }
};
