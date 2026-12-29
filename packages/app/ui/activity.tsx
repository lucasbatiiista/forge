/* The activity log on screen (src/projects/activity.ts): fetching it live and turning each event into a line.
   Events from before the log existed are still derived from the files' dates by the callers, only older than `since`. */

import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CalendarClock,
  Check,
  CheckCircle2,
  FilePlus,
  FilePlus2,
  FileText,
  FolderGit2,
  FolderInput,
  FolderPlus,
  Hammer,
  Hourglass,
  ImageIcon,
  Lightbulb,
  Link2,
  ListChecks,
  type LucideIcon,
  MessageCircleQuestion,
  MessageSquare,
  MessageSquareWarning,
  MessagesSquare,
  Pencil,
  Plus,
  RotateCcw,
  ScanSearch,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Split,
  Tag,
  Trash2,
  Zap,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { call } from "@/lib/engine";
import type { Actions } from "@/model/actions";
import { t } from "@/model/i18n";
import { navTo } from "./crumbs";
import { fileUrl } from "./files";
import { MadeBy } from "./made-by";
import { noteUrl, openNote } from "./notes";
import { type Column, colName, isDone, openTask, taskPath } from "./tasks";

export type ActivityEvent = {
  at: string;
  machine: string;
  by?: string; // the agent that did it
  kind: string;
  scope: string;
  ref?: {
    task?: string;
    title?: string;
    path?: string;
    project?: string;
    way?: "to" | "from";
    intent?: string;
    doc?: "spec" | "plan" | "diagnosis" | "mini";
    via?: string;
    unit?: string; // the title of a work unit
  };
  from?: string | null;
  to?: string | null;
  fields?: string[];
  n?: number;
};
export type ActivityData = { events: ActivityEvent[]; since: string | null | Record<string, string> };

/* fetched on mount and again on each live update ("forge:home" fires when any log file changes) */
export function useActivity<K extends "project.activity" | "home.activity">(action: K, input: Actions[K]["input"]) {
  const [data, setData] = useState<Actions[K]["gives"] | null>(null);
  const key = JSON.stringify(input);
  useEffect(() => {
    let alive = true;
    const load = () =>
      call(action, JSON.parse(key) as Actions[K]["input"])
        .then((d) => alive && setData(d))
        .catch(() => {});
    void load();
    window.addEventListener("forge:home", load);
    return () => {
      alive = false;
      window.removeEventListener("forge:home", load);
    };
  }, [action, key]);
  return data;
}

export type ActivityCtx = {
  columns?: Column[]; // the event's scope's statuses, for names
  taskExists?: (id: string) => boolean; // link only what is still there
  noteExists?: (path: string) => boolean;
  projectName?: (id: string) => string;
  areaName?: (id: string) => string;
  own?: boolean; // on the intent's own page: its title is not said again
  plain?: boolean; // no links inside the line (the row itself is a button)
};

const noteName = (path: string) => path.split("/").at(-1)!.replace(/\.md$/i, "");
const linkCls = "hover:text-primary font-medium underline-offset-2 hover:underline";

function Q({ children }: { children: ReactNode }) {
  return <>&ldquo;{children}&rdquo;</>;
}

function TaskRef({ scope, id, title, live }: { scope: string; id?: string; title?: string; live: boolean }) {
  const label = title || t("act.aTask");
  if (!id || !live) return <b className="font-medium">{label}</b>;
  return (
    <a
      href={taskPath(scope, id)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        e.stopPropagation();
        openTask(scope, id);
      }}
      className={linkCls}
    >
      {label}
    </a>
  );
}

function NoteRef({ scope, path, title, live }: { scope: string; path: string; title?: string; live: boolean }) {
  const label = title || noteName(path);
  if (!live) return <b className="font-medium">{label}</b>;
  return (
    <a
      href={noteUrl(scope, path)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        e.stopPropagation();
        openNote(scope, path);
      }}
      className={linkCls}
    >
      {label}
    </a>
  );
}

function FileRef({ scope, path, live }: { scope: string; path: string; live: boolean }) {
  const name = path.split("/").at(-1);
  if (!live) return <b className="font-medium">{name}</b>;
  return (
    <a
      href={fileUrl(scope, path)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        e.stopPropagation();
        navTo(fileUrl(scope, path));
      }}
      className={linkCls}
    >
      {name}
    </a>
  );
}

const FIELD_KEYS: Record<string, string> = {
  title: "act.f.title",
  body: "act.f.body",
  priority: "act.f.priority",
  due: "act.f.due",
  labels: "act.f.labels",
  description: "act.f.description",
  repos: "act.f.repos",
  folder: "act.f.folder",
  sync: "act.f.sync",
  documents: "act.f.documents",
};
const fieldList = (fields?: string[]) =>
  fields?.length ? ` (${fields.map((f) => (FIELD_KEYS[f] ? t(FIELD_KEYS[f]!) : f)).join(", ")})` : "";

type Line = { icon: ReactNode; text: ReactNode; open?: () => void };

/* one event as an icon and a line; `open` is where a click on the whole row goes, when it has a living target. What an
   agent did says which; the intent's own page says it under the line, for every event. */
export function describe(ev: ActivityEvent, ctx: ActivityCtx = {}): Line {
  const line = lineOf(ev, ctx);
  if (!ev.by || ctx.own) return line;
  return {
    ...line,
    text: (
      <>
        {line.text} <MadeBy by={ev.by} did named className="text-xs whitespace-nowrap [&>svg]:size-3" />
      </>
    ),
  };
}

function lineOf(ev: ActivityEvent, ctx: ActivityCtx): Line {
  const r = ev.ref ?? {};
  const icon = (I: LucideIcon, cls?: string) => <I className={cls} />;
  /* a description saves by itself while it is written: how many times says nothing */
  const typed = ev.kind === "task.edited" && ev.fields?.length === 1 && ev.fields[0] === "body";
  const times =
    ev.n && ev.n > 1 && !typed ? <span className="text-muted-foreground"> · {t("act.times", { n: ev.n })}</span> : null;
  const col = (id?: string | null) => {
    if (!id) return t("act.noStatus");
    const c = ctx.columns?.find((k) => k.id === id);
    return c ? colName(c) : id;
  };
  const taskLive = !!r.task && (ctx.taskExists ? ctx.taskExists(r.task) : true);
  const task = (
    <TaskRef scope={ev.scope} id={r.task} title={r.title} live={!ctx.plain && taskLive && ev.kind !== "task.deleted"} />
  );
  const openT = taskLive && ev.kind !== "task.deleted" && r.task ? () => openTask(ev.scope, r.task!) : undefined;
  const path = r.path ?? "";
  const noteGone = ev.kind.endsWith(".deleted") || (r.way === "to" && ev.kind.endsWith(".moved"));
  const noteLive = ev.kind.startsWith("note.") && !noteGone && (ctx.noteExists ? ctx.noteExists(path) : true);
  const note = <NoteRef scope={ev.scope} path={path} title={r.title} live={!ctx.plain && noteLive} />;
  const openN = noteLive ? () => openNote(ev.scope, path) : undefined;
  const folder = <b className="font-medium">{noteName(path)}</b>;
  const proj = (id?: string) => <b className="font-medium">{id ? (ctx.projectName?.(id) ?? id) : ""}</b>;

  switch (ev.kind) {
    case "task.created":
      return {
        icon: icon(Plus),
        text: (
          <>
            {t("act.taskCreated")} <Q>{task}</Q>
          </>
        ),
        open: openT,
      };
    case "task.edited":
      return {
        icon: icon(Pencil),
        text: (
          <>
            {t("act.taskEdited")} <Q>{task}</Q>
            <span className="text-muted-foreground">{fieldList(ev.fields)}</span>
            {times}
          </>
        ),
        open: openT,
      };
    case "task.status": {
      const done = ctx.columns?.find((k) => k.id === ev.to);
      return {
        icon: done && isDone(done) ? icon(CheckCircle2, "text-success") : icon(ArrowRight),
        text: (
          <>
            {t("act.taskMoved")} <Q>{task}</Q>{" "}
            <span className="text-muted-foreground">
              {col(ev.from)} → {col(ev.to)}
            </span>
          </>
        ),
        open: openT,
      };
    }
    case "task.deleted":
      return {
        icon: icon(Trash2, "text-destructive"),
        text: (
          <>
            {t("act.taskDeleted")} <Q>{task}</Q>
          </>
        ),
      };
    case "task.restored":
      return {
        icon: icon(RotateCcw),
        text: (
          <>
            {t("act.taskRestored")} <Q>{task}</Q>
          </>
        ),
        open: openT,
      };
    case "comment.added":
    case "comment.edited":
    case "comment.deleted":
    case "comment.restored":
      return {
        icon: ev.kind === "comment.deleted" ? icon(Trash2, "text-destructive") : icon(MessageSquare),
        text: (
          <>
            {t(`act.${ev.kind.replace(".", "_")}`)} <Q>{task}</Q>
            {times}
          </>
        ),
        open: openT,
      };
    case "file.added":
    case "file.renamed":
    case "file.moved":
    case "file.deleted":
    case "file.restored": {
      const live = ev.kind !== "file.deleted";
      const file = <FileRef scope={ev.scope} path={path} live={live && !ctx.plain} />;
      const dir = path.split("/").slice(0, -1).join("/");
      const many = ev.kind === "file.added" && (ev.n ?? 1) > 1;
      if (ev.kind === "file.moved" && r.project)
        return {
          icon: icon(FolderInput),
          text: (
            <>
              {t(r.way === "to" ? "act.fileSent" : "act.fileGot")}{" "}
              <Q>
                <FileRef scope={ev.scope} path={path} live={r.way !== "to" && !ctx.plain} />
              </Q>{" "}
              {t(r.way === "to" ? "act.toProject" : "act.fromProject")} {proj(r.project)}
            </>
          ),
          open: r.way === "to" ? undefined : () => navTo(fileUrl(ev.scope, path)),
        };
      return {
        icon: {
          "file.added": icon(FilePlus2),
          "file.renamed": icon(Pencil),
          "file.moved": icon(FolderInput),
          "file.deleted": icon(Trash2, "text-destructive"),
          "file.restored": icon(RotateCcw),
        }[ev.kind],
        text: many ? (
          t("act.filesAdded", { n: ev.n!, folder: dir || t("fl.tab") })
        ) : (
          <>
            {t(`act.${ev.kind.replace(".", "_")}`)} <Q>{file}</Q>
            {ev.kind === "file.moved" && <span className="text-muted-foreground"> → {dir || t("act.topLevel")}</span>}
          </>
        ),
        open: live ? () => navTo(fileUrl(ev.scope, many ? dir : path)) : undefined,
      };
    }
    case "note.created":
      return {
        icon: icon(FilePlus),
        text: (
          <>
            {t("act.noteCreated")} <Q>{note}</Q>
          </>
        ),
        open: openN,
      };
    case "note.edited":
      return {
        icon: icon(FileText),
        text: (
          <>
            {t("act.noteEdited")} <Q>{note}</Q>
            {times}
          </>
        ),
        open: openN,
      };
    case "note.renamed":
    case "folder.renamed":
      return {
        icon: icon(Pencil),
        text: (
          <>
            {t(ev.kind === "note.renamed" ? "act.noteRenamed" : "act.folderRenamed")}{" "}
            <Q>
              <b className="font-medium">{r.title ? ev.from : noteName(ev.from ?? "")}</b>
            </Q>{" "}
            → <Q>{ev.kind === "note.renamed" ? note : folder}</Q>
          </>
        ),
        open: openN,
      };
    case "note.moved":
    case "folder.moved": {
      const what = ev.kind === "note.moved" ? note : folder;
      const isNote = ev.kind === "note.moved";
      if (r.project)
        return {
          icon: icon(FolderInput),
          text: (
            <>
              {t(
                r.way === "to"
                  ? isNote
                    ? "act.noteSent"
                    : "act.folderSent"
                  : isNote
                    ? "act.noteGot"
                    : "act.folderGot",
              )}{" "}
              <Q>{what}</Q> {t(r.way === "to" ? "act.toProject" : "act.fromProject")} {proj(r.project)}
            </>
          ),
          open: openN,
        };
      const dir = (ev.to ?? "").split("/").slice(0, -1).join("/");
      return {
        icon: icon(FolderInput),
        text: (
          <>
            {t(isNote ? "act.noteMoved" : "act.folderMoved")} <Q>{what}</Q>{" "}
            <span className="text-muted-foreground">→ {dir || t("act.topLevel")}</span>
          </>
        ),
        open: openN,
      };
    }
    case "note.deleted":
      return {
        icon: icon(Trash2, "text-destructive"),
        text: (
          <>
            {t("act.noteDeleted")} <Q>{note}</Q>
          </>
        ),
      };
    case "note.restored":
      return {
        icon: icon(RotateCcw),
        text: (
          <>
            {t("act.noteRestored")} <Q>{note}</Q>
          </>
        ),
        open: openN,
      };
    case "folder.created":
      return {
        icon: icon(FolderPlus),
        text: (
          <>
            {t("act.folderCreated")} <Q>{folder}</Q>
          </>
        ),
      };
    case "folder.deleted":
      return {
        icon: icon(Trash2, "text-destructive"),
        text: (
          <>
            {t("act.folderDeleted")} <Q>{folder}</Q>
          </>
        ),
      };
    case "folder.restored":
      return {
        icon: icon(RotateCcw),
        text: (
          <>
            {t("act.folderRestored")} <Q>{folder}</Q>
          </>
        ),
      };
    case "project.created":
      return { icon: icon(Plus), text: t("act.projectCreated") };
    case "project.renamed":
      return {
        icon: icon(Pencil),
        text: (
          <>
            {t("act.projectId")}{" "}
            <span className="text-muted-foreground">
              {ev.from} → {ev.to}
            </span>
          </>
        ),
      };
    case "project.name":
      return {
        icon: icon(Pencil),
        text: (
          <>
            {t("act.projectName")}{" "}
            <Q>
              <b className="font-medium">{ev.to}</b>
            </Q>
          </>
        ),
      };
    case "project.status":
      return {
        icon: icon(Tag),
        text: (
          <>
            {t("act.projectStatus")}{" "}
            <span className="text-muted-foreground">
              {ev.from ? t(`prj.st.${ev.from}`) : "—"} → {ev.to ? t(`prj.st.${ev.to}`) : "—"}
            </span>
          </>
        ),
      };
    case "project.deadline":
      return {
        icon: icon(CalendarClock),
        text: ev.to ? t("act.deadlineSet", { date: ev.to }) : t("act.deadlineRemoved"),
      };
    case "project.waiting":
      return { icon: icon(Hourglass), text: t("act.waiting", { who: ev.to ?? "" }) };
    case "project.summary":
      return { icon: icon(Sparkles, "text-primary"), text: t("act.summary") };
    case "project.settings":
      return {
        icon: icon(Settings2),
        text: (
          <>
            {t("act.settings")}
            <span className="text-muted-foreground">{fieldList(ev.fields)}</span>
          </>
        ),
      };
    case "project.image":
      return { icon: icon(ImageIcon), text: t(ev.to === "removed" ? "act.imageRemoved" : "act.imageSet") };
    case "project.area":
      return {
        icon: icon(FolderInput),
        text: (
          <>
            {t("act.area")} <b className="font-medium">{ev.to ? (ctx.areaName?.(ev.to) ?? ev.to) : ""}</b>
          </>
        ),
      };
    case "intent.created":
    case "intent.canceled":
    case "intent.reopened":
    case "intent.proposed":
    case "intent.profile":
    case "intent.dividing":
    case "intent.kept_one":
    case "intent.asked":
    case "intent.answered":
    case "intent.commented":
    case "intent.facts":
    case "intent.interviewed":
    case "intent.level":
    case "intent.submitted":
    case "intent.reviewed":
    case "intent.approved":
    case "intent.changes":
    case "intent.split_proposed":
    case "intent.split":
    case "intent.related":
    case "intent.released":
    case "intent.held": {
      const what = `${ev.kind.slice(7)}${ev.kind === "intent.related" && !ev.to ? "None" : ""}`;
      const act = ctx.own && OWN.has(what) ? `act.own.${what}` : `act.intent_${what}`;
      const actKey = r.doc ? `${act}.${r.doc}` : act;
      return {
        icon: icon(
          {
            "intent.created": Zap,
            "intent.canceled": Ban,
            "intent.proposed": Lightbulb,
            "intent.profile": Check,
            "intent.dividing": Split,
            "intent.asked": MessageCircleQuestion,
            "intent.answered": MessagesSquare,
            "intent.commented": MessageSquare,
            "intent.facts": Search,
            "intent.interviewed": Check,
            "intent.level": SlidersHorizontal,
            "intent.submitted": r.doc === "plan" ? ListChecks : FileText,
            "intent.reviewed": ScanSearch,
            "intent.approved": Check,
            "intent.changes": MessageSquareWarning,
            "intent.split_proposed": Lightbulb,
            "intent.split": Split,
            "intent.related": Link2,
            "intent.released": Link2,
            "intent.held": Link2,
          }[ev.kind as string] ?? RotateCcw,
        ),
        text: (
          <>
            {t(actKey, { n: ev.kind === "intent.level" ? t(`lv.${ev.to}Short`) : (ev.to ?? "") })}{" "}
            {ev.to && (ev.kind === "intent.proposed" || ev.kind === "intent.profile") && (
              <>
                <b className="font-medium">{profileLabel(ev.to)}</b>
                {!ctx.own && " · "}
              </>
            )}
            {!ctx.own && (
              <Q>
                <b className="font-medium">{r.title}</b>
              </Q>
            )}
          </>
        ),
        open: r.intent ? () => navTo(`/projects/${ev.scope}/intents/${r.intent}`) : undefined,
      };
    }
    case "repo.created":
      return {
        icon: icon(FolderGit2),
        text: (
          <>
            {t("act.repo_created")} <b className="font-medium">{ev.to}</b>
          </>
        ),
        open: r.intent ? () => navTo(`/projects/${ev.scope}/intents/${r.intent}`) : undefined,
      };
    case "intent.building":
    case "intent.built":
    case "unit.done":
    case "unit.waiting":
    case "unit.blocked":
    case "unit.approved":
    case "unit.changes":
    case "unit.commands":
    case "closing.waiting":
    case "closing.merging":
    case "closing.blocked":
    case "closing.approved":
    case "closing.changes":
    case "intent.closed": {
      const what = r.unit ?? r.title;
      return {
        icon: icon(
          {
            "intent.building": Hammer,
            "unit.waiting": Hourglass,
            "unit.commands": Hourglass,
            "closing.waiting": Hourglass,
            "closing.merging": Hourglass,
            "unit.blocked": AlertTriangle,
            "closing.blocked": AlertTriangle,
          }[ev.kind as string] ??
            (ev.kind === "unit.changes" || ev.kind === "closing.changes" ? MessageSquareWarning : Check),
        ),
        text: (
          <>
            {ctx.own && !r.unit ? (
              t(`act.own.${ev.kind.startsWith("closing.") ? ev.kind : ev.kind.slice(7)}`)
            ) : (
              <>
                {t(`act.${ev.kind.replace(".", "_")}`)} <b className="font-medium">{what}</b>
              </>
            )}
          </>
        ),
        open: r.intent ? () => navTo(`/projects/${ev.scope}/intents/${r.intent}?stage=construction`) : undefined,
      };
    }
    case "board.statuses":
      return { icon: icon(Settings2), text: t("act.statuses") };
    default:
      return { icon: icon(Pencil), text: ev.kind };
  }
}

/* the lines that end in "of" or "for" have their own words when no title follows */
const OWN = new Set([
  "level",
  "kept_one",
  "asked",
  "answered",
  "commented",
  "facts",
  "interviewed",
  "submitted",
  "reviewed",
  "approved",
  "changes",
  "split_proposed",
  "split",
  "related",
  "relatedNone",
  "released",
  "held",
]);

/* "feature · feat" as logged → the profile's name as the screens show it */
const profileLabel = (to: string) => {
  const [profile, type] = to.split(" · ");
  return `${t(`in.profile.${profile}`)}${type ? ` (${type})` : ""}`;
};

/* the cut between the log and the dates of the files: derived events count only before the log started */
/* file dates may carry whole seconds only: compare against the second the log started */
export const beforeLog = (at: string, since: string | null | undefined) =>
  !since || Date.parse(at) < Math.floor(Date.parse(since) / 1000) * 1000;
