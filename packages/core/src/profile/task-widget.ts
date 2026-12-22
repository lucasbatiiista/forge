/* The Home's Tasks widget: what the user chose to see (config.toml [ui.tasks_widget], synced), and the tasks of every
   project filtered, sorted and grouped by it. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeTomlSection } from "./profile.ts";
import { cleanTaskWidget, TASK_WIDGET, type TaskWidget } from "./task-groups.ts";

const HEADER = "ui.tasks_widget";

export function readTaskWidget(home: string): TaskWidget {
  const file = join(home, "config.toml");
  if (!existsSync(file)) return TASK_WIDGET;
  try {
    const t = Bun.TOML.parse(readFileSync(file, "utf8")) as { ui?: { tasks_widget?: unknown } };
    return cleanTaskWidget(t.ui?.tasks_widget);
  } catch {
    return TASK_WIDGET;
  }
}

export function writeTaskWidget(home: string, input: unknown): TaskWidget {
  const w = cleanTaskWidget(input);
  const body = Object.entries(w).map(([k, v]) => `${k} = ${JSON.stringify(v)}`);
  writeTomlSection(join(home, "config.toml"), HEADER, body.join("\n"));
  return w;
}
