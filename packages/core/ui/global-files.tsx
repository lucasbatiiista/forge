"use client";
/* The files of every project, and of none, in one page (/files): one part per project that has any, each with what its
   own tab does (files.tsx), so an item is also dragged from one project to another. The search looks in all of them, notes,
   tasks and intents included. */
import { t } from "@forge/shared";
import { FolderKanban, Plus, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { isLoose } from "./areas";
import {
  CODE,
  countOf,
  type Drag,
  dropped,
  FilesView,
  type Incoming,
  type Listing,
  labelOf,
  norm,
  Parts,
  PROJECT,
  partsIn,
  pasted,
  SearchBox,
  SortSelect,
  useAddFiles,
  useSort,
  useView,
  ViewToggle,
} from "./files";
import { useLive } from "./intents";
import { type Project, ProjectImage, useLooseProjects, useProjects } from "./projects";
import { MenuItem } from "./tasks";

const CLOSED = "forge-gfiles-closed";
const readClosed = () => {
  try {
    return new Set(JSON.parse(localStorage.getItem(CLOSED) ?? "[]") as string[]);
  } catch {
    return new Set<string>();
  }
};

export function GlobalFilesPage({ tick, locale }: { tick: unknown; locale: string }) {
  const { data: all } = useProjects(tick);
  const loose = useLooseProjects();
  const [q, setQ] = useState("");
  const query = norm(q.trim());
  const { data, load } = useLive<Record<string, Listing>>("/api/files", tick);
  const listings = data;
  const [view, setView] = useView();
  const [sort, setSort] = useSort();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [only, setOnly] = useState("all");
  const [chosen, setPart] = useState(PROJECT);
  const [closed, setClosed] = useState(readClosed);
  const add = useAddFiles(load);

  /* files waiting for the user to say where; none: they are chosen after the project */
  const [picking, setPicking] = useState(false);
  const waiting = useRef<Incoming[]>([]);
  const target = useRef("");
  const addButton = useRef<HTMLButtonElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const send = (id: string) => {
    setPicking(false);
    setPart(PROJECT); // where it will be
    const list = waiting.current;
    waiting.current = [];
    if (list.length) return void add(id, list, "");
    target.current = id;
    chooser.current?.click();
  };
  const receive = useCallback(
    (list: Incoming[]) => {
      if (!list.length) return;
      if (only !== "all") {
        setPart(PROJECT);
        return void add(only, list, "");
      }
      waiting.current = list;
      setPicking(true);
    },
    [only, add],
  );
  const stopPicking = useCallback(() => {
    waiting.current = [];
    setPicking(false);
  }, []);
  /* what is dropped outside a project's part, or pasted, asks where to go */
  useEffect(() => {
    const ofSystem = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const keep = (e: DragEvent) => {
      if (ofSystem(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!ofSystem(e)) return;
      e.preventDefault();
      void dropped(e.dataTransfer!).then(receive);
    };
    const paste = (e: ClipboardEvent) => {
      if ((e.target as Element | null)?.closest?.("input, textarea, [contenteditable=true]")) return;
      const list = [...(e.clipboardData?.files ?? [])];
      if (!list.length) return;
      e.preventDefault();
      receive(pasted(list));
    };
    window.addEventListener("dragover", keep);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragover", keep);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  }, [receive]);

  const projects = useMemo(() => {
    if (!all) return [];
    const rank = new Map(all.order.map((id, i) => [id, i]));
    const at = (id: string) => rank.get(id) ?? 1e6;
    return all.projects.filter((p) => p.status !== "archived").sort((a, b) => at(a.id) - at(b.id));
  }, [all]);
  if (!all || !listings) return null;

  const scopes = [...loose, ...projects];
  const both = partsIn(scopes.flatMap((p) => listings[p.id] ?? []));
  const part = both.includes(chosen) ? chosen : PROJECT;
  const filesOf = (p: Project) => (listings[p.id] ? countOf(listings[p.id]!) : 0);
  /* a project with only its own settings and activity has nothing to look for */
  const matches = (p: Project) => {
    const l = listings[p.id];
    if (!l) return false;
    if (query)
      return [...l.entries, ...l.places].some(
        (e) => !/^:[a-z]+$/.test(e.path) && norm(`${labelOf(e)} ${e.path.split("/").at(-1)}`).includes(query),
      );
    if (part === CODE) return l.places.some((e) => e.path === CODE);
    return l.entries.length > 0 || l.places.some((e) => /^:(notes|tasks|intents)$/.test(e.path));
  };
  const parts = scopes.filter((p) => (only === "all" || p.id === only) && matches(p));
  const seen = query ? scopes : scopes.filter(matches);
  const total = seen.reduce((n, p) => n + filesOf(p), 0);
  const withFiles = seen.filter((p) => !isLoose(p.id)).length;
  const toggle = (id: string) => {
    const next = new Set(closed);
    if (!next.delete(id)) next.add(id);
    localStorage.setItem(CLOSED, JSON.stringify([...next]));
    setClosed(next);
  };
  const askWhere = () => (only === "all" ? setPicking(true) : send(only));

  return (
    <div className="space-y-6">
      <input
        ref={chooser}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const list = [...(e.target.files ?? [])].map((file) => ({ file, folder: "" }));
          e.target.value = "";
          void add(target.current, list, "");
        }}
      />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{t("nav.files")}</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {part === CODE
              ? t("gf.leadCode")
              : total === 0
                ? t("gf.leadNone")
                : total === 1
                  ? t("gf.leadOne")
                  : withFiles > 1
                    ? t("gf.lead", { total, projects: withFiles })
                    : withFiles === 1
                      ? t("gf.leadOneProj", { total })
                      : t("fl.count", { n: total })}
          </p>
        </div>
        <Button ref={addButton} size="sm" onClick={askWhere}>
          <Plus />
          {t("fl.add")}
        </Button>
        <Popover
          open={picking}
          onClose={stopPicking}
          anchor={addButton}
          width={260}
          align="end"
          className="rounded-xl p-1"
        >
          <div className="text-muted-foreground px-2.5 pt-2 pb-1 text-xs font-semibold">{t("gf.pick")}</div>
          <div className="min-h-0 overflow-y-auto">
            {scopes.map((p) => (
              <MenuItem
                key={p.id}
                icon={<ProjectImage p={p} className="size-5 rounded text-[0.5rem]" />}
                onClick={() => send(p.id)}
              >
                <span className="truncate">{p.name}</span>
              </MenuItem>
            ))}
          </div>
        </Popover>
      </div>

      <Parts
        all={both}
        value={query ? null : part}
        onChange={(c) => {
          setQ("");
          setPart(c);
        }}
      />

      {total === 0 && !query && only === "all" && !parts.length ? (
        <button
          type="button"
          onClick={askWhere}
          className="hover:border-primary/50 hover:bg-primary/5 flex w-full cursor-pointer flex-col items-center gap-3 rounded-2xl border border-dashed px-6 py-20 text-center transition-colors"
        >
          <span className="bg-primary/10 text-primary grid size-12 place-items-center rounded-2xl">
            <Upload className="size-6" />
          </span>
          <span className="font-semibold">{t("gf.none")}</span>
          <span className="text-muted-foreground max-w-md text-sm">{t("fl.emptyBody")}</span>
        </button>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox value={q} onChange={setQ} className="h-10" />
            <div className="mr-auto w-56">
              <Select
                value={only}
                onChange={setOnly}
                ariaLabel={t("gt.project")}
                options={[
                  {
                    value: "all",
                    label: (
                      <span className="flex items-center gap-2">
                        <FolderKanban className="text-muted-foreground size-4 shrink-0" />
                        {t("gt.allProjects")}
                      </span>
                    ),
                  },
                  ...scopes.map((p) => ({
                    value: p.id,
                    label: (
                      <span className="flex items-center gap-2">
                        <ProjectImage p={p} className="size-4 shrink-0 rounded text-[0.45rem]" />
                        <span className="truncate">{p.name}</span>
                        <span className="text-muted-foreground ml-auto text-xs tabular-nums">{filesOf(p) || ""}</span>
                      </span>
                    ),
                  })),
                ]}
              />
            </div>
            <SortSelect value={sort} onChange={setSort} />
            <ViewToggle value={view} onChange={setView} />
          </div>
          {parts.length ? (
            <div className="space-y-8">
              {parts.map((p) => (
                <FilesView
                  key={`${p.id}${part}`}
                  projectId={p.id}
                  tick={tick}
                  locale={locale}
                  shared={{
                    scope: p,
                    part,
                    listing: listings[p.id]!,
                    reload: load,
                    q,
                    setQ,
                    view,
                    sort,
                    setSort,
                    drag,
                    setDrag,
                    others: scopes.filter((x) => x.id !== p.id),
                    closed: !query && closed.has(p.id),
                    onToggle: () => toggle(p.id),
                  }}
                />
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground rounded-xl border border-dashed py-12 text-center text-sm">
              {query ? t("fl.noResults") : t("gf.none")}
            </p>
          )}
        </>
      )}
    </div>
  );
}
