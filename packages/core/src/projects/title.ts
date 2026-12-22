/* What stands for a task wherever its title shows. A task may have no title: then it is its description, as plain text
   on one line. Empty when there is nothing to read in it (only an image, say). */
import { plainLine } from "../profile/resume.ts";

const LABEL_MAX = 300;
export function taskLabel(task: { title: string; body: string }, max = LABEL_MAX): string {
  if (task.title) return task.title;
  let out = "";
  for (const l of task.body.split("\n")) {
    const line = plainLine(l);
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    out += out ? (/[.!?:;,]$/.test(out) ? " " : " · ") + line : line;
    if (out.length > max)
      return `${[...out]
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
  }
  return out;
}
