/* The project's own files a note shows. The note links the file itself, relative to where the note is, as any markdown
   editor expects: `![](../files/refs/map%20(1).png)`, one more "../" for each folder the note is in. So a file or a note
   that moves needs its links pointed again; nothing is copied. */
import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodePath, encodePath } from "./slug.ts";

const LINK = /(\]\()((?:\.\.\/)+)files\/([^)\s]+)/g;
export const depthOf = (note: string) => note.split("/").length - 1;
/* the kept files a text links, from a note `depth` folders deep */
export function filesIn(text: string, depth: number): string[] {
  const all = [...text.matchAll(LINK)].filter((m) => m[2]!.length / 3 === depth + 1);
  return [...new Set(all.map((m) => decodePath(m[3]!)))];
}

/* the text with its links to kept files as they are for a note at `to`; `where` says where each file is now: another
   path of `files/`, or, starting with "./", one inside the notes */
export function repoint(text: string, from: number, to: number, where: (path: string) => string = (p) => p): string {
  return text.replace(LINK, (all, open: string, up: string, rest: string) => {
    if (up.length / 3 !== from + 1) return all; // not the project's files
    const old = decodePath(rest);
    const now = where(old);
    if (now === old && from === to) return all;
    return now.startsWith("./")
      ? `${open}${"../".repeat(to)}${encodePath(now.slice(2))}`
      : `${open}${"../".repeat(to + 1)}files/${encodePath(now)}`;
  });
}

/* a change of ours, not of the user: the note is not "changed last" for it. `seen`: an open page has to read it again,
   which it does when the date is another */
export function rewrite(file: string, text: string, seen = false) {
  const { atime, mtime } = statSync(file);
  writeFileSync(file, text);
  utimesSync(file, atime, seen ? new Date(mtime.getTime() + 5) : mtime);
}

export function notesUnder(root: string, prefix = "", depth = 1): string[] {
  if (depth > 8 || !existsSync(join(root, prefix))) return [];
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((d) => {
    const path = prefix ? `${prefix}/${d.name}` : d.name;
    if (d.name.startsWith(".")) return [];
    if (d.isDirectory()) return notesUnder(root, path, depth + 1);
    return d.isFile() && /\.md$/i.test(d.name) ? [path] : [];
  });
}

/* every note of the folder, its links to kept files pointed again */
export function repointAll(notesRoot: string, where: (path: string) => string) {
  for (const note of notesUnder(notesRoot)) {
    const file = join(notesRoot, note);
    const text = readFileSync(file, "utf8");
    const next = repoint(text, depthOf(note), depthOf(note), where);
    if (next !== text) rewrite(file, next, true);
  }
}
