"use client";
/* Creating a task: a dialog with everything a task has (the Jira "Create" / Linear "New issue" pattern), not a bare
   title field. Opened from a column's "Add task" (with that status), the list, "New task" or the C key.
   Enter in the title goes to the description, Ctrl/Cmd+Enter creates from anywhere. Closing keeps the draft for this project until it is created. */
import { t } from "@forge/shared";
import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { RichEditor } from "./rich-editor";
import { Details } from "./task-page";
import { api, openTask, type Board, type Task } from "./tasks";

type Draft = {
  title: string;
  body: string;
  column: string;
  priority: Task["priority"];
  due: string | null;
  labels: string[];
};
const drafts = new Map<string, Draft>(); // per project, until created (closing is never losing)

export function CreateTaskModal({
  projectId,
  board,
  column,
  locale,
  onClose,
  onCreated,
}: {
  projectId: string;
  board: Board;
  column: string;
  locale: string;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const fresh = (): Draft => ({ title: "", body: "", column, priority: null, due: null, labels: [] });
  const [d, setD] = useState<Draft>(() => {
    const old = drafts.get(projectId);
    return old ? { ...old, column } : fresh();
  });
  const [restored] = useState(() => !!drafts.get(projectId)?.title || !!drafts.get(projectId)?.body);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLTextAreaElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const set = (p: Partial<Draft>) =>
    setD((x) => {
      const n = { ...x, ...p };
      drafts.set(projectId, n);
      return n;
    });

  const create = async () => {
    const name = d.title.trim().replace(/\s+/g, " ");
    if (!name) {
      title.current?.focus();
      return void toast.error(t("tk.err.title"));
    }
    setBusy(true);
    try {
      const last = board.tasks.filter((x) => x.column === d.column).at(-1);
      const task = (await api(`/api/projects/${projectId}/tasks`, "POST", {
        title: name,
        body: d.body.replace(/\s+$/, ""),
        column: d.column,
        priority: d.priority,
        due: d.due,
        labels: d.labels,
        order: last ? Math.floor(last.order) + 1 : 1,
      })) as Task;
      drafts.delete(projectId);
      await onCreated();
      toast.success(t("tc.created", { title: name }), {
        action: { label: t("tc.open"), onClick: () => openTask(projectId, task.id) },
      });
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        create();
        return;
      }
      if (e.key !== "Escape" || document.querySelector("[data-popover]")) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  useEffect(() => {
    requestAnimationFrame(() => title.current?.focus());
  }, []);

  const allLabels = [...new Set(board.tasks.flatMap((x) => x.labels))].sort((a, z) => a.localeCompare(z));
  return (
    <motion.div
      className="fixed inset-0 z-50 grid place-items-center p-4 sm:p-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" onMouseDown={onClose} />
      <motion.div
        role="dialog"
        aria-modal
        aria-label={t("tc.title")}
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 4 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="bg-background relative flex max-h-[min(52rem,100%)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
      >
        <header className="flex shrink-0 items-center gap-3 border-b px-5 py-3">
          <h2 className="text-sm font-semibold">{t("tc.title")}</h2>
          {restored && <span className="text-muted-foreground text-xs">{t("tc.draftKept")}</span>}
          <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label={t("set.discard")} onClick={onClose}>
            <X />
          </Button>
        </header>
        <div className="grid min-h-0 flex-1 gap-6 overflow-y-auto p-6 md:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0 space-y-4">
            <textarea
              ref={title}
              rows={1}
              value={d.title}
              maxLength={200}
              placeholder={t("tc.titlePh")}
              onChange={(e) => set({ title: e.target.value.replace(/\n/g, " ") })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
                  e.preventDefault();
                  body.current?.querySelector<HTMLElement>(".ProseMirror")?.focus();
                }
              }}
              className="placeholder:text-muted-foreground/60 w-full resize-none bg-transparent text-2xl leading-snug font-bold tracking-tight outline-none [field-sizing:content]"
            />
            <div ref={body}>
              <RichEditor
                value={d.body}
                onChange={(md) => set({ body: md })}
                placeholder={t("tk.descriptionPlaceholder")}
              />
            </div>
          </div>
          <div className="bg-muted/40 h-fit rounded-xl border p-4">
            <Details
              flat
              task={d}
              columns={board.columns}
              allLabels={allLabels}
              locale={locale}
              onPatch={(p) => set(p as Partial<Draft>)}
            />
          </div>
        </div>
        <footer className="bg-muted/30 flex shrink-0 items-center gap-3 border-t px-5 py-3">
          <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">{t("tp.ctrlEnter")}</span>
          <Button variant="ghost" onClick={onClose}>
            {t("tc.cancel")}
          </Button>
          <Button onClick={create} disabled={busy || !d.title.trim()}>
            {t("tc.create")}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  );
}

/* the dialog with its enter and exit, for whoever opens it */
export function CreateTask(
  props: Omit<Parameters<typeof CreateTaskModal>[0], "column" | "onClose"> & {
    column: string | null;
    onClose: () => void;
  },
) {
  return (
    <AnimatePresence>
      {props.column !== null && <CreateTaskModal key="create" {...props} column={props.column} />}
    </AnimatePresence>
  );
}
