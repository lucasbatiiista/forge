/* What the live updates watch of a project's intents (Spec S42). Only file dates, no parsing: it runs every second.
   Kept apart from intents.ts so the Home can import it without a cycle. */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const FILES = ["intent.yaml", "interview.yaml", "prd.md", "spec.md", "reviews.yaml"];

export function intentsSignature(projectDir: string): string {
  const dir = join(projectDir, "work");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return "";
  }
  const parts: string[] = [];
  for (const name of names.sort()) {
    for (const f of FILES) {
      const st = statSync(join(dir, name, f), { throwIfNoEntry: false });
      if (st) parts.push(`${name}/${f}:${st.mtimeMs}:${st.size}`);
    }
    /* each write replaces a unit's file, which changes the folder's date */
    const units = statSync(join(dir, name, "units"), { throwIfNoEntry: false });
    if (units) parts.push(`${name}/units:${units.mtimeMs}`);
  }
  return parts.join(",");
}
