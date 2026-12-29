"use client";
import { ArrowRight, FileText, ListChecks, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Resume } from "@/model/answers";
/* The Home's "Where you left off": the unfinished thing last worked on, where it stopped and a button to go on with
   it, then the others. What goes in is crates/forge-engine/src/projects/resume.rs. */
import { t } from "@/model/i18n";
import { reviewing } from "@/model/intents";
import { plainLine } from "@/model/resume";
import type { useHomeData } from "./home-widgets";
import { ago, intentPath } from "./intents";
import { openNote } from "./notes";
import { isGeneral, ProjectImage } from "./projects";
import { stageName, waitKey } from "./stage-name";
import { openTask, taskName } from "./tasks";

type Home = ReturnType<typeof useHomeData>;
type Item = Resume["items"][number];

const go = (path: string) => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: path }));

const KIND_ICON = { task: <ListChecks />, note: <FileText />, intent: <Zap /> };

/* the same thing said for each kind: its name, where it stopped, what the button does */
function about(item: Item): { key: string; title: string; where: string; action: string; open: () => void } {
  if (item.kind === "task") {
    const { task, step, project } = item;
    return {
      key: `${project}/task/${task.id}`,
      title: taskName(task),
      where: step?.next
        ? t("wl.nextStep", { step: step.next })
        : t(item.category === "none" ? "tk.noStatus" : `tk.cat.${item.category}`),
      action: t("wl.do.task"),
      open: () => openTask(project, task.id),
    };
  }
  if (item.kind === "note") {
    const { note, project } = item;
    return {
      key: `${project}/note/${note.path}`,
      title: note.title,
      where: plainLine(note.snippet) || t("wl.emptyNote"),
      action: t("wl.do.note"),
      open: () => openNote(project, note.path),
    };
  }
  const { intent, project } = item;
  const { state, waitingFor } = intent.stage;
  const waits = item.standing === "waiting" && state !== "blocked" && waitingFor;
  return {
    key: `${project}/intent/${intent.ref}`,
    title: intent.title,
    where: `${stageName(intent)} · ${
      waits
        ? t(`in.waits.${waitKey(intent)}`)
        : item.standing === "ready"
          ? t("wl.ready")
          : t(reviewing(intent) ? "in.state.reviewing" : `in.state.${state}`)
    }`,
    action: waits ? t(`wl.do.${waitKey(intent)}`) : item.standing === "running" ? t("wl.do.follow") : t("wl.do.intent"),
    open: () => go(intentPath(project, intent.ref)),
  };
}

const rowCls =
  "hover:bg-muted/60 group focus-visible:ring-ring/40 -mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left outline-none transition-colors focus-visible:ring-3";

function Row({ kind, title, when, project, where, onOpen }: RowProps) {
  return (
    <li>
      <button type="button" onClick={onOpen} className={rowCls}>
        {/* what it is comes first: a task, a note or an intent */}
        <span className="bg-muted text-muted-foreground grid size-8 shrink-0 place-items-center rounded-lg [&>svg]:size-4">
          {KIND_ICON[kind]}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-3">
            <span className="group-hover:text-primary min-w-0 flex-1 truncate text-sm font-medium transition-colors">
              {title}
            </span>
            {when && <span className="text-muted-foreground shrink-0 text-xs">{when}</span>}
          </span>
          <span className="text-muted-foreground block truncate text-xs">
            {[t(`wl.kind.${kind}`), project, where].filter(Boolean).join(" · ")}
          </span>
        </span>
      </button>
    </li>
  );
}
type RowProps = {
  kind: Item["kind"];
  title: string;
  when?: string;
  project: string;
  where?: string;
  onOpen: () => void;
};

export function ContinueWidget({ home, locale }: { home: Home; locale: string }) {
  const { d, resume } = home;
  /* everything at once: what is on top must not change while the rest arrives */
  if (!d || !home.ready || !resume) return null;
  const byId = new Map(d.taskScopes.map((p) => [p.id, p]));
  /* a project of another area, while the one in view changes */
  const here = (x: { project: string }) => byId.has(x.project);
  const items = resume.items.filter(here);
  const next = resume.next.filter(here);
  const inMotion = d.taskScopes.some((p) => isGeneral(p.id) || p.status === "active" || p.status === "waiting");
  const [last, ...others] = items;
  if (!last && !next.length)
    return <p className="text-muted-foreground text-sm">{t(inMotion ? "wl.empty" : "hw.noActive")}</p>;

  const main = last && about(last);
  const project = last && byId.get(last.project)!;
  const step = last?.kind === "task" ? last.step : null;
  const side = others.length > 0 || next.length > 0;
  return (
    <div className={cn("space-y-4", side && "@3xl:grid @3xl:grid-cols-2 @3xl:gap-8 @3xl:space-y-0")}>
      {main ? (
        <div className="pb-1">
          <div className="text-muted-foreground flex items-center gap-2 text-xs">
            <ProjectImage p={project!} className="size-6 shrink-0 rounded-md text-[0.6rem]" />
            <span className="min-w-0 truncate">
              {t(`wl.kind.${last.kind}`)} · <span className="text-foreground font-medium">{project!.name}</span> ·{" "}
              {ago(new Date(last.at).toISOString(), locale)}
            </span>
          </div>
          <h3 className="mt-3 line-clamp-2 text-lg leading-snug font-semibold text-balance break-words">
            {main.title}
          </h3>
          <p className="text-muted-foreground mt-1.5 flex gap-2 text-sm [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0">
            {KIND_ICON[last.kind]}
            <span className="line-clamp-2 min-w-0 break-words">{main.where}</span>
          </p>
          {step && (
            <div className="mt-3 flex items-center gap-3">
              <span aria-hidden className="bg-muted h-1.5 max-w-56 flex-1 overflow-hidden rounded-full">
                <span
                  className="bg-primary block h-full rounded-full"
                  style={{ width: `${(step.done / step.total) * 100}%` }}
                />
              </span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {t("wl.steps", { done: step.done, total: step.total })}
              </span>
            </div>
          )}
          <Button size="sm" onClick={main.open} className="mt-4 max-w-full">
            <span className="truncate">{main.action}</span>
            <ArrowRight />
          </Button>
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">{t("wl.nothingOpen")}</p>
      )}
      {side && (
        <div className={cn("space-y-3", main && "border-t pt-3 @3xl:border-t-0 @3xl:border-l @3xl:pt-0 @3xl:pl-8")}>
          {others.length > 0 && (
            <ul>
              {others.map((item) => {
                const a = about(item);
                return (
                  <Row
                    key={a.key}
                    kind={item.kind}
                    title={a.title}
                    when={ago(new Date(item.at).toISOString(), locale)}
                    project={byId.get(item.project)!.name}
                    where={a.where}
                    onOpen={a.open}
                  />
                );
              })}
            </ul>
          )}
          {next.length > 0 && (
            <section>
              <h3 className="py-1 text-sm font-semibold">{t("wl.next")}</h3>
              <ul>
                {next.map(({ project: id, task }) => (
                  <Row
                    key={task.id}
                    kind="task"
                    title={taskName(task)}
                    project={byId.get(id)!.name}
                    onOpen={() => openTask(id, task.id)}
                  />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
