/* A canceled intent can be deleted: it leaves the lists and the activity (activity.ts skips what is said of an intent
   that is not there). It is kept in this machine's trash, so an Undo brings it back whole, with its conversation. */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { checkProject, folderOf, getIntent, listIntents, trashedIntents, workDir } from "./intents.ts";
import { withLock } from "./lock.ts";
import { isClosed } from "./types.ts";
import { isBuilding } from "./units.ts";

/* what is of the intent on this machine only */
const LOCAL = ["agents", "reviews", "build"];
const localOf = (home: string, kind: string, project: string) => join(home, "local", kind, project);
const isOf = (file: string, ref: string) => file.startsWith(`${ref}.`);

function move(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
}

/* a divided intent takes along the canceled ones that came from it; `refs`: all that went */
export function deleteIntent(home: string, project: string, ref: unknown): { trash: string; refs: string[] } {
  const folder = folderOf(home, project, ref);
  return withLock(home, `${project}.intents`, () => {
    const it = getIntent(home, project, folder);
    if (it.status !== "canceled" && !isClosed(it))
      throw new ProjectError("invalid", "only a canceled or a done intent can be deleted");
    const under = listIntents(home, project).filter((c) => c.parent?.ref === folder);
    const going = under.find((c) => c.status !== "canceled");
    if (going) throw new ProjectError("invalid", `intent ${going.id} came from it and is not canceled`);
    if (isBuilding(home, project, folder))
      throw new ProjectError("invalid", "agents are still stopping on this intent; try again in a moment");
    const refs = [folder, ...under.map((c) => c.ref)];
    const trash = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const root = join(trashedIntents(home, project), trash);
    for (const r of refs) {
      move(join(workDir(home, project), r), join(root, "work", r));
      for (const kind of LOCAL) {
        const dir = localOf(home, kind, project);
        if (!existsSync(dir)) continue;
        for (const f of readdirSync(dir)) if (isOf(f, r)) move(join(dir, f), join(root, kind, f));
      }
    }
    return { trash, refs };
  });
}

export function restoreIntent(home: string, project: string, trash: unknown): { refs: string[] } {
  checkProject(home, project);
  if (typeof trash !== "string" || !/^[a-z0-9]{6,20}$/.test(trash))
    throw new ProjectError("invalid", "nothing to restore");
  return withLock(home, `${project}.intents`, () => {
    const root = join(trashedIntents(home, project), trash);
    if (!existsSync(join(root, "work"))) throw new ProjectError("not-found", "nothing to restore");
    const refs = readdirSync(join(root, "work"));
    if (refs.some((r) => existsSync(join(workDir(home, project), r))))
      throw new ProjectError("exists", "an intent with this name is there again");
    for (const r of refs) move(join(root, "work", r), join(workDir(home, project), r));
    for (const kind of LOCAL) {
      const dir = join(root, kind);
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) move(join(dir, f), join(localOf(home, kind, project), f));
    }
    rmSync(root, { recursive: true, force: true }); // empty by now
    return { refs };
  });
}
