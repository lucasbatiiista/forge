"use client";
/* Areas above projects (Personal, Work…): one shared state for the page, the switcher at the top of the sidebar,
   the area picker of a project, and the Areas card in Settings. The server owns the data (src/projects/areas.ts):
   the list syncs, the chosen area is per machine. */
import { t } from "@forge/shared";
import {
  Book,
  Briefcase,
  Check,
  ChevronsUpDown,
  Dumbbell,
  GraduationCap,
  GripVertical,
  Heart,
  House,
  Layers,
  Palette,
  Plus,
  Rocket,
  Settings2,
  Trash2,
  User,
  Users,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Popover } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Field, SaveBar, Section, Stepper, Switch } from "./profile";
import { Swap } from "./swap";

export type Focus = { coolingDays: number; wipEnabled: boolean; wipLimit: number; deadlineHorizonDays: number };
export interface Area {
  id: string;
  name: string;
  color: string;
  icon: string;
  focus: Focus;
}
type Counts = Record<string, { projects: number; tasks: number; notes: number; files: number }>;
type State = { areas: Area[]; current: string; counts: Counts; colors: string[]; icons: string[] };

export const ALL_AREAS = "all";
export const DEFAULT_AREA = "personal";

/* ---------- tasks and notes without a project: one scope per area (as the server) ---------- */
export const looseId = (area: string) => (area === DEFAULT_AREA ? "_general" : `_${area}`);
export const isLoose = (id: string) => id.startsWith("_");
export const looseArea = (id: string) => (id === "_general" ? DEFAULT_AREA : id.slice(1));

/* ---------- one store for the page ---------- */
let state: State | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
let inflight: Promise<void> | null = null;
export function refreshAreas(): Promise<void> {
  inflight ??= fetch("/api/areas")
    .then((r) => r.json())
    .then((env) => {
      if (env.ok) {
        state = env.data;
        emit();
      }
    })
    .catch(() => {})
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
if (typeof window !== "undefined") {
  window.addEventListener("forge:config", () => void refreshAreas());
  window.addEventListener("forge:home", () => void refreshAreas());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  if (!state) void refreshAreas();
  return () => listeners.delete(l);
};

async function call(url: string, method: string, body: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const env = await r.json();
  if (!env.ok) throw new Error(env.error?.message ?? r.statusText);
  return env.data;
}

export const areaName = (a: Pick<Area, "id" | "name"> | undefined) =>
  !a ? "" : a.name || (a.id === DEFAULT_AREA ? t("ar.personal") : a.id);

export function useAreas() {
  const s = useSyncExternalStore(
    subscribe,
    () => state,
    () => null,
  );
  const areas = s?.areas ?? [];
  const current = s?.current ?? ALL_AREAS;
  const byId = (id: string | undefined) => areas.find((a) => a.id === id);
  return {
    ready: !!s,
    areas,
    current,
    counts: s?.counts ?? {},
    colors: s?.colors ?? [],
    icons: s?.icons ?? [],
    /* more than one area: only then does the page mention areas at all */
    many: areas.length > 1,
    byId,
    /* the area a project or a loose scope belongs to */
    areaOf: (p: { id: string; area?: string }) =>
      isLoose(p.id) ? looseArea(p.id) : (p.area ?? areas[0]?.id ?? DEFAULT_AREA),
    /* the area new things go to: the chosen one, else the first */
    target: current === ALL_AREAS ? (areas[0]?.id ?? DEFAULT_AREA) : current,
    /* the loose scopes shown now: the chosen area's, or every area's */
    visibleLoose: (current === ALL_AREAS ? areas : areas.filter((a) => a.id === current)).map((a) => a.id),
    /* Switching is a content swap: the page fades out first ("forge:area-out"), the choice is saved, then
       the store changes while nothing shows and "forge:area" lets the page fetch the new area's data, leave what is
       not in it, and fade back in. On a failure the page comes back unchanged ("forge:area-in"). */
    setCurrent: async (area: string) => {
      window.dispatchEvent(new Event("forge:area-out"));
      const out = new Promise((r) => setTimeout(r, 130));
      try {
        await call("/api/areas/current", "PUT", { area });
      } catch (e) {
        toast.error((e as Error).message);
        window.dispatchEvent(new Event("forge:area-in"));
        return;
      }
      await out;
      if (state) {
        state = { ...state, current: area };
        emit();
      }
      window.dispatchEvent(new CustomEvent("forge:area", { detail: area }));
    },
  };
}

/* ---------- looks ---------- */

const HUE: Record<string, string> = {
  blue: "var(--label-1)",
  violet: "var(--label-2)",
  rose: "var(--label-3)",
  orange: "var(--label-5)",
  amber: "var(--label-6)",
  green: "var(--label-7)",
  teal: "var(--label-8)",
  slate: "var(--muted-foreground)",
};
export const areaHue = (color: string | undefined) => HUE[color ?? ""] ?? HUE.blue!;
const ICONS: Record<string, typeof User> = {
  user: User,
  briefcase: Briefcase,
  "graduation-cap": GraduationCap,
  heart: Heart,
  house: House,
  rocket: Rocket,
  book: Book,
  dumbbell: Dumbbell,
  palette: Palette,
  users: Users,
};

/* the area's mark: its icon on a tint of its color, a rounded square like the project image */
export function AreaMark({
  area,
  className,
}: {
  area: Pick<Area, "color" | "icon"> | "all" | undefined;
  className?: string;
}) {
  const Icon = area === "all" || !area ? Layers : (ICONS[area.icon] ?? User);
  const hue = area === "all" || !area ? "var(--muted-foreground)" : areaHue(area.color);
  return (
    <span
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-[28%] [&>svg]:size-[62%]",
        className,
      )}
      style={{ color: hue, background: `color-mix(in oklab, ${hue} 16%, transparent)` }}
    >
      <Icon />
    </span>
  );
}

/* a small chip naming a project's area, for views that mix areas */
export function AreaChip({ area, className }: { area: Area | undefined; className?: string }) {
  if (!area) return null;
  const hue = areaHue(area.color);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-[0.68rem] font-medium leading-4",
        className,
      )}
      style={{ color: hue, background: `color-mix(in oklab, ${hue} 12%, transparent)` }}
    >
      {areaName(area)}
    </span>
  );
}

/* ---------- the switcher, at the top of the sidebar ---------- */

export function AreaSwitcher({ collapsed, onManage }: { collapsed: boolean; onManage: () => void }) {
  const { areas, current, counts, byId, setCurrent, ready } = useAreas();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  if (!ready) return <div className="h-10" />;
  const cur = current === ALL_AREAS ? "all" : byId(current);
  const label = current === ALL_AREAS ? t("ar.all") : areaName(byId(current));
  const pick = (id: string) => {
    setOpen(false);
    if (id !== current) void setCurrent(id);
  };
  const row = (id: string, mark: ReactNode, name: string, hint: string) => (
    <button
      key={id}
      type="button"
      onClick={() => pick(id)}
      className="hover:bg-muted flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm"
    >
      {mark}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="text-muted-foreground text-xs tabular-nums">{hint}</span>
      <Check className={cn("text-primary size-4", id !== current && "invisible")} />
    </button>
  );
  const totalProjects = Object.values(counts).reduce((n, c) => n + c.projects, 0);
  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={collapsed ? label : undefined}
        className="hover:bg-muted/70 group flex h-10 w-full cursor-pointer items-center gap-[7px] overflow-hidden rounded-lg pl-[7px] text-left transition-colors"
      >
        <AreaMark area={cur} className="size-[26px]" />
        <span
          className={cn("min-w-0 flex-1 truncate text-sm font-medium transition-opacity", collapsed && "opacity-0")}
        >
          {label}
        </span>
        <ChevronsUpDown
          className={cn("text-muted-foreground mr-2 size-3.5 shrink-0 transition-opacity", collapsed && "opacity-0")}
        />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} width={248}>
        <div role="menu" className="p-1">
          <p className="text-muted-foreground px-2 pt-1 pb-1.5 text-[0.7rem] font-semibold tracking-wide uppercase">
            {t("ar.title")}
          </p>
          {row(ALL_AREAS, <AreaMark area="all" />, t("ar.all"), String(totalProjects))}
          {areas.map((a) => row(a.id, <AreaMark area={a} />, areaName(a), String(counts[a.id]?.projects ?? 0)))}
          <div className="bg-border my-1 h-px" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
            className="hover:bg-muted text-muted-foreground hover:text-foreground flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm"
          >
            <span className="inline-flex size-6 items-center justify-center">
              <Settings2 className="size-4" />
            </span>
            {t("ar.manage")}
          </button>
        </div>
      </Popover>
    </>
  );
}

/* ---------- picking a project's area (new project, project settings) ---------- */

export function AreaSelect({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  const { areas } = useAreas();
  return (
    <Select
      value={value}
      onChange={onChange}
      className={className}
      ariaLabel={t("ar.area")}
      options={areas.map((a) => ({
        value: a.id,
        label: (
          <span className="flex items-center gap-2">
            <AreaMark area={a} className="size-5" />
            {areaName(a)}
          </span>
        ),
      }))}
    />
  );
}

/* ---------- Settings → Areas: the list on the left (pick, drag to reorder, add), the picked area's cards on the right:
   Identity (name, color, icon, remove) and Focus (its own limits). Each card saves on its own, like every Settings card. */

type Range = Record<"wipLimit" | "coolingDays" | "deadlineHorizonDays", readonly [number, number]>;
type NewArea = Omit<Area, "id"> & { id?: undefined };

async function persist(list: (Area | NewArea)[]) {
  await call("/api/areas", "PUT", {
    areas: list.map((a) => (a.id ? a : { name: a.name, color: a.color, icon: a.icon, focus: a.focus })),
  });
  await refreshAreas();
}

export function AreasSettings({ range }: { range: Range }) {
  const { areas, counts, ready } = useAreas();
  const [sel, setSel] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [drag, setDrag] = useState<string | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  if (!ready || !areas.length) return null;
  const shown = order ? order.map((id) => areas.find((a) => a.id === id)!).filter(Boolean) : areas;
  const selected = adding ? null : (areas.find((a) => a.id === sel) ?? areas[0]!);
  const holds = (a: Area) => {
    const c = counts[a.id];
    return !!c && c.projects + c.tasks + c.notes + c.files > 0;
  };
  const dropOrder = async () => {
    setDrag(null);
    if (!order || order.join() === areas.map((a) => a.id).join()) {
      setOrder(null);
      return;
    }
    try {
      await persist(order.map((id) => areas.find((a) => a.id === id)!));
    } catch (e) {
      toast.error(t("ar.saveFailed", { why: (e as Error).message }));
    }
    setOrder(null);
  };
  const blank: NewArea = {
    name: "",
    color:
      ["blue", "amber", "green", "violet", "rose", "teal", "orange", "slate"].find(
        (c) => !areas.some((a) => a.color === c),
      ) ?? "blue",
    icon: areas.length === 1 ? "briefcase" : "rocket",
    focus: areas[0]!.focus,
  };
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <div className="bg-card rounded-2xl border p-2 shadow-xs">
        <p className="text-muted-foreground px-2.5 pt-1.5 pb-2 text-xs">{t("ar.listLead")}</p>
        <ul className="space-y-0.5">
          {shown.map((a) => {
            const c = counts[a.id];
            const on = !adding && selected?.id === a.id;
            return (
              <li
                key={a.id}
                draggable
                onDragStart={() => {
                  setDrag(a.id);
                  setOrder(areas.map((x) => x.id));
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (drag && order && drag !== a.id) {
                    const next = order.filter((x) => x !== drag);
                    next.splice(next.indexOf(a.id) + (order.indexOf(drag) < order.indexOf(a.id) ? 1 : 0), 0, drag);
                    setOrder(next);
                  }
                }}
                onDragEnd={dropOrder}
              >
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setSel(a.id);
                  }}
                  className={cn(
                    "group flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors",
                    on ? "bg-muted" : "hover:bg-muted/60",
                    drag === a.id && "opacity-50",
                  )}
                >
                  <AreaMark area={a} className="size-8" />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-sm", on && "font-medium")}>{areaName(a)}</span>
                    <span className="text-muted-foreground block truncate text-xs">
                      {t(c?.projects === 1 ? "ar.nProjectsOne" : "ar.nProjects", { n: c?.projects ?? 0 })}
                    </span>
                  </span>
                  <GripVertical
                    className="text-muted-foreground/50 size-4 shrink-0 cursor-grab opacity-0 transition-opacity group-hover:opacity-100"
                    aria-hidden
                  />
                </button>
              </li>
            );
          })}
        </ul>
        <div className="bg-border mx-1 my-2 h-px" />
        <button
          type="button"
          onClick={() => setAdding(true)}
          disabled={areas.length >= 12}
          className={cn(
            "text-muted-foreground hover:text-foreground flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            adding ? "bg-muted text-foreground" : "hover:bg-muted/60",
          )}
        >
          <span className="inline-flex size-8 items-center justify-center rounded-[28%] border border-dashed">
            <Plus className="size-4" />
          </span>
          {t("ar.add")}
        </button>
      </div>

      <Swap id={adding ? "new" : selected!.id} className="space-y-6">
        {adding ? (
          <AreaIdentity
            area={blank}
            isNew
            onSaved={(id) => {
              setAdding(false);
              setSel(id);
            }}
            onCancel={() => setAdding(false)}
          />
        ) : (
          <>
            <AreaIdentity
              area={selected!}
              canRemove={areas.length > 1 && !holds(selected!)}
              removeHint={areas.length === 1 ? t("ar.removeLast") : t("ar.removeHolds")}
              onSaved={() => {}}
            />
            <AreaFocus area={selected!} range={range} />
          </>
        )}
      </Swap>
    </div>
  );
}

function AreaIdentity({
  area,
  isNew,
  canRemove,
  removeHint,
  onSaved,
  onCancel,
}: {
  area: Area | NewArea;
  isNew?: boolean;
  canRemove?: boolean;
  removeHint?: string;
  onSaved: (id: string) => void;
  onCancel?: () => void;
}) {
  const { areas, colors, icons } = useAreas();
  const [name, setName] = useState(area.name);
  const [color, setColor] = useState(area.color);
  const [icon, setIcon] = useState(area.icon);
  const dirty = isNew || name.trim() !== area.name || color !== area.color || icon !== area.icon;
  const save = async () => {
    /* the card's Save bar says it was saved, or shows the reason */
    if (!name.trim() && area.id !== DEFAULT_AREA) throw new Error(t("ar.needName"));
    const me = { ...area, name: name.trim(), color, icon };
    await persist(isNew ? [...areas, me] : areas.map((a) => (a.id === area.id ? (me as Area) : a)));
    const fresh = (await fetch("/api/areas").then((r) => r.json())).data?.areas as Area[] | undefined;
    onSaved(isNew ? (fresh?.at(-1)?.id ?? "") : area.id!);
  };
  const remove = async () => {
    try {
      await persist(areas.filter((a) => a.id !== area.id));
      toast.success(t("ar.removed", { name: areaName(area as Area) }));
    } catch (e) {
      toast.error(t("ar.saveFailed", { why: (e as Error).message }));
    }
  };
  return (
    <Section
      title={isNew ? t("ar.newTitle") : t("ar.identity")}
      description={isNew ? t("ar.newDesc") : t("ar.identityDesc")}
      footer={
        <SaveBar
          dirty={dirty}
          onSave={save}
          onDiscard={() => {
            if (isNew) onCancel?.();
            else {
              setName(area.name);
              setColor(area.color);
              setIcon(area.icon);
            }
          }}
        />
      }
    >
      <Field label={t("ar.name")}>
        <div className="flex items-center gap-3">
          <AreaMark area={{ color, icon }} className="size-10" />
          <input
            value={name}
            maxLength={30}
            autoFocus={isNew}
            placeholder={area.id === DEFAULT_AREA ? t("ar.personal") : t("ar.namePh")}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
            }}
            className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-10 w-full rounded-lg border px-3 text-sm outline-none focus-visible:ring-3"
          />
        </div>
      </Field>
      <Field label={t("ar.color")}>
        <div className="flex flex-wrap gap-2">
          {colors.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              aria-label={t(`ar.c.${c}`)}
              title={t(`ar.c.${c}`)}
              aria-pressed={color === c}
              className={cn(
                "inline-flex size-8 cursor-pointer items-center justify-center rounded-full border-2 transition-transform hover:scale-110",
                color === c ? "border-foreground/70" : "border-transparent",
              )}
            >
              <span className="size-5 rounded-full" style={{ background: areaHue(c) }} />
            </button>
          ))}
        </div>
      </Field>
      <Field label={t("ar.icon")}>
        <div className="flex flex-wrap gap-2">
          {icons.map((i) => (
            <button
              key={i}
              type="button"
              onClick={() => setIcon(i)}
              aria-label={i}
              aria-pressed={icon === i}
              className={cn(
                "inline-flex cursor-pointer items-center justify-center rounded-lg border-2 p-0.5 transition-colors",
                icon === i ? "border-foreground/70" : "hover:border-border border-transparent",
              )}
            >
              <AreaMark area={{ color, icon: i }} className="size-8" />
            </button>
          ))}
        </div>
      </Field>
      {!isNew && area.id && (
        <div className="flex items-center justify-between gap-4 border-t pt-4">
          <div>
            <div className="text-sm font-medium">{t("ar.remove")}</div>
            <div className="text-muted-foreground text-xs">{canRemove ? t("ar.removeHint") : removeHint}</div>
          </div>
          <button
            type="button"
            disabled={!canRemove}
            onClick={remove}
            className="text-destructive hover:bg-destructive/10 inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-sm disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <Trash2 className="size-4" />
            {t("ar.removeBtn")}
          </button>
        </div>
      )}
    </Section>
  );
}

function AreaFocus({ area, range }: { area: Area; range: Range }) {
  const { areas } = useAreas();
  const [f, setF] = useState<Focus>(area.focus);
  const dirty = JSON.stringify(f) !== JSON.stringify(area.focus);
  const save = async () => {
    await persist(areas.map((a) => (a.id === area.id ? { ...a, focus: f } : a)));
  };
  return (
    <Section
      title={t("set.focus")}
      description={t("ar.focusDesc", { name: areaName(area) })}
      footer={<SaveBar dirty={dirty} onSave={save} onDiscard={() => setF(area.focus)} />}
    >
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium">{t("set.wip")}</div>
            <div className="text-muted-foreground text-xs">{t("ar.wipHint")}</div>
          </div>
          <Switch checked={f.wipEnabled} label={t("set.wip")} onChange={(v) => setF({ ...f, wipEnabled: v })} />
        </div>
        <AnimatePresence initial={false}>
          {f.wipEnabled && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden"
            >
              <Stepper
                value={f.wipLimit}
                range={range.wipLimit}
                unit={t("set.projects")}
                onChange={(v) => setF({ ...f, wipLimit: v })}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <Field label={t("set.cooling")} hint={t("set.coolingHint")}>
        <Stepper
          value={f.coolingDays}
          range={range.coolingDays}
          unit={t("set.days")}
          onChange={(v) => setF({ ...f, coolingDays: v })}
        />
      </Field>
      <Field label={t("set.horizon")} hint={t("set.horizonHint")}>
        <Stepper
          value={f.deadlineHorizonDays}
          range={range.deadlineHorizonDays}
          unit={t("set.days")}
          onChange={(v) => setF({ ...f, deadlineHorizonDays: v })}
        />
      </Field>
    </Section>
  );
}
