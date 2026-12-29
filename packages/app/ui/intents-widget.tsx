"use client";
import { ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { ownStorage } from "@/lib/machine";
import { cn } from "@/lib/utils";
/* The Home's Intents widget: the area's intents, those waiting for the user first, with quick filters by where each
   stands. A divided one is a line with its progress, and opens to show its own. */
import { t } from "@/model/i18n";
import type { IntentView } from "@/model/intents";
import { type Standing, standing } from "@/model/intents";
import { ScrollBody } from "./App";
import type { useHomeData } from "./home-widgets";
import { Progress, STANDING_BAR, STANDINGS } from "./intent-split";
import { ago, grouped, NewIntent, RowLink, RowTitle, StateBadge } from "./intents";
import { madeByIs } from "./made-by";
import { ProjectImage } from "./projects";
import { QuickFilter, toggled, WidgetSearch } from "./tasks-widget";

type Home = ReturnType<typeof useHomeData>;

/* kept in this browser */
const SHOW = "forge-intents-widget-show";
const OPENED = "forge-intents-widget-opened";
function useKept(key: string, initial: string[]) {
  const [list, setList] = useState<string[]>(() => {
    try {
      const v = JSON.parse(ownStorage.getItem(key) ?? "null");
      return Array.isArray(v) ? v : initial;
    } catch {
      return initial;
    }
  });
  const keep = (next: string[]) => {
    setList(next);
    ownStorage.setItem(key, JSON.stringify(next));
  };
  return [list, keep] as const;
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function NewIntentAction({ home, locale }: { home: Home; locale: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("in.new")}
        title={t("in.new")}
        className="text-muted-foreground hover:text-foreground hover:bg-muted -my-1 inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors [&>svg]:size-3.5"
      >
        <Plus />
        <span className="@max-sm:hidden">{t("in.new")}</span>
      </button>
      {/* out of the grid, whose cells would hold the window inside the widget */}
      {createPortal(
        <NewIntent open={open} locale={locale} projects={home.d?.live ?? []} onClose={() => setOpen(false)} />,
        document.body,
      )}
    </>
  );
}

export function IntentsWidget({ home, locale }: { home: Home; locale: string }) {
  const [show, setShow] = useKept(SHOW, ["waiting", "running", "ready", "later"] satisfies Standing[]);
  const [opened, setOpened] = useKept(OPENED, []);
  const [ai, setAi] = useState(false); // only what an agent created
  const [text, setText] = useState("");
  if (!home.intents || !home.d) return null;
  const projects = new Map(home.d.live.map((p) => [p.id, p]));
  const active = home.intents.filter((i) => i.status === "active");
  const q = plain(text.trim());
  const says = (i: IntentView) => plain(`${i.id} ${i.title} ${projects.get(i.project)?.name ?? i.project}`).includes(q);
  /* A divided one is not counted: its own are the work, and it shows while one of them does. Found by its own title,
     it brings all of them. */
  const groups = grouped(active).map(({ intent, under }) => ({
    intent,
    all: under,
    found: under.filter((c) => says(c) || says(intent)),
  }));
  const works = groups.flatMap((g) => (g.all.length ? g.found : says(g.intent) ? [g.intent] : []));
  /* only the filters there are: one with no intent has no button, and would be on out of sight */
  const made = works.filter((i) => i.madeBy).length;
  const byAi = ai && made > 0;
  const filters = STANDINGS.filter((s) => active.some((i) => !i.children && standing(i) === s));
  const on = filters.filter((s) => show.includes(s));
  const isShown = (i: IntentView) => madeByIs(byAi ? "ai" : null, i.madeBy) && (!on.length || on.includes(standing(i)));
  const rows = groups.flatMap((g) => {
    if (!g.all.length) return says(g.intent) && isShown(g.intent) ? [{ ...g, under: [] }] : [];
    const under = g.found.filter(isShown);
    return under.length ? [{ ...g, under }] : [];
  });

  if (!active.length)
    return (
      <ScrollBody>
        <p className="text-muted-foreground text-sm">{t("in.empty")}</p>
      </ScrollBody>
    );
  return (
    <>
      {/* stays put: only the list scrolls */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-5 pb-2.5">
        {filters.map((s) => {
          const n = works.filter((i) => standing(i) === s).length;
          return (
            <QuickFilter
              key={s}
              on={show.includes(s)}
              dot={STANDING_BAR[s]}
              name={t(`iw.${s}`)}
              n={n}
              onClick={() => setShow(toggled(show, s))}
            />
          );
        })}
        {made > 0 && <QuickFilter on={byAi} dot="bg-primary" name={t("mb.only")} n={made} onClick={() => setAi(!ai)} />}
        <WidgetSearch value={text} onChange={setText} label={t("iw.search")} />
      </div>
      <ScrollBody>
        {!rows.length && <p className="text-muted-foreground py-2 text-sm">{t("iw.noMatch")}</p>}
        <ul className="space-y-1">
          {rows.map(({ intent, all, under }) => {
            const key = `${intent.project}/${intent.ref}`;
            const project = projects.get(intent.project);
            const open = !!q || opened.includes(key);
            return (
              <li key={key}>
                <div className="-mx-2 flex items-center">
                  <RowLink intent={intent} className="flex-1 gap-3 rounded-lg px-2 py-2">
                    {project && <ProjectImage p={project} className="size-8 shrink-0 rounded-lg text-[0.7rem]" />}
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="min-w-0 flex-1 basis-56">
                        <RowTitle intent={intent} className="font-medium" />
                        <span className="text-muted-foreground block truncate text-xs">
                          {project?.name ?? intent.project} · {ago(intent.last.at, locale)}
                        </span>
                      </span>
                      {all.length ? <Progress of={all} /> : <StateBadge intent={intent} quiet />}
                    </span>
                  </RowLink>
                  {all.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOpened(toggled(opened, key))}
                      disabled={!!q}
                      aria-expanded={open}
                      aria-label={t(open ? "in.fold" : "in.unfold", { id: intent.id })}
                      title={t(open ? "in.fold" : "in.unfold", { id: intent.id })}
                      className="text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring/40 grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg outline-none transition-colors focus-visible:ring-3 disabled:cursor-default"
                    >
                      <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
                    </button>
                  )}
                </div>
                {open && under.length > 0 && (
                  /* under the project's picture, tied by a line */
                  <ul className="ml-4 border-l pl-4">
                    {under.map((c) => (
                      <li key={c.ref}>
                        <RowLink intent={c} className="flex-wrap gap-x-3 gap-y-1 rounded-lg px-2 py-2">
                          <span className="min-w-0 flex-1 basis-56">
                            <RowTitle intent={c} />
                          </span>
                          <StateBadge intent={c} quiet />
                        </RowLink>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </ScrollBody>
    </>
  );
}
