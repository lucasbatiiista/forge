import { t } from "@forge/shared";
import { ArrowRight, Zap } from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { IntentView } from "../src/flow/types.ts";
import { navTo } from "./crumbs";
import { intentPath, NewIntent, StateBadge, useLive } from "./intents";
import { stageName } from "./stage-name";
import { taskName } from "./tasks";

/* Starting an intent from a task, wherever tasks are: the board, the lists and the task itself. The dialog is the one
   of "New intent", with the task already chosen. */

export type FromTask = { project: string; id: string; title: string };
type Known = {
  project?: string;
  of: (project: string, task: string) => IntentView | undefined;
  start: (x: FromTask) => void;
};
const Tasks = createContext<Known | null>(null);

/* around a list of tasks: one project's, or without `project` those of the area in view */
export function TaskIntents({
  project,
  tick,
  locale,
  children,
}: {
  project?: string;
  tick: unknown;
  locale: string;
  children: ReactNode;
}) {
  const url = !project ? "/api/home/intents" : project.startsWith("_") ? null : `/api/projects/${project}/intents`;
  const { data } = useLive<IntentView[]>(url, tick);
  const [from, setFrom] = useState<FromTask | null>(null);
  const of = (p: string, task: string) =>
    data?.find(
      (i) =>
        i.project === p && i.status === "active" && !i.invalid && i.origin.kind === "task" && i.origin.task === task,
    );
  const start = (x: FromTask) => (x.project.startsWith("_") ? void toast.info(t("in.looseTask")) : setFrom(x));
  return (
    <Tasks.Provider value={{ project, of, start }}>
      {children}
      <NewIntent
        open={!!from}
        projectId={from?.project}
        task={from ?? undefined}
        locale={locale}
        onClose={() => setFrom(null)}
      />
    </Tasks.Provider>
  );
}

/* a task's active intent, and what its action does: open it, or start one */
export function useTaskIntent(task: { id: string; title: string; body: string }, project?: string) {
  const known = useContext(Tasks);
  const id = project ?? known?.project;
  if (!known || !id) return null;
  const intent = known.of(id, task.id);
  return {
    intent,
    label: intent ? t("in.openIntent", { id: intent.id }) : t("in.startIntent"),
    run: () =>
      intent ? navTo(intentPath(id, intent.ref)) : known.start({ project: id, id: task.id, title: taskName(task) }),
  };
}

/* on a line or a card: the bolt that starts one, or the number of the one there is */
export function TaskBolt({
  task,
  project,
  done,
  className,
}: {
  task: { id: string; title: string; body: string };
  project?: string;
  done?: boolean;
  className?: string;
}) {
  const x = useTaskIntent(task, project);
  if (!x) return null;
  /* what is done starts nothing by itself; its menu and its page still can */
  if (done && !x.intent) return <span aria-hidden className={cn("size-6 shrink-0", className)} />;
  const label = x.intent ? `${x.label} · ${stageName(x.intent)}` : x.label;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        x.run();
      }}
      className={cn(
        "focus-visible:ring-ring/40 inline-flex h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md text-xs tabular-nums outline-none transition-colors focus-visible:ring-2 [&>svg]:size-3.5",
        x.intent
          ? "bg-primary/10 text-primary hover:bg-primary/20 px-1.5 font-mono"
          : "text-muted-foreground hover:bg-primary/10 hover:text-primary",
        className,
      )}
    >
      <Zap />
      {x.intent?.id}
    </button>
  );
}

function Action({ task, done }: { task: { id: string; title: string; body: string }; done: boolean }) {
  const x = useTaskIntent(task);
  if (!x) return null;
  if (x.intent)
    return (
      <span className="flex items-center gap-2">
        <StateBadge intent={x.intent} />
        <Button size="sm" variant="outline" onClick={x.run}>
          {x.label}
          <ArrowRight />
        </Button>
      </span>
    );
  return (
    <Button size="sm" variant={done ? "outline" : "default"} onClick={x.run}>
      <Zap />
      {x.label}
    </Button>
  );
}

/* on top of a task */
export const TaskIntentAction = ({
  project,
  tick,
  locale,
  ...of
}: {
  project: string;
  tick: unknown;
  locale: string;
  task: { id: string; title: string; body: string };
  done: boolean;
}) => (
  <TaskIntents project={project} tick={tick} locale={locale}>
    <Action {...of} />
  </TaskIntents>
);
