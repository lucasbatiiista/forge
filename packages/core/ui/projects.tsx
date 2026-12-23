"use client";
import {
  type CollisionDetection,
  closestCenter,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  type Modifier,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { t } from "@forge/shared";
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  ChevronDown,
  Clock,
  FolderKanban,
  GitBranch,
  GripVertical,
  Hourglass,
  ImageUp,
  Inbox,
  ListChecks,
  Loader2,
  Pause,
  Plus,
  Settings,
  Trash2,
  Undo2,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
/* Projects: see and manage every project (FL-HOME-02, D181, D184). Status changes are clicks (`forge project
   pause|activate|archive`); the text of the pulse is edited on the project page. WIP is soft: activating past the limit
   asks which project to pause, and never blocks. Nothing is deleted: archive, and restore from Archived. */
import { DatePicker } from "@/components/ui/date-picker";
import { cn } from "@/lib/utils";
import type { Limits, ProjectView, Status } from "../src/projects/types.ts";
import { type ProjectSection, SignalBadge } from "./App";
import { ALL_AREAS, AreaSelect, areaName, isLoose, looseId, useAreas } from "./areas";
import { CropDialog, cropToWebp } from "./crop";
import { RootCrumbs } from "./crumbs";
import { FilesView } from "./files";
import { fileOf, ImagePicker } from "./image-choice";
import { IntentPage, IntentsView } from "./intents";
import { NotesView } from "./notes";
import { type Draft, ProjectOverview } from "./overview";
import { DESCRIPTION_SHORT, ProjectSettings } from "./project-settings";
import { ReleaseTag } from "./release";
import { Swap, swapMotion } from "./swap";
import { TaskPage } from "./task-page";
import { TasksView } from "./tasks";

export type Project = ProjectView & {
  area?: string;
  mtime: number;
  updated: string | null;
  machine: string | null;
  image: number | null;
  description: string;
  repoCount: number;
  tasksOpen: number;
  tasksDone: number;
};
type Patch = Partial<{
  name: string;
  status: Status;
  headline: string;
  deadline: string | null;
  waitingOn: string | null;
  summary: string;
}>;
type Fail = { code: string; message: string };

const TABS: Status[] = ["active", "waiting", "planned", "paused", "archived"];
export const STATUS_DOT: Record<Status, string> = {
  active: "bg-success",
  waiting: "bg-info",
  planned: "bg-primary/40",
  paused: "bg-muted-foreground/50",
  archived: "bg-muted-foreground/25",
};

async function call(url: string, method: string, body?: unknown) {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const env = await r.json();
  if (!env.ok) throw env.error as Fail;
  return env.data;
}

/* the server's reasons, in the page's language */
function reason(e: unknown): string {
  const f = e as Fail;
  if (f?.code === "stale") return t("prj.stale");
  const exists = /^a project with id "(.*)" already exists$/.exec(f?.message ?? "");
  if (exists) return t("ps.err.idExists", { v: exists[1]! });
  if (/^id must use lowercase/.test(f?.message ?? "")) return t("ps.err.idFormat");
  const map: Record<string, string> = {
    "a waiting project needs waiting_on": "prj.needWaiting",
    "the project needs a name": "prj.needName",
  };
  return map[f?.message] ? t(map[f.message]!) : (f?.message ?? t("prj.failed"));
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const slugify = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

/* the same rules the server applies, checked before sending */
function check(p: { name?: string; status?: Status; waitingOn?: string | null }): string | null {
  if (p.name !== undefined && !p.name.trim()) return t("prj.needName");
  if (p.status === "waiting" && !p.waitingOn?.trim()) return t("prj.needWaiting");
  return null;
}

/* `projects` are the area chosen in the sidebar (all of them in "All areas"); `all` is every project, for lookups by
   id. In one area, `limits.wipLimit` is that area's own focus limit when it has one. */
export function useProjects(tick: unknown) {
  const [raw, setData] = useState<{ projects: Project[]; limits: Limits; now: string; order: string[] } | null>(null);
  const ar = useAreas();
  const data = (() => {
    if (!raw) return null;
    const cur = ar.current;
    if (!ar.ready || cur === ALL_AREAS) return { ...raw, all: raw.projects };
    const focus = ar.byId(cur)?.focus;
    return {
      ...raw,
      all: raw.projects,
      projects: raw.projects.filter((p) => ar.areaOf(p) === cur),
      limits: focus ?? raw.limits,
    };
  })();
  const load = () =>
    call("/api/projects", "GET")
      .then(setData)
      .catch(() => {});
  /* the Home's live data changes whenever a pulse changes: reload with it; config.toml (the order) too */
  useEffect(() => {
    load();
  }, [tick]);
  useEffect(() => {
    const on = () => load();
    window.addEventListener("forge:config", on);
    return () => window.removeEventListener("forge:config", on);
  }, []);
  return { data, load };
}

/* ---------- small pieces ---------- */

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  wide?: boolean | "xl" | "2xl";
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    /* Esc closes only the dialog on top (the WIP question can open over New project) */
    const esc = (e: KeyboardEvent) => {
      const all = document.querySelectorAll("[role=dialog][aria-modal]");
      if (e.key === "Escape" && all[all.length - 1] === ref.current) onClose();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  });
  return (
    <motion.div
      className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          "bg-card w-full overflow-hidden rounded-2xl border shadow-2xl",
          wide === "2xl" ? "max-w-3xl" : wide === "xl" ? "max-w-2xl" : wide ? "max-w-lg" : "max-w-md",
        )}
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
      >
        <div className="space-y-4 px-6 pt-5 pb-5">
          <h2 className="font-semibold">{title}</h2>
          {children}
        </div>
        <div className="bg-muted/40 flex items-center justify-end gap-2 border-t px-6 py-3">{footer}</div>
      </motion.div>
    </motion.div>
  );
}

const inputCls =
  "bg-background focus-visible:ring-ring/40 focus-visible:border-ring w-full rounded-lg border px-3 text-sm outline-none focus-visible:ring-3";

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the field passed as children
    <label className="block space-y-1.5">
      <span className="block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="text-muted-foreground block text-xs">{hint}</span>}
    </label>
  );
}

function daysLabel(days: number | undefined) {
  if (days === undefined) return null;
  return days === 0 ? t("today") : days === 1 ? t("yesterday") : t("daysAgo", { days });
}

/* ---------- the project's image: a rounded square, or its initials on a color of its own ---------- */

const TINTS = [
  "bg-primary/15 text-primary",
  "bg-success/15 text-success",
  "bg-warning/15 text-warning",
  "bg-info/15 text-info",
  "bg-destructive/12 text-destructive",
];
const tintFor = (id: string) => TINTS[[...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % TINTS.length]!;
const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

/* tasks and notes without a project: one pseudo-project per area (`_<area>`), named "No project" (with the area's
   name when the page shows several areas) */
export const isGeneral = isLoose;
export function generalProject(area = "personal", areaLabel?: string): Project {
  return {
    id: looseId(area),
    area,
    name: areaLabel ? t("scope.noneIn", { area: areaLabel }) : t("scope.none"),
    status: "active",
    headline: "",
    deadline: null,
    waitingOn: null,
    summary: "",
    lastSession: null,
    signals: [],
    contributions: {},
    mtime: 0,
    updated: null,
    machine: null,
    image: null,
    description: "",
    repoCount: 0,
    tasksOpen: 0,
    tasksDone: 0,
  };
}

/* the loose scopes on screen: the chosen area's, or one per area in "All areas" (the target area first) */
export function useLooseProjects(): Project[] {
  const ar = useAreas();
  const ids = ar.ready ? ar.visibleLoose : ["personal"];
  const order = ids.includes(ar.target) ? [ar.target, ...ids.filter((i) => i !== ar.target)] : ids;
  const label = ar.current === ALL_AREAS && ar.many;
  const key = `${order.join(",")}|${label}|${t("scope.none")}|${order.map((a) => areaName(ar.byId(a))).join(",")}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => order.map((a) => generalProject(a, label ? areaName(ar.byId(a)) : undefined)), [key]);
}

export function ProjectImage({ p, className }: { p: Pick<Project, "id" | "name" | "image">; className?: string }) {
  if (isLoose(p.id)) {
    return (
      <span
        className={cn(
          "bg-muted text-muted-foreground relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[22%] select-none",
          className,
        )}
      >
        <Inbox className="size-[58%]" />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[22%] font-semibold select-none",
        !p.image && tintFor(p.id),
        className,
      )}
    >
      {p.image ? (
        <img src={`/api/projects/${p.id}/image?v=${p.image}`} alt="" className="size-full object-cover" />
      ) : (
        initialsOf(p.name)
      )}
    </span>
  );
}

/* Click to choose (or drop an image), crop, save; same flow as the profile photo. */
function ProjectImageButton({
  p,
  onChanged,
  size = "size-16 text-xl",
}: {
  p: Project;
  onChanged: () => Promise<void>;
  size?: string;
}) {
  const [pending, setPending] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [picking, setPicking] = useState(false);
  const stop = useCallback(() => setPicking(false), []);
  const pick = (f?: File) => f?.type.startsWith("image/") && setPending(f);
  return (
    <>
      <button
        type="button"
        onClick={() => setPicking(true)}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer.files[0]);
        }}
        className={cn("group relative rounded-[22%]", over && "ring-primary ring-2 ring-offset-2")}
        title={t("prj.imageChange")}
        aria-label={t("prj.imageChange")}
      >
        <ProjectImage p={p} className={size} />
        <span className="absolute inset-0 grid place-items-center rounded-[22%] bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 [&>svg]:size-5">
          {busy ? <Loader2 className="animate-spin" /> : <ImageUp />}
        </span>
      </button>
      {picking && (
        <ImagePicker
          projectId={p.id}
          onClose={stop}
          onPick={([image]) => {
            stop();
            fileOf(image!).then(pick, (e: Error) => toast.error(e.message));
          }}
        />
      )}
      <AnimatePresence>
        {pending && (
          <CropDialog
            key={pending.name + pending.lastModified}
            file={pending}
            shape="rect"
            onCancel={() => setPending(null)}
            onConfirm={async (area) => {
              setBusy(true);
              try {
                const r = await fetch(`/api/projects/${p.id}/image`, {
                  method: "PUT",
                  headers: { "Content-Type": "image/webp" },
                  body: await cropToWebp(pending, area),
                });
                if (!r.ok) throw new Error();
                await onChanged();
                toast.success(t("toast.imageSaved"));
              } catch {
                toast.error(t("set.photoFail"));
              } finally {
                setBusy(false);
                setPending(null);
              }
            }}
          />
        )}
      </AnimatePresence>
    </>
  );
}

/* ---------- WIP question (D184): which one to pause? ---------- */

function WipDialog({
  target,
  active,
  limit,
  onPause,
  onAnyway,
  onCancel,
}: {
  target: string;
  active: Project[];
  limit: number;
  onPause: (p: Project) => Promise<void>;
  onAnyway: () => Promise<void>;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal
      title={t("prj.wipTitle", { limit })}
      onClose={onCancel}
      wide
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t("setup.cancel")}
          </Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => run("anyway", onAnyway)}>
            {busy === "anyway" && <Loader2 className="animate-spin" />}
            {t("prj.wipAnyway")}
          </Button>
        </>
      }
    >
      <p className="text-muted-foreground text-sm">{t("prj.wipLead", { name: target })}</p>
      <ul className="divide-y rounded-xl border">
        {active.map((p) => (
          <li key={p.id} className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{p.name}</div>
              <div className="text-muted-foreground truncate text-xs">{p.headline || "—"}</div>
            </div>
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => run(p.id, () => onPause(p))}>
              {busy === p.id ? <Loader2 className="animate-spin" /> : <Pause />}
              {t("prj.pauseThis")}
            </Button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/* ---------- new project ---------- */

function NewProjectDialog({
  onCancel,
  onCreate,
}: {
  onCancel: () => void;
  onCreate: (p: {
    id?: string;
    name: string;
    status: Status;
    deadline: string | null;
    description: string;
    area?: string;
  }) => Promise<void>;
}) {
  const ar = useAreas();
  const [area, setArea] = useState(ar.target);
  const [name, setName] = useState("");
  const [customId, setCustomId] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<"active" | "planned">("active");
  const [deadline, setDeadline] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const uid = useId();
  const derivedId = slugify(name);
  const idValue = customId ?? derivedId;
  const submit = async () => {
    const cleanId = idValue.trim().toLowerCase();
    const err =
      check({ name, status }) ??
      (customId !== null && !ID_RE.test(cleanId) ? t("ps.err.idFormat") : null) ??
      (description.trim() ? null : t("prj.needDescription"));
    if (err) return setError(err);
    setBusy(true);
    try {
      await onCreate({
        ...(cleanId ? { id: cleanId } : {}),
        name: name.trim(),
        status,
        deadline: deadline || null,
        description: description.trim(),
        ...(ar.many ? { area } : {}),
      });
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t("prj.newTitle")}
      onClose={onCancel}
      footer={
        <>
          {error && <span className="text-destructive mr-auto text-xs">{error}</span>}
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t("setup.cancel")}
          </Button>
          <Button size="sm" onClick={submit} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            {t("prj.create")}
          </Button>
        </>
      }
    >
      <p className="text-muted-foreground text-sm">{t("prj.newLead")}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="space-y-4"
      >
        <Field label={t("prj.name")}>
          <input
            autoFocus
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            className={cn(inputCls, "h-10")}
            placeholder={t("prj.namePh")}
          />
        </Field>
        <Field label={t("prj.idLabel")} hint={t("ps.idNewHint")}>
          <input
            value={idValue}
            maxLength={64}
            spellCheck={false}
            onChange={(e) => {
              const v = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "");
              setCustomId(v === "" ? null : v);
            }}
            placeholder="my-project"
            className={cn(inputCls, "h-10 font-mono text-[0.8rem]")}
          />
        </Field>
        <Field label={t("ps.description")} hint={t("ps.descriptionHint")}>
          <textarea
            value={description}
            maxLength={DESCRIPTION_SHORT}
            rows={2}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("ps.descriptionPlaceholder")}
            className={cn(inputCls, "resize-none py-2")}
          />
        </Field>
        {ar.many && (
          <Field label={t("ar.area")}>
            <AreaSelect value={area} onChange={setArea} className="w-56" />
          </Field>
        )}
        <div className="space-y-1.5">
          <span className="block text-sm font-medium">{t("prj.when")}</span>
          <div role="radiogroup" className="bg-muted grid grid-cols-2 rounded-lg p-0.5 text-sm">
            {(["active", "planned"] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={status === s}
                onClick={() => setStatus(s)}
                className={cn(
                  "relative rounded-md px-3 py-1.5 transition-colors",
                  status === s ? "text-foreground font-medium" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {status === s && (
                  <motion.span
                    layoutId={`when-${uid}`}
                    className="bg-background absolute inset-0 rounded-md shadow-xs"
                  />
                )}
                <span className="relative">{t(s === "active" ? "prj.startNow" : "prj.st.planned")}</span>
              </button>
            ))}
          </div>
        </div>
        <Field label={t("prj.deadline")} hint={t("prj.optional")}>
          <DatePicker value={deadline} onChange={setDeadline} ariaLabel={t("prj.deadline")} className="w-56" />
        </Field>
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  );
}

/* ---------- shared actions: patch, and activating behind the WIP question (D184) ---------- */

export function useActions(data: ReturnType<typeof useProjects>["data"], load: () => Promise<void>) {
  const [wip, setWip] = useState<{ name: string; activate: () => Promise<void>; exclude?: string } | null>(null);
  const ar = useAreas();
  const ps = data?.projects ?? [];
  const wipOn = data?.limits.wipEnabled ?? false;
  const limit = data?.limits.wipLimit ?? 0;
  const activeList = ps.filter((p) => p.status === "active");
  /* the focus limit is per area: activating counts only the projects of the same area, against its own limit */
  const [wipArea, setWipArea] = useState<string | null>(null);
  const areaLimit = (area: string) => ar.byId(area)?.focus.wipLimit ?? data?.limits.wipLimit ?? 0;
  const areaOn = (area: string) => ar.byId(area)?.focus.wipEnabled ?? wipOn;
  const activeIn = (area: string) => (data?.all ?? ps).filter((p) => p.status === "active" && ar.areaOf(p) === area);
  const patch = async (p: Project, change: Patch) => {
    await call(`/api/projects/${p.id}`, "PATCH", { patch: change, mtime: p.mtime });
    await load();
  };
  /* `exclude`: the project being activated, so it is not offered as the one to pause */
  const guardActivate = async (
    name: string,
    exclude: string | undefined,
    activate: () => Promise<void>,
    area?: string,
  ) => {
    const where =
      area ?? (exclude ? ar.areaOf((data?.all ?? ps).find((p) => p.id === exclude) ?? { id: exclude }) : ar.target);
    const limit = ar.current === ALL_AREAS ? areaLimit(where) : (data?.limits.wipLimit ?? 0);
    if (areaOn(where) && activeIn(where).filter((p) => p.id !== exclude).length >= limit) {
      setWipArea(where);
      setWip({ name, activate, exclude });
    } else await activate();
  };
  /* a status change says what happened, with Undo (back to the previous status, no stale check: it is our own change) */
  const setStatus = async (p: Project, status: Status, waitingOn?: string) => {
    const before = p.status;
    await patch(p, status === "waiting" ? { status, waitingOn: waitingOn ?? p.waitingOn ?? null } : { status });
    toast(t(`toast.status.${status}`, { name: p.name }), {
      action: {
        label: t("toast.undo"),
        onClick: () => {
          call(`/api/projects/${p.id}`, "PATCH", { patch: { status: before } }).then(load, (e) =>
            toast.error(reason(e)),
          );
        },
      },
    });
  };
  const node = (
    <AnimatePresence>
      {wip && (
        <WipDialog
          target={wip.name}
          limit={wipArea && ar.current === ALL_AREAS ? areaLimit(wipArea) : limit}
          active={(wipArea ? activeIn(wipArea) : activeList).filter((p) => p.id !== wip.exclude)}
          onCancel={() => setWip(null)}
          onAnyway={async () => {
            await wip.activate();
            setWip(null);
          }}
          onPause={async (victim) => {
            await setStatus(victim, "paused");
            await wip.activate();
            setWip(null);
          }}
        />
      )}
    </AnimatePresence>
  );
  /* any status from anywhere (the list's pill, the page's pill): activation goes through the WIP question */
  const change = async (p: Project, status: Status, waitingOn?: string) => {
    if (status === p.status && status !== "waiting") return;
    const go = async () => {
      try {
        await setStatus(p, status, waitingOn);
      } catch (e) {
        toast.error(reason(e));
      }
    };
    if (status === "active") return guardActivate(p.name, p.id, go);
    return go();
  };
  return { patch, setStatus, change, guardActivate, wipNode: node, wipOn, limit, activeList, reload: load };
}

const STATUS_ORDER: Status[] = ["active", "waiting", "planned", "paused", "archived"];
/* the same look as the signal badges next to it: a tint, a soft border, the same height and corners */
const STATUS_TONE: Record<Status, string> = {
  active: "border-success/40 bg-success/10 text-success",
  waiting: "border-info/40 bg-info/10 text-info",
  planned: "border-primary/30 bg-primary/8 text-primary",
  paused: "border-border bg-muted text-muted-foreground",
  archived: "border-border bg-muted text-muted-foreground",
};

/* The project's status as a pill that opens a menu with every status, the same in the list and on the project page.
   Waiting asks who or what it waits on before saving; activating goes through the WIP question. */
export function StatusMenu({
  p,
  onChange,
  size = "sm",
  align = "start",
}: {
  p: Project;
  onChange: (s: Status, waitingOn?: string) => void;
  size?: "sm" | "md";
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [who, setWho] = useState(p.waitingOn ?? "");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) {
      setAsking(false);
      setWho(p.waitingOn ?? "");
    }
  }, [open, p.waitingOn]);
  const pick = (s: Status) => {
    if (s === "waiting") return setAsking(true);
    setOpen(false);
    onChange(s);
  };
  const confirmWaiting = () => {
    if (!who.trim()) return;
    setOpen(false);
    onChange("waiting", who.trim());
  };
  return (
    <div
      ref={ref}
      className="relative flex"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={t("prj.changeStatus")}
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 rounded-md border pr-1.5 pl-2 font-medium leading-none transition-[filter,box-shadow] hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none dark:hover:brightness-125",
          size === "md" ? "h-7 text-[0.8rem]" : "h-6 text-xs",
          STATUS_TONE[p.status],
        )}
      >
        <span className={cn("size-1.5 rounded-full", STATUS_DOT[p.status])} />
        {t(`prj.st.${p.status}`)}
        <ChevronDown className={cn("size-3 opacity-50 transition-transform", open && "rotate-180")} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.14 }}
            className={cn(
              "bg-popover text-popover-foreground absolute top-full z-40 mt-1.5 w-64 rounded-xl border p-1 shadow-lg",
              align === "end" ? "right-0 origin-top-right" : "left-0 origin-top-left",
            )}
          >
            {STATUS_ORDER.map((s) => (
              <div key={s}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={p.status === s}
                  onClick={() => pick(s)}
                  className={cn(
                    "hover:bg-accent flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left",
                    p.status === s && "bg-accent/60",
                  )}
                >
                  <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", STATUS_DOT[s])} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{t(`prj.st.${s}`)}</span>
                    <span className="text-muted-foreground block text-xs first-letter:uppercase">
                      {t(`prj.stHint.${s}`)}
                    </span>
                  </span>
                  {p.status === s && <Check className="text-primary mt-1 size-4 shrink-0" />}
                </button>
                {s === "waiting" && asking && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      confirmWaiting();
                    }}
                    className="flex items-center gap-1.5 pt-0.5 pr-2.5 pb-2 pl-7"
                  >
                    <input
                      autoFocus
                      value={who}
                      maxLength={80}
                      onChange={(e) => setWho(e.target.value)}
                      placeholder={t("prj.waitingOnPh")}
                      className="bg-background focus-visible:ring-ring/50 h-8 min-w-0 flex-1 rounded-md border px-2.5 text-sm outline-none focus-visible:ring-2"
                    />
                    <Button type="submit" size="sm" className="h-8" disabled={!who.trim()}>
                      {t("prj.ok")}
                    </Button>
                  </form>
                )}
              </div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* A project in the list: enough body to decide without opening it. Image and name, status and signals, the summary
   (headline and a preview of the description; who it waits on, when waiting), the description, and the facts. */
/* one project per row: image, then name, status (a menu: change it right here) and signals, the facts, the description;
   the gear (shown on hover or focus) opens the project's settings. */
type RowDrag = {
  setNodeRef: (el: HTMLElement | null) => void;
  style: CSSProperties;
  attributes: Record<string, unknown>;
  listeners: Record<string, (e: never) => void> | undefined;
  dragging: boolean;
};

/* the sortable wrapper: the whole row drags (after a 6 px move, so a click still opens it); Space picks it up from the keyboard */
function SortableProjectRow(props: Omit<Parameters<typeof ProjectCardItem>[0], "drag">) {
  const s = useSortable({ id: props.p.id });
  return (
    <ProjectCardItem
      {...props}
      drag={{
        setNodeRef: s.setNodeRef,
        style: { transform: CSS.Translate.toString(s.transform), transition: s.transition },
        attributes: s.attributes as unknown as Record<string, unknown>,
        listeners: s.listeners as RowDrag["listeners"],
        dragging: s.isDragging,
      }}
    />
  );
}

function ProjectCardItem({
  p,
  locale,
  onOpen,
  onSettings,
  onStatus,
  drag,
  overlay,
}: {
  p: Project;
  locale: string;
  onOpen: () => void;
  onSettings: () => void;
  onStatus: (s: Status, waitingOn?: string) => void;
  drag?: RowDrag;
  overlay?: boolean;
}) {
  const total = p.tasksOpen + p.tasksDone;
  const Tag = overlay ? "div" : "li";
  const keyDown = drag?.listeners?.onKeyDown as ((e: ReactKeyboardEvent<HTMLElement>) => void) | undefined;
  return (
    <Tag
      ref={drag?.setNodeRef}
      style={drag?.style}
      {...drag?.attributes}
      {...drag?.listeners}
      role="link"
      aria-roledescription={undefined}
      onKeyDown={(e: ReactKeyboardEvent<HTMLElement>) => {
        if (e.key === "Enter" && e.target === e.currentTarget) onOpen();
        else keyDown?.(e);
      }}
      className={cn(
        "group/card bg-card hover:border-primary/40 focus-visible:ring-ring/50 relative cursor-pointer rounded-2xl border shadow-xs transition-[border-color,box-shadow,opacity] hover:shadow-md focus-visible:ring-2 focus-visible:outline-none",
        drag?.dragging && "opacity-40",
        overlay && "border-primary/40 cursor-grabbing shadow-xl",
      )}
    >
      {/* drag affordance in the left padding: shows on hover, shifts nothing */}
      <GripVertical
        aria-hidden
        className="text-muted-foreground/60 absolute top-1/2 left-1 size-4 -translate-y-1/2 opacity-0 transition-opacity group-hover/card:opacity-100"
      />
      {/* one axis: the image on the left, everything else in one column that starts at the same edge, top-aligned */}
      <div onClick={onOpen} className="flex w-full items-start gap-4 p-5 text-left">
        <ProjectImage p={p} className="size-14 shrink-0 text-lg" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 pr-9">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-base font-semibold tracking-tight">{p.name}</span>
                <StatusMenu p={p} onChange={onStatus} />
                {p.signals.map((s) => (
                  <SignalBadge key={s.kind} s={s} />
                ))}
              </div>
            </div>
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0">
              {total > 0 ? (
                <span
                  className="inline-flex items-center gap-2"
                  title={t("prj.tasksCount", { done: p.tasksDone, total })}
                >
                  <ListChecks />
                  <span className="bg-muted h-1.5 w-14 overflow-hidden rounded-full">
                    <span
                      className="bg-success block h-full rounded-full"
                      style={{ width: `${(p.tasksDone / total) * 100}%` }}
                    />
                  </span>
                  <span className="text-foreground/80 tabular-nums">
                    {p.tasksDone}/{total}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  <ListChecks />
                  {t("prj.noTasks")}
                </span>
              )}
              {p.deadline && (
                <span className="inline-flex items-center gap-1.5">
                  <CalendarClock />
                  {new Date(`${p.deadline}T12:00:00`).toLocaleDateString(locale, { day: "numeric", month: "short" })}
                </span>
              )}
              {p.repoCount > 0 && (
                <span
                  className="inline-flex items-center gap-1.5"
                  title={t(p.repoCount === 1 ? "prj.repoOne" : "prj.repoCount", { n: p.repoCount })}
                >
                  <GitBranch />
                  {p.repoCount}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <Clock />
                {daysLabel(p.lastSession?.days) ?? t("prj.neverUpdated")}
                {p.machine && ` · ${p.machine}`}
              </span>
            </div>
          </div>
          {/* the list identifies the project by its short description (set at creation or in Settings); the AI summary lives on the project page */}
          {p.status === "waiting" && p.waitingOn && (
            <div className="text-info flex items-center gap-1 text-xs font-medium [&>svg]:size-3">
              <Hourglass />
              {t("prj.waitingOn")}: {p.waitingOn}
            </div>
          )}
          {p.description ? (
            <p className="text-muted-foreground line-clamp-2 text-sm leading-relaxed">{p.description}</p>
          ) : (
            <p className="text-muted-foreground/70 text-sm italic">{t("prj.noDescription")}</p>
          )}
        </div>
      </div>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t("prj.settingsOf", { name: p.name })}
        title={t("ps.tab")}
        onClick={onSettings}
        className="text-muted-foreground absolute top-4 right-4 opacity-0 transition-[opacity,transform] group-hover/card:opacity-100 hover:rotate-45 focus-visible:opacity-100"
      >
        <Settings />
      </Button>
    </Tag>
  );
}

/* the cursor holds the chip by its image (vertically centered), so it reads as the item in hand, not a label beside
   the pointer */
const nearCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!draggingNodeRect || !activatorEvent || !("clientX" in activatorEvent)) return transform;
  const e = activatorEvent as PointerEvent;
  return {
    ...transform,
    x: transform.x + e.clientX - draggingNodeRect.left - 16,
    y: transform.y + e.clientY - draggingNodeRect.top - 16,
  };
};

/* the small thing that follows the cursor: image, name, and the status it has, or the one it will get over a tab */
function DragChip({ p, to }: { p: Project; to: Status | null }) {
  const s = to ?? p.status;
  /* over its own tab: dropping there changes nothing, the way to give up a drag without Esc */
  const back = to === p.status;
  return (
    /* lifted: a slight tilt and a deep shadow; it shrinks in from the row's size so it feels like the card itself */
    <motion.div
      initial={{ scale: 1.6, opacity: 0.4 }}
      animate={{ scale: 1, opacity: 1, rotate: -2 }}
      transition={{ type: "spring", stiffness: 520, damping: 34 }}
      style={{ transformOrigin: "16px 16px" }}
      className="bg-popover text-popover-foreground ring-primary/20 flex h-8 w-max max-w-72 cursor-grabbing items-center gap-2 rounded-lg border py-1 pr-2.5 pl-1 shadow-[0_12px_28px_-6px_rgb(0_0_0/0.28),0_4px_10px_-4px_rgb(0_0_0/0.2)] ring-1"
    >
      <ProjectImage p={p} className="size-6 shrink-0 rounded-md text-[0.6rem]" />
      <span className="truncate text-sm font-medium">{p.name}</span>
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[0.68rem] font-medium transition-colors",
          STATUS_TONE[s],
        )}
      >
        {to && (back ? <Undo2 className="size-3" /> : <ArrowRight className="size-3" />)}
        <span className={cn("size-1.5 rounded-full", STATUS_DOT[s])} />
        {t(`prj.st.${s}`)}
      </span>
    </motion.div>
  );
}

/* a drop on a status tab wins over the rows under the pointer */
/* a tab is a target only while the pointer is on it; anywhere else only the rows compete (closestCenter over every
   droppable picked a tab when the drag went below the last row of a short list) */
const tabsFirst: CollisionDetection = (args) => {
  const tabs = pointerWithin(args).filter((c) => String(c.id).startsWith("tab:"));
  if (tabs.length) return tabs;
  return closestCenter({
    ...args,
    droppableContainers: args.droppableContainers.filter((c) => !String(c.id).startsWith("tab:")),
  });
};

/* a status tab that is also a drop target while a project is dragged */
function StatusTab({
  s,
  active,
  dragging,
  n,
  wip,
  uid,
  onClick,
}: {
  s: Status;
  active: boolean;
  dragging: boolean;
  n: number;
  wip: number | null;
  uid: string;
  onClick: () => void;
}) {
  /* always a target (only drags reach it): enabling it once the drag state renders lost fast drags to a tab */
  const { setNodeRef, isOver } = useDroppable({ id: `tab:${s}` });
  return (
    <button
      type="button"
      ref={setNodeRef}
      role="tab"
      data-drop-tab={s}
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "relative flex items-center gap-2 rounded-t-lg px-3 pt-1 pb-2.5 text-sm transition-colors",
        active ? "text-foreground font-medium" : "text-muted-foreground hover:text-foreground",
        dragging && "outline-primary/30 outline-1 -outline-offset-1 outline-dashed",
        isOver && "bg-primary/12 text-primary outline-primary outline-solid",
      )}
    >
      <span className={cn("size-1.5 rounded-full", STATUS_DOT[s])} />
      {t(`prj.tab.${s}`)}
      <span className="bg-muted text-muted-foreground rounded-full px-1.5 text-[0.7rem] tabular-nums">
        {wip !== null ? `${n}/${wip}` : n}
      </span>
      {active && (
        <motion.span layoutId={`tab-${uid}`} className="bg-primary absolute inset-x-1 -bottom-px h-0.5 rounded-full" />
      )}
    </button>
  );
}

/* dropping a project on Waiting asks on whom or what first */
function WaitingDialog({
  name,
  onCancel,
  onConfirm,
}: {
  name: string;
  onCancel: () => void;
  onConfirm: (who: string) => void;
}) {
  const [who, setWho] = useState("");
  return (
    <Modal
      title={t("prj.waitingTitle", { name })}
      onClose={onCancel}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t("setup.cancel")}
          </Button>
          <Button size="sm" disabled={!who.trim()} onClick={() => onConfirm(who.trim())}>
            {t("prj.ok")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (who.trim()) onConfirm(who.trim());
        }}
      >
        <input
          autoFocus
          value={who}
          maxLength={80}
          onChange={(e) => setWho(e.target.value)}
          placeholder={t("prj.waitingOnPh")}
          className={cn(inputCls, "h-10")}
        />
      </form>
    </Modal>
  );
}

/* ---------- the list ---------- */

export function ProjectsPage({
  tick,
  locale,
  onOpen,
}: {
  tick: unknown;
  locale: string;
  onOpen: (id: string) => void;
}) {
  const { data, load } = useProjects(tick);
  const actions = useActions(data, load);
  const [tab, setTab] = useState<Status>("active");
  const [creating, setCreating] = useState(false);
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overTab, setOverTab] = useState<Status | null>(null);
  const [askWaiting, setAskWaiting] = useState<Project | null>(null);
  const uid = useId();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  /* the saved order follows the server (another tab, the sync); a local drag shows at once */
  useEffect(() => {
    if (data) setOrder(data.order);
  }, [data]);

  /* where the pointer really is while dragging (dnd-kit does not count the move that starts the drag, so a quick
     flick looked like a drop where it began); read on drop to find the tab under it */
  const pointer = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!dragId) return;
    const track = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("pointermove", track, { capture: true, passive: true });
    window.addEventListener("pointerup", track, { capture: true, passive: true });
    return () => {
      window.removeEventListener("pointermove", track, { capture: true });
      window.removeEventListener("pointerup", track, { capture: true });
    };
  }, [dragId]);
  if (!data) return null;
  const { wipOn, limit, activeList } = actions;
  const rank = new Map((order ?? data.order).map((id, i) => [id, i]));
  const ps = data.projects
    .map((p, i) => ({ p, i }))
    .sort((a, b) => (rank.get(a.p.id) ?? 1e6 + a.i) - (rank.get(b.p.id) ?? 1e6 + b.i))
    .map((x) => x.p);
  const shown = ps.filter((p) => p.status === tab);
  const dragged = dragId ? ps.find((p) => p.id === dragId) : undefined;

  const onDragEnd = async ({ active, over }: DragEndEvent) => {
    setDragId(null);
    const p = ps.find((x) => x.id === String(active.id));
    if (!p) return;
    /* the tab under the pointer where it was released always wins: on a quick flick dnd-kit can still report a row
       (its rects lag a frame), and the drop became a reorder */
    let target = over ? String(over.id) : "";
    const at = pointer.current;
    if (at) {
      const hit = document.elementsFromPoint(at.x, at.y).find((n) => (n as HTMLElement).dataset?.dropTab) as
        | HTMLElement
        | undefined;
      if (hit) target = `tab:${hit.dataset.dropTab}`;
    }
    if (!target) return;
    /* dropped on a status tab: that status (Waiting asks on whom) */
    if (target.startsWith("tab:")) {
      const s = target.slice(4) as Status;
      if (s === p.status) return;
      if (s === "waiting" && !p.waitingOn) return setAskWaiting(p);
      return actions.change(p, s);
    }
    if (target === p.id) return;
    const ids = shown.map((x) => x.id);
    const moved = arrayMove(ids, ids.indexOf(p.id), ids.indexOf(target));
    let k = 0;
    const next = ps.map((x) => (x.status === tab ? moved[k++]! : x.id));
    setOrder(next);
    try {
      await call("/api/project-order", "PUT", { order: next });
    } catch (e) {
      toast.error(reason(e));
      setOrder(data.order);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t("prj.title")}</h1>
          <p
            className={cn(
              "mt-1 text-sm",
              wipOn && activeList.length > limit ? "text-warning" : "text-muted-foreground",
            )}
          >
            {wipOn
              ? t("prj.lead", { active: activeList.length, limit })
              : t("prj.leadNoLimit", { active: activeList.length })}
            {wipOn && activeList.length > limit && ` · ${t("stat.overFocus", { n: activeList.length - limit })}`}
          </p>
        </div>
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus />
          {t("prj.new")}
        </Button>
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={tabsFirst}
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragStart={(e) => {
          const a = e.activatorEvent as PointerEvent | null;
          pointer.current = a && "clientX" in a ? { x: a.clientX, y: a.clientY } : null;
          setDragId(String(e.active.id));
        }}
        onDragOver={(e) => {
          const id = e.over ? String(e.over.id) : "";
          setOverTab(id.startsWith("tab:") ? (id.slice(4) as Status) : null);
        }}
        onDragEnd={(e) => {
          setOverTab(null);
          onDragEnd(e);
        }}
        onDragCancel={() => {
          setDragId(null);
          setOverTab(null);
        }}
      >
        <div role="tablist" aria-label={t("prj.title")} className="flex flex-wrap gap-1 border-b">
          {TABS.map((s) => (
            <StatusTab
              key={s}
              s={s}
              active={tab === s}
              dragging={!!dragged}
              n={ps.filter((p) => p.status === s).length}
              wip={s === "active" && wipOn ? limit : null}
              uid={uid}
              onClick={() => setTab(s)}
            />
          ))}
        </div>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={tab} {...swapMotion}>
            {shown.length === 0 ? (
              <div className="text-muted-foreground flex flex-col items-center gap-3 rounded-2xl border border-dashed py-16 text-center text-sm">
                <FolderKanban className="size-6 opacity-60" />
                {t(`prj.empty.${tab}`)}
              </div>
            ) : (
              <SortableContext items={shown.map((p) => p.id)} strategy={verticalListSortingStrategy}>
                <ul className="space-y-3">
                  {shown.map((p) => (
                    <SortableProjectRow
                      key={p.id}
                      p={p}
                      locale={locale}
                      onOpen={() => onOpen(p.id)}
                      onSettings={() =>
                        window.dispatchEvent(
                          new CustomEvent("forge:navigate", { detail: `/projects/${p.id}/settings` }),
                        )
                      }
                      onStatus={(s, w) => actions.change(p, s, w)}
                    />
                  ))}
                </ul>
              </SortableContext>
            )}
          </motion.div>
        </AnimatePresence>
        {/* the Trello/Linear pattern: what is dragged shrinks to a small chip at the cursor, so the tabs and the list stay
          visible; over a tab it says where the project goes */}
        <DragOverlay modifiers={[nearCursor]} dropAnimation={null}>
          {dragged && <DragChip p={dragged} to={overTab} />}
        </DragOverlay>
      </DndContext>

      <AnimatePresence>
        {askWaiting && (
          <WaitingDialog
            name={askWaiting.name}
            onCancel={() => setAskWaiting(null)}
            onConfirm={async (who) => {
              const p = askWaiting;
              setAskWaiting(null);
              await actions.change(p, "waiting", who);
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {creating && (
          <NewProjectDialog
            onCancel={() => setCreating(false)}
            onCreate={async (input) => {
              const create = async () => {
                const { id } = await call("/api/projects", "POST", input);
                setCreating(false);
                await load();
                toast.success(t("toast.created", { name: input.name }));
                onOpen(id);
              };
              if (input.status === "active") await actions.guardActivate(input.name, undefined, create, input.area);
              else await create();
            }}
          />
        )}
      </AnimatePresence>
      {actions.wipNode}
    </div>
  );
}

/* ---------- a project's own page (room to grow: knowledge, sessions, the software factory…) ---------- */

export function ProjectPage({
  id,
  section,
  taskId,
  notePath,
  filePath,
  intentRef,
  onSection,
  tick,
  locale,
  onBack,
}: {
  id: string;
  section: ProjectSection;
  taskId?: string;
  notePath?: string;
  filePath?: string;
  intentRef?: string;
  onSection: (s: ProjectSection) => void;
  tick: unknown;
  locale: string;
  onBack: () => void;
}) {
  const { data, load } = useProjects(tick);
  const actions = useActions(data, load);
  const p = data?.all.find((x) => x.id === id) ?? null;
  useEffect(() => {
    if (p && !taskId && !intentRef) document.title = `${p.name} · Forge`;
  }, [p?.name, tick, taskId, intentRef]);
  /* the summary is never typed: the AI model writes it from the project's data and it is saved at once, with Undo */
  const saveDraft = async (d: Draft) => {
    const before = { headline: p!.headline, summary: p!.summary };
    try {
      await actions.patch(p!, { headline: d.headline || p!.headline, summary: d.summary || p!.summary });
    } catch (e) {
      toast.error(reason(e));
      return;
    }
    /* what the model chose to read beyond the tasks, so the user knows what the summary rests on */
    const looked = [...new Set(d.used ?? [])].map((u) => t(`llm.used.${u}`));
    toast.success(t("llm.summarySaved", { model: d.model }), {
      description: looked.length ? t("llm.usedList", { list: looked.join(", ") }) : t("llm.usedNone"),
      action: {
        label: t("toast.undo"),
        onClick: () => {
          call(`/api/projects/${p!.id}`, "PATCH", { patch: before }).then(actions.reload, (e) =>
            toast.error(reason(e)),
          );
        },
      },
    });
  };

  if (!data) return null;
  if (!p) {
    return (
      <div className="text-muted-foreground flex flex-col items-center gap-3 rounded-2xl border border-dashed py-16 text-center text-sm">
        {t("prj.notFound")}
        <Button size="sm" variant="outline" onClick={onBack}>
          <ArrowLeft />
          {t("prj.back")}
        </Button>
      </div>
    );
  }

  /* a task's own page takes the whole content, with the project in the breadcrumb */
  if (taskId) {
    return (
      <TaskPage
        key={taskId}
        projectId={p.id}
        projectName={p.name}
        taskId={taskId}
        tick={tick}
        locale={locale}
        onProject={() => onSection("overview")}
        onTasks={() => onSection("tasks")}
      />
    );
  }

  /* an intent has its own page too */
  if (section === "intents" && intentRef)
    return (
      <IntentPage
        projectId={p.id}
        projectName={p.name}
        intentRef={intentRef}
        tick={tick}
        locale={locale}
        onProject={() => onSection("overview")}
        onIntents={() => onSection("intents")}
      />
    );

  return (
    <div className="space-y-6">
      <nav className="text-muted-foreground flex items-center gap-1.5 text-sm">
        <RootCrumbs onProjects={onBack} />
        <span className="text-foreground truncate">{p.name}</span>
      </nav>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-4">
          <ProjectImageButton p={p} onChanged={load} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-2xl font-bold tracking-tight">{p.name}</h1>
              {/* the status beside the name, as in the list */}
              <StatusMenu p={p} size="md" onChange={(s, w) => actions.change(p, s, w)} />
              {p.signals.map((s) => (
                <SignalBadge key={s.kind} s={s} />
              ))}
            </div>
            {p.description && (
              <p className="text-muted-foreground mt-1 line-clamp-2 max-w-2xl text-sm">{p.description}</p>
            )}
          </div>
        </div>
        {/* when it was last updated, on the right, centered on the title's line */}
        <div className="flex h-8 shrink-0 items-center">
          <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs [&>svg]:size-3.5">
            <Clock />
            {p.updated
              ? t("prj.updatedOn", { when: daysLabel(p.lastSession?.days) ?? "", machine: p.machine ?? "?" })
              : t("prj.neverUpdated")}
          </span>
        </div>
      </div>

      {/* sections to come show greyed, like the sidebar's modules */}
      <div role="tablist" className="flex gap-1 border-b">
        <SectionTab active={section === "overview"} onClick={() => onSection("overview")}>
          {t("prj.overview")}
        </SectionTab>
        <SectionTab active={section === "tasks"} onClick={() => onSection("tasks")}>
          {t("tk.tab")}
          {p.tasksOpen > 0 && (
            <span className="bg-muted text-muted-foreground rounded-full px-1.5 text-[0.68rem] tabular-nums">
              {p.tasksOpen}
            </span>
          )}
        </SectionTab>
        <SectionTab active={section === "notes"} onClick={() => onSection("notes")}>
          {t("nt.tab")}
        </SectionTab>
        <SectionTab active={section === "files"} onClick={() => onSection("files")}>
          {t("fl.tab")}
        </SectionTab>
        <SectionTab active={section === "intents"} onClick={() => onSection("intents")}>
          {t("in.tab")}
          <ReleaseTag id="intents" />
        </SectionTab>
        {(["memory", "sessions"] as const).map((k) => (
          <span
            key={k}
            role="tab"
            aria-disabled="true"
            className="text-muted-foreground/60 inline-flex items-center gap-1.5 px-3 pt-1 pb-2.5 text-sm"
          >
            {t(`prj.section.${k}`)}
            <ReleaseTag id={k} />
          </span>
        ))}
        <SectionTab active={section === "settings"} onClick={() => onSection("settings")} className="ml-auto">
          <Settings className="size-3.5" />
          {t("ps.tab")}
        </SectionTab>
      </div>

      <Swap id={section} className="space-y-6">
        {section === "settings" ? (
          <ProjectSettings
            key={p.id}
            id={p.id}
            name={p.name}
            deadline={p.deadline}
            machine={p.machine}
            area={p.area}
            onArea={async () => {
              await actions.reload();
            }}
            onPulse={async (change) => {
              await actions.patch(p, change);
            }}
            onRenamed={async (nextId) => {
              await actions.reload();
              history.replaceState(null, "", `/projects/${nextId}/settings`);
              window.dispatchEvent(new PopStateEvent("popstate"));
            }}
            imageSlot={
              <div className="flex items-center gap-4">
                <ProjectImageButton p={p} onChanged={actions.reload} size="size-16 text-xl" />
                <div className="space-y-1.5">
                  {p.image && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await fetch(`/api/projects/${p.id}/image`, { method: "DELETE" });
                        await actions.reload();
                        toast(t("toast.imageRemoved"));
                      }}
                    >
                      <Trash2 />
                      {t("set.remove")}
                    </Button>
                  )}
                  <p className="text-muted-foreground text-xs">{t("prj.imageHint")}</p>
                </div>
              </div>
            }
          />
        ) : section === "tasks" ? (
          <TasksView projectId={p.id} tick={tick} locale={locale} />
        ) : section === "notes" ? (
          <NotesView projectId={p.id} notePath={notePath} tick={tick} locale={locale} />
        ) : section === "files" ? (
          <FilesView projectId={p.id} path={filePath} tick={tick} locale={locale} />
        ) : section === "intents" ? (
          <IntentsView projectId={p.id} tick={tick} locale={locale} />
        ) : (
          <>
            {p.signals.find((x) => x.kind === "invalid-pulse") && (
              <div className="border-destructive/40 bg-destructive/5 text-destructive rounded-xl border px-4 py-3 text-sm">
                {(() => {
                  const s = p.signals.find((x) => x.kind === "invalid-pulse");
                  return s && s.kind === "invalid-pulse" ? t("prj.invalid", { reason: s.reason }) : null;
                })()}
              </div>
            )}
            <ProjectOverview p={p} tick={tick} locale={locale} onSection={onSection} onDraft={saveDraft} />
          </>
        )}
      </Swap>
      {actions.wipNode}
    </div>
  );
}

function SectionTab({
  active,
  onClick,
  className,
  children,
}: {
  active: boolean;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "relative inline-flex items-center gap-1.5 px-3 pt-1 pb-2.5 text-sm transition-colors",
        active ? "text-foreground font-medium" : "text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      {children}
      {active && (
        <motion.span
          layoutId="project-section"
          className="bg-primary absolute inset-x-1 -bottom-px h-0.5 rounded-full"
          transition={{ type: "spring", stiffness: 500, damping: 40 }}
        />
      )}
    </button>
  );
}
