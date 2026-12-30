"use client";
import {
  ChevronRight,
  ExternalLink,
  FilePlus,
  FileText,
  FolderKanban,
  FolderPlus,
  Loader2,
  Maximize2,
  NotebookPen,
  Search,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
/* Global Notes (/notes): the same framed folder-tree + full-width editor workspace as a project's Notes tab,
   organized by project on the left (respecting the project filter and full-text search) and editing live on the
   right without leaving /notes. Clicking "Open in project" (or opening a note from Home/Overview) stays seamless. */
import { call } from "@/lib/engine";
import { ownStorage } from "@/lib/machine";
import { cn } from "@/lib/utils";
import { t } from "@/model/i18n";
import { afterReading, edgeSpeed, emptyNotice, type Listed, listedProjects, placesToCreate } from "@/model/note-list";
import { navTo } from "./crumbs";
import { MadeBy, type Maker, MakerSelect, madeByIs, makerName } from "./made-by";
import {
  buildTree,
  canDropIntoDir,
  clearNoteDrag,
  freeName,
  freeNote,
  getNoteDrag,
  join,
  Mark,
  makerOf,
  moveInto,
  NoteEditor,
  type NoteEntry,
  type NoteHit,
  type NoteTransfer,
  noteUrl,
  openNote,
  parentOf,
  Tree,
  titleOf,
  useFillHeight,
} from "./notes";
import { isGeneral, type Project, ProjectImage, useLooseProjects, useProjects } from "./projects";

type Selected = { projectId: string; path: string };

export function GlobalNotesPage({ tick, locale }: { tick: unknown; locale: string }) {
  const { data: projData } = useProjects(tick);
  const [lists, setLists] = useState<Record<string, Listed<NoteEntry>>>({});
  const trees = useMemo<Record<string, NoteEntry[]>>(
    () => Object.fromEntries(Object.entries(lists).map(([id, l]) => [id, l.entries])),
    [lists],
  );
  const [loaded, setLoaded] = useState(false);

  const projects = useMemo(() => {
    if (!projData) return [];
    const rank = new Map(projData.order.map((id, i) => [id, i]));
    return projData.projects
      .filter((p) => p.status !== "archived")
      .map((p, i) => ({ p, i }))
      .sort((a, b) => (rank.get(a.p.id) ?? 1e6 + a.i) - (rank.get(b.p.id) ?? 1e6 + b.i))
      .map((x) => x.p);
  }, [projData]);

  const loose = useLooseProjects();
  const scopes = useMemo(() => [...loose, ...projects], [loose, projects]);
  const scopeIdsKey = scopes.map((p) => p.id).join(",");

  const readings = useRef(0);
  const shown = useRef<Record<string, number>>({}); // the reading that each project shows
  const load = useCallback(async (ids: string[]) => {
    const reading = ++readings.current;
    const answers = await Promise.all(
      ids.map(async (id) => [id, await call("note.list", { project: id }).catch(() => null)] as const),
    );
    /* an older answer that comes late would bring back a warning that is gone */
    const fresh = answers.filter(([id]) => (shown.current[id] ?? 0) < reading);
    for (const [id] of fresh) shown.current[id] = reading;
    setLists((prev) => ({
      ...prev,
      ...Object.fromEntries(fresh.map(([id, answer]) => [id, afterReading(prev[id], answer)])),
    }));
  }, []);
  const loadProject = useCallback((pid: string) => load([pid]), [load]);

  const loadAll = useCallback(async () => {
    await load(scopes.map((p) => p.id));
    setLoaded(true);
  }, [scopeIdsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const readFailed = () => load(scopes.filter((p) => lists[p.id]?.failed).map((p) => p.id));

  useEffect(() => {
    loadAll();
  }, [loadAll, tick]);

  const [projectId, setProjectId] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [maker, setMaker] = useState<Maker | null>(null);
  const [hitsByProject, setHitsByProject] = useState<Record<string, NoteHit[]> | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [titleFocus, setTitleFocus] = useState<Selected | null>(null);
  const [renaming, setRenaming] = useState<{ projectId: string; path: string } | null>(null);
  const [creating, setCreating] = useState<NoteEntry["kind"] | null>(null);
  const [picking, setPicking] = useState<NoteEntry["kind"] | null>(null); // what waits for its project
  const noteAnchor = useRef<HTMLButtonElement>(null);
  const folderAnchor = useRef<HTMLButtonElement>(null);
  const bodyFocus = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [receiving, setReceiving] = useState<string[]>([]); // projects that something is being moved to
  const list = useEdgeScroll(dragging);

  /* collapsed projects and expanded folders per project, persisted in localStorage */
  const [closedProjects, setClosedProjects] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(ownStorage.getItem("forge-gnotes-closed-proj") ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      ownStorage.setItem("forge-gnotes-closed-proj", JSON.stringify([...closedProjects]));
    } catch {}
  }, [closedProjects]);
  const toggleProject = (pid: string) =>
    setClosedProjects((s) => {
      const n = new Set(s);
      if (n.has(pid)) n.delete(pid);
      else n.add(pid);
      return n;
    });

  const [openFolders, setOpenFolders] = useState<Record<string, Set<string>>>(() => {
    try {
      const raw = JSON.parse(ownStorage.getItem("forge-gnotes-folders") ?? "{}") as Record<string, string[]>;
      return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, new Set(v)]));
    } catch {
      return {};
    }
  });
  const saveFolders = (next: Record<string, Set<string>>) => {
    try {
      ownStorage.setItem(
        "forge-gnotes-folders",
        JSON.stringify(Object.fromEntries(Object.entries(next).map(([k, v]) => [k, [...v]]))),
      );
    } catch {}
  };
  const toggleFolder = (pid: string, path: string) =>
    setOpenFolders((prev) => {
      const cur = new Set(prev[pid] ?? []);
      if (cur.has(path)) cur.delete(path);
      else cur.add(path);
      const next = { ...prev, [pid]: cur };
      saveFolders(next);
      return next;
    });
  const ensureFolderOpen = (pid: string, dir: string) => {
    if (!dir) return;
    const parts = dir.split("/");
    setOpenFolders((prev) => {
      const cur = new Set(prev[pid] ?? []);
      let changed = false;
      for (let i = 0; i < parts.length; i++) {
        const p = parts.slice(0, i + 1).join("/");
        if (!cur.has(p)) {
          cur.add(p);
          changed = true;
        }
      }
      if (!changed) return prev;
      const next = { ...prev, [pid]: cur };
      saveFolders(next);
      return next;
    });
  };

  /* unfold folders of the currently selected note */
  useEffect(() => {
    if (!selected) return;
    ensureFolderOpen(selected.projectId, parentOf(selected.path));
    setClosedProjects((s) => {
      if (!s.has(selected.projectId)) return s;
      const n = new Set(s);
      n.delete(selected.projectId);
      return n;
    });
  }, [selected?.projectId, selected?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  const visibleProjects = useMemo(() => placesToCreate(scopes, projectId), [scopes, projectId]);
  /* until the projects come, only what is loose was read */
  const allRead = !!projData && visibleProjects.every((p) => lists[p.id]);
  const notice = projData ? emptyNotice(scopes, lists, projectId) : null;
  const failedKey = visibleProjects.map((p) => lists[p.id]?.failed ?? "").join(); // what is read again may be found

  /* full-text accent-insensitive search across visible scopes (standalone + projects) */
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHitsByProject(null);
      return;
    }
    let current = true; // an answer that comes after the search was cleared would bring its list back
    const h = setTimeout(async () => {
      const pairs = await Promise.all(
        visibleProjects.map(async (p) => {
          try {
            const d = await call("note.search", { project: p.id, query: q });
            return [p.id, d.hits] as const;
          } catch {
            return [p.id, [] as NoteHit[]] as const;
          }
        }),
      );
      if (current) setHitsByProject(Object.fromEntries(pairs));
    }, 180);
    return () => {
      current = false;
      clearTimeout(h);
    };
  }, [query, scopeIdsKey, projectId, failedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /* auto-select the most recently edited note among visible scopes when nothing valid is selected */
  const noteCountFor = (pid: string) => (trees[pid] ?? []).filter((e) => e.kind === "note").length;
  const totalNotes = useMemo(() => scopes.reduce((sum, p) => sum + noteCountFor(p.id), 0), [scopes, trees]);
  const projectsWithNotes = useMemo(() => projects.filter((p) => noteCountFor(p.id) > 0).length, [projects, trees]);

  const selectedExists =
    !!selected &&
    visibleProjects.some((p) => p.id === selected.projectId) &&
    (trees[selected.projectId] ?? []).some((e) => e.kind === "note" && e.path === selected.path);

  useEffect(() => {
    if (!loaded || selectedExists) return;
    const all: { projectId: string; path: string; mtime: number }[] = [];
    for (const p of visibleProjects) {
      for (const e of trees[p.id] ?? [])
        if (e.kind === "note") all.push({ projectId: p.id, path: e.path, mtime: e.mtime });
    }
    if (!all.length) {
      if (selected) setSelected(null);
      return;
    }
    all.sort((a, b) => b.mtime - a.mtime);
    setSelected({ projectId: all[0]!.projectId, path: all[0]!.path });
  }, [loaded, selectedExists, visibleProjects, trees]); // eslint-disable-line react-hooks/exhaustive-deps

  /* CRUD actions scoped to a project */
  const newNote = async (pid: string, dir = "") => {
    if (creating) return;
    setCreating("note");
    const entries = trees[pid] ?? [];
    try {
      const { path } = await call("note.create", {
        project: pid,
        ...freeNote(entries, dir, t("nt.untitled")),
        body: "",
      });
      await loadProject(pid);
      ensureFolderOpen(pid, dir);
      setTitleFocus({ projectId: pid, path });
      setSelected({ projectId: pid, path });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setCreating(null);
    }
  };

  const newFolder = async (pid: string, dir = "") => {
    if (creating) return;
    setCreating("folder");
    const entries = trees[pid] ?? [];
    const path = freeName(entries, dir, t("nt.newFolder"), "");
    try {
      await call("note.folder", { project: pid, path });
      await loadProject(pid);
      ensureFolderOpen(pid, dir);
      setClosedProjects((s) => {
        if (!s.has(pid)) return s;
        const n = new Set(s);
        n.delete(pid);
        return n;
      });
      /* what is found is a list of notes only: the folder would not be in it */
      setQuery("");
      setMaker(null);
      setRenaming({ projectId: pid, path });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setCreating(null);
    }
  };

  const move = async (pid: string, from: string, to: string, nextOrder?: string[], name?: string) => {
    if (from === to && !nextOrder && !name) return true;
    try {
      if (from === to && nextOrder && !name) {
        const res = await call("note.order", {
          project: pid,
          dir: parentOf(to),
          order: nextOrder,
        });
        setLists((prev) => {
          const now = prev[pid];
          return now ? { ...prev, [pid]: { ...now, order: res.order } } : prev;
        });
        return true;
      }
      const now = await call("note.move", {
        project: pid,
        from,
        to,
        title: name,
        ...(nextOrder ? { order: nextOrder } : {}),
      });
      await loadProject(pid);
      if (selected && selected.projectId === pid && (selected.path === from || selected.path.startsWith(`${from}/`))) {
        setSelected({ projectId: pid, path: now.path + selected.path.slice(from.length) });
      }
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };

  const transfer: NoteTransfer = async (fromProject, from, toProject, to, nextOrder) => {
    if (fromProject === toProject) return move(fromProject, from, to, nextOrder);
    setReceiving((now) => [...now, toProject]);
    try {
      await call("note.transfer", {
        fromProject,
        toProject,
        from,
        to,
        ...(nextOrder ? { order: nextOrder } : {}),
      });
      await load([fromProject, toProject]); // together: between one and the other, all could seem empty
      setClosedProjects((s) => {
        if (!s.has(toProject)) return s;
        const n = new Set(s);
        n.delete(toProject);
        return n;
      });
      ensureFolderOpen(toProject, parentOf(to));
      if (
        selected &&
        selected.projectId === fromProject &&
        (selected.path === from || selected.path.startsWith(`${from}/`))
      ) {
        setSelected({ projectId: toProject, path: to + selected.path.slice(from.length) });
      }
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setReceiving((now) => now.filter((id) => id !== toProject));
    }
  };

  const remove = async (pid: string, path: string, kind: "note" | "folder") => {
    const name = titleOf(trees[pid] ?? [], path);
    try {
      const r = await call("note.delete", { project: pid, path });
      await loadProject(pid);
      if (selected && selected.projectId === pid && (selected.path === path || selected.path.startsWith(`${path}/`))) {
        setSelected(null);
      }
      toast(t(kind === "note" ? "nt.deleted" : "nt.folderDeleted", { name }), {
        action: {
          label: t("toast.undo"),
          onClick: () => {
            call("note.restore", { project: pid, trash: r.trash, path: r.path })
              .then(() => loadProject(pid))
              .catch((e) => toast.error((e as Error).message));
          },
        },
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const places = placesToCreate(scopes, projectId);
  const createIn = (kind: NoteEntry["kind"], pid: string) => {
    setPicking(null);
    /* the project in the filter may be out of the area seen: what is made elsewhere would not show */
    if (pid !== projectId) setProjectId("all");
    if (kind === "note") newNote(pid);
    else newFolder(pid);
  };
  const create = (kind: NoteEntry["kind"]) => {
    if (places.length === 1) createIn(kind, places[0]!.id);
    else setPicking((now) => (now === kind ? null : kind));
  };

  const clearAll = () => {
    setProjectId("all");
    setQuery("");
    setMaker(null);
  };
  const filterChips: { key: string; label: string; values: string; clear: () => void }[] = [];
  if (projectId !== "all") {
    const p = scopes.find((x) => x.id === projectId);
    if (p) filterChips.push({ key: "proj", label: t("gt.project"), values: p.name, clear: () => setProjectId("all") });
  }
  if (query.trim())
    filterChips.push({ key: "q", label: t("tf.text"), values: `“${query.trim()}”`, clear: () => setQuery("") });
  if (maker)
    filterChips.push({ key: "mb", label: t("mb.title"), values: makerName(maker), clear: () => setMaker(null) });

  const projectOptions = [
    {
      value: "all",
      label: (
        <span className="flex items-center gap-2">
          <FolderKanban className="text-muted-foreground size-4 shrink-0" />
          <span>{t("gt.allProjects")}</span>
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">{totalNotes}</span>
        </span>
      ),
    },
    ...scopes.map((p) => ({
      value: p.id,
      label: (
        <span className="flex items-center gap-2">
          <ProjectImage p={p} className="size-4 shrink-0 rounded text-[0.45rem]" />
          <span className="truncate">{p.name}</span>
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">{noteCountFor(p.id)}</span>
        </span>
      ),
    })),
  ];

  const frame = useFillHeight(loaded && filterChips.length >= 0);
  const selectedProject = selected ? (scopes.find((p) => p.id === selected.projectId) ?? null) : null;
  /* by who created them, the notes are a list, as in a search */
  const found: Record<string, NoteHit[]> | null = maker
    ? Object.fromEntries(
        visibleProjects.map((p) => [
          p.id,
          (trees[p.id] ?? []).flatMap((e): NoteHit[] => {
            if (e.kind !== "note" || !madeByIs(maker, e.madeBy)) return [];
            const hit = hitsByProject?.[p.id]?.find((h) => h.path === e.path);
            if (hitsByProject && !hit) return [];
            return [
              hit ?? { path: e.path, title: e.title ?? titleOf([], e.path), line: 0, snippet: "", inTitle: true },
            ];
          }),
        ]),
      )
    : hitsByProject;
  const totalSearchHits = found ? Object.values(found).reduce((a, b) => a + b.length, 0) : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{t("nav.notes")}</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {totalNotes === 1
              ? t("gn.leadOne")
              : projectsWithNotes === 0
                ? t("gn.leadAll", { total: totalNotes })
                : projectsWithNotes === 1
                  ? t("gn.leadOneProj", { total: totalNotes })
                  : t("gn.lead", { total: totalNotes, projects: projectsWithNotes })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button ref={noteAnchor} size="sm" disabled={!!creating} onClick={() => create("note")}>
            {creating === "note" ? <Loader2 className="animate-spin" /> : <FilePlus />}
            {t("nt.new")}
          </Button>
          <Button ref={folderAnchor} size="sm" variant="outline" disabled={!!creating} onClick={() => create("folder")}>
            {creating === "folder" ? <Loader2 className="animate-spin" /> : <FolderPlus />}
            {t("nt.newFolder")}
          </Button>
          {/* one for both buttons: the one that closes would still show beside the one that opens */}
          <PlacePicker
            open={!!picking}
            onClose={() => setPicking(null)}
            anchor={picking === "folder" ? folderAnchor : noteAnchor}
            places={places}
            onPick={(pid) => picking && createIn(picking, pid)}
          />
        </div>
      </div>

      {/* toolbar: search + project filter */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder={t("gn.searchPh")}
            className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-9 w-full rounded-lg border pr-8 pl-9 text-sm outline-none focus-visible:ring-3"
          />
          {query && (
            <button
              type="button"
              aria-label={t("tf.clear")}
              onClick={() => setQuery("")}
              className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 grid size-5 -translate-y-1/2 cursor-pointer place-items-center rounded"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <div className="w-56">
          <Select value={projectId} onChange={setProjectId} options={projectOptions} ariaLabel={t("gt.project")} />
        </div>
        <MakerSelect value={maker} onChange={setMaker} />
        {filterChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {filterChips.map((c) => (
              <span
                key={c.key}
                className="bg-card inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border pr-1 pl-2.5 text-xs shadow-xs"
              >
                <span className="text-muted-foreground shrink-0">{c.label}:</span>
                <span className="truncate font-medium">{c.values}</span>
                <button
                  type="button"
                  aria-label={t("tf.remove", { name: c.label })}
                  onClick={c.clear}
                  className="text-muted-foreground hover:text-foreground hover:bg-muted grid size-5 shrink-0 cursor-pointer place-items-center rounded-md"
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={clearAll}
              className="text-muted-foreground hover:text-foreground cursor-pointer text-xs underline-offset-2 hover:underline"
            >
              {t("tf.clearAll")}
            </button>
          </div>
        )}
      </div>

      {/* framed full-height workspace: project+folder tree on the left, live full-width editor on the right */}
      <div
        ref={frame.ref}
        style={{ height: frame.height }}
        className="bg-card flex min-h-[28rem] flex-col overflow-hidden rounded-2xl border shadow-xs md:flex-row"
      >
        <aside
          className={cn(
            "bg-muted/30 flex shrink-0 flex-col max-md:max-h-60 max-md:border-b md:w-72 md:border-r",
            notice === "all" && "hidden", // the notice takes the whole frame
          )}
        >
          <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-2">
            {loaded && found && visibleProjects.some((p) => lists[p.id]?.failed) && (
              <UnreadNotice text={t("gn.unreadFound")} onReadAgain={readFailed} className="px-2.5 pt-1 pb-2" />
            )}
            {!loaded ? null : found && notice !== "project" ? (
              totalSearchHits === 0 ? (
                <p className="text-muted-foreground px-2.5 py-3 text-sm">{t("nt.noResults")}</p>
              ) : (
                <div className="space-y-3">
                  {visibleProjects.map((p) => {
                    const hits = found[p.id] ?? [];
                    if (!hits.length) return null;
                    return (
                      <div key={p.id} className="space-y-1">
                        <div className="text-muted-foreground flex items-center gap-2 px-2 py-1 text-xs font-semibold">
                          <ProjectImage p={p} className="size-4 shrink-0 rounded text-[0.45rem]" />
                          <span className="truncate">{p.name}</span>
                          <span className="ml-auto tabular-nums">{hits.length}</span>
                        </div>
                        <ul className="space-y-0.5">
                          {hits.map((h) => {
                            const active = selected?.projectId === p.id && selected?.path === h.path;
                            return (
                              <li key={h.path}>
                                <button
                                  type="button"
                                  onClick={() => setSelected({ projectId: p.id, path: h.path })}
                                  className={cn(
                                    "hover:bg-muted w-full cursor-pointer rounded-lg px-2.5 py-1.5 text-left transition-colors",
                                    active && "bg-primary/10",
                                  )}
                                >
                                  <span className="flex items-center gap-2 text-sm">
                                    <FileText
                                      className={cn(
                                        "size-3.5 shrink-0",
                                        active ? "text-primary" : "text-muted-foreground",
                                      )}
                                    />
                                    <span className={cn("truncate", active && "font-medium")}>
                                      <Mark text={h.title} q={query} />
                                    </span>
                                    <MadeBy by={makerOf(trees[p.id] ?? [], h.path)} />
                                  </span>
                                  {parentOf(h.path) && (
                                    <span className="text-muted-foreground block truncate pl-5.5 text-[0.7rem]">
                                      {parentOf(h.path).split("/").join(" / ")}
                                    </span>
                                  )}
                                  {h.snippet && (
                                    <span className="text-muted-foreground line-clamp-2 pl-5.5 text-xs">
                                      <Mark text={h.snippet} q={query} />
                                    </span>
                                  )}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              <div className="space-y-2.5">
                {listedProjects(scopes, lists, projectId, (id) => dragging || receiving.includes(id)).map((p) => {
                  const entries = trees[p.id] ?? [];
                  const tree = buildTree(entries, locale, lists[p.id]?.order);
                  const count = entries.filter((e) => e.kind === "note").length;
                  const open = !closedProjects.has(p.id);
                  return (
                    <ProjectTreeSection
                      key={p.id}
                      project={p}
                      entries={entries}
                      tree={tree}
                      count={count}
                      failed={lists[p.id]?.failed ?? null}
                      onReadAgain={readFailed}
                      saysEmpty={p.id === projectId}
                      onDragging={setDragging}
                      open={open}
                      onToggle={() => toggleProject(p.id)}
                      openFolders={openFolders[p.id] ?? new Set()}
                      onToggleFolder={(path) => toggleFolder(p.id, path)}
                      current={selected?.projectId === p.id ? selected.path : undefined}
                      locale={locale}
                      renaming={renaming?.projectId === p.id ? renaming.path : null}
                      setRenaming={(path) => setRenaming(path ? { projectId: p.id, path } : null)}
                      onNewNote={(dir) => newNote(p.id, dir)}
                      onNewFolder={(dir) => newFolder(p.id, dir)}
                      onMove={(from, to, nextOrder, name) => move(p.id, from, to, nextOrder, name)}
                      onTransfer={transfer}
                      onRemove={(path, kind) => remove(p.id, path, kind)}
                      onSelect={(path) => setSelected({ projectId: p.id, path })}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected && selectedProject && selectedExists ? (
            <NoteEditor
              key={`${selected.projectId}/${selected.path}`}
              projectId={selected.projectId}
              path={selected.path}
              tick={tick}
              entries={trees[selected.projectId] ?? []}
              bodyFocus={bodyFocus}
              focusTitle={titleFocus?.projectId === selected.projectId && titleFocus?.path === selected.path}
              onTitleFocused={() => setTitleFocus(null)}
              onRename={(name) => move(selected.projectId, selected.path, selected.path, undefined, name)}
              onDelete={() => remove(selected.projectId, selected.path, "note")}
              prefix={
                <span className="inline-flex shrink-0 items-center gap-1.5">
                  <ProjectImage p={selectedProject} className="size-4 rounded-[4px] text-[0.42rem]" />
                  <span className="max-w-32 truncate font-medium">{selectedProject.name}</span>
                </span>
              }
              extraActions={
                <>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    title={t("gn.openModal")}
                    aria-label={t("gn.openModal")}
                    onClick={() => openNote(selected.projectId, selected.path)}
                  >
                    <Maximize2 />
                  </Button>
                  {!isGeneral(selected.projectId) && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title={t("gn.openProject")}
                      aria-label={t("gn.openProject")}
                      onClick={() => navTo(noteUrl(selected.projectId, selected.path))}
                    >
                      <ExternalLink />
                    </Button>
                  )}
                </>
              }
            />
          ) : !allRead ? null : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
              <NotebookPen className="text-muted-foreground size-8 opacity-50" />
              {visibleProjects.some((p) => lists[p.id]?.failed) ? (
                <p className="text-muted-foreground max-w-sm text-sm">{t("gn.unreadAside")}</p>
              ) : (
                <>
                  <div className="text-sm font-medium">{t("nt.emptyTitle")}</div>
                  <p className="text-muted-foreground max-w-sm text-sm">
                    {notice === "project" ? t("gn.emptyProject", { project: visibleProjects[0]!.name }) : t("gn.empty")}
                  </p>
                </>
              )}
              <Button size="sm" disabled={!!creating} onClick={() => create("note")}>
                <FilePlus />
                {t("nt.new")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* during a drag, the list scrolls by itself with the pointer near its top or bottom, also when it is held still */
function useEdgeScroll(dragging: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!dragging) return;
    let at: { x: number; y: number } | null = null;
    let last = performance.now();
    const follow = (e: DragEvent) => {
      at = { x: e.clientX, y: e.clientY };
    };
    const step = (now: number) => {
      const seconds = Math.min(now - last, 50) / 1000;
      last = now;
      const el = ref.current;
      if (el && at) {
        const r = el.getBoundingClientRect();
        const speed = edgeSpeed(at.y, Math.max(r.top, 0), Math.min(r.bottom, window.innerHeight));
        if (speed && at.x >= r.left && at.x <= r.right) el.scrollTop += speed * seconds;
      }
      frame = requestAnimationFrame(step);
    };
    let frame = requestAnimationFrame(step);
    window.addEventListener("dragenter", follow, true);
    window.addEventListener("dragover", follow, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("dragenter", follow, true);
      window.removeEventListener("dragover", follow, true);
    };
  }, [dragging]);
  return ref;
}

/* where a new note or folder goes: the "No project" of each area first, then the projects */
function PlacePicker({
  open,
  onClose,
  anchor,
  places,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  anchor: React.RefObject<HTMLButtonElement | null>;
  places: Project[];
  onPick: (projectId: string) => void;
}) {
  const row = (p: Project) => (
    <li key={p.id}>
      <button
        type="button"
        onClick={() => onPick(p.id)}
        className="hover:bg-muted flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors"
      >
        <ProjectImage p={p} className="size-5 shrink-0 rounded text-[0.5rem]" />
        <span className="truncate">{p.name}</span>
      </button>
    </li>
  );
  const projects = places.filter((p) => !isGeneral(p.id));
  return (
    <Popover open={open} onClose={onClose} anchor={anchor} width={250} align="end">
      <div className="overflow-y-auto p-2">
        <div className="text-muted-foreground px-2 py-1.5 text-[0.68rem] font-semibold tracking-wide uppercase">
          {t("gt.pickProject")}
        </div>
        <ul className="space-y-0.5">
          {places.filter((p) => isGeneral(p.id)).map(row)}
          {projects.length > 0 && <li className="my-1 border-t" aria-hidden="true" />}
          {projects.map(row)}
        </ul>
      </div>
    </Popover>
  );
}

/** Notes that could not be read, and the way to read them again. */
function UnreadNotice({ text, onReadAgain, className }: { text: string; onReadAgain: () => void; className: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs", className)}>
      <p className="text-warning">{text}</p>
      <button
        type="button"
        onClick={onReadAgain}
        className="cursor-pointer font-medium underline-offset-2 hover:underline"
      >
        {t("gn.again")}
      </button>
    </div>
  );
}

function ProjectTreeSection({
  project,
  entries,
  tree,
  count,
  failed,
  onReadAgain,
  saysEmpty,
  onDragging,
  open,
  onToggle,
  openFolders,
  onToggleFolder,
  current,
  locale,
  renaming,
  setRenaming,
  onNewNote,
  onNewFolder,
  onMove,
  onTransfer,
  onRemove,
  onSelect,
}: {
  project: Project;
  entries: NoteEntry[];
  tree: ReturnType<typeof buildTree>;
  count: number;
  failed: Listed<NoteEntry>["failed"];
  onReadAgain: () => void;
  saysEmpty: boolean; // an empty one that is there only for a drag is just its name
  onDragging: (on: boolean) => void;
  open: boolean;
  onToggle: () => void;
  openFolders: Set<string>;
  onToggleFolder: (p: string) => void;
  current?: string;
  locale: string;
  renaming: string | null;
  setRenaming: (p: string | null) => void;
  onNewNote: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  onMove: (from: string, to: string, order?: string[], title?: string) => Promise<boolean>;
  onTransfer: NoteTransfer;
  onRemove: (path: string, kind: "note" | "folder") => void;
  onSelect: (path: string) => void;
}) {
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const [over, setOver] = useState(false);
  const opener = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearOpener = () => {
    if (opener.current) {
      clearTimeout(opener.current);
      opener.current = null;
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    const drag = getNoteDrag();
    if (!canDropIntoDir(drag, "", project.id, true)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    setOver(true);
    if (!open && !opener.current)
      opener.current = setTimeout(() => {
        onToggle();
        opener.current = null;
      }, 500);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) return;
    setOver(false);
    clearOpener();
  };
  const handleDrop = (e: React.DragEvent) => {
    setOver(false);
    clearOpener();
    const drag = getNoteDrag();
    if (!drag || !canDropIntoDir(drag, "", project.id, true)) return;
    e.preventDefault();
    e.stopPropagation();
    clearNoteDrag();
    onTransfer(drag.projectId, drag.path, project.id, moveInto(drag.path, "")).then((ok) => {
      if (ok && !open) onToggle();
    });
  };

  return (
    <div>
      <div
        onContextMenu={(e) => {
          e.preventDefault();
          setCtx({ x: e.clientX, y: e.clientY });
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "group/proj flex items-center gap-1 rounded-lg px-1.5 py-1 transition-colors",
          over ? "bg-primary/15 ring-primary/50 ring-1" : "hover:bg-muted/70",
        )}
      >
        <button
          type="button"
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
        >
          <ChevronRight
            className={cn("text-muted-foreground size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          />
          <ProjectImage p={project} className="size-4.5 shrink-0 rounded-[5px] text-[0.45rem]" />
          <span className="truncate text-xs font-semibold">{project.name}</span>
          <span className="text-muted-foreground shrink-0 text-[0.7rem] tabular-nums">{count}</span>
        </button>
        <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover/proj:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            title={t("nt.new")}
            aria-label={`${project.name} · ${t("nt.new")}`}
            onClick={() => onNewNote("")}
            className="text-muted-foreground hover:text-foreground hover:bg-background grid size-6 cursor-pointer place-items-center rounded-md"
          >
            <FilePlus className="size-3.5" />
          </button>
          <button
            type="button"
            title={t("nt.newFolder")}
            aria-label={`${project.name} · ${t("nt.newFolder")}`}
            onClick={() => onNewFolder("")}
            className="text-muted-foreground hover:text-foreground hover:bg-background grid size-6 cursor-pointer place-items-center rounded-md"
          >
            <FolderPlus className="size-3.5" />
          </button>
        </span>
      </div>
      <ProjectContextMenu
        at={ctx}
        onClose={() => setCtx(null)}
        onNewNote={() => onNewNote("")}
        onNewFolder={() => onNewFolder("")}
      />
      {failed && (
        <UnreadNotice
          text={t(failed === "all" ? "gn.unread" : "gn.unreadSome")}
          onReadAgain={onReadAgain}
          className="py-0.5 pr-2 pl-6.5"
        />
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="mt-0.5 pl-2">
              {tree.length === 0 && (failed || !saysEmpty) ? null : tree.length === 0 ? (
                <p
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  className={cn(
                    "text-muted-foreground rounded-lg px-2 py-1 text-xs transition-colors",
                    over && "bg-primary/10 text-foreground",
                  )}
                >
                  {t("nt.emptyTitle")}
                </p>
              ) : (
                <Tree
                  nodes={tree}
                  depth={0}
                  open={openFolders}
                  toggle={onToggleFolder}
                  current={current}
                  projectId={project.id}
                  entries={entries}
                  locale={locale}
                  renaming={renaming}
                  setRenaming={setRenaming}
                  onNewNote={onNewNote}
                  onNewFolder={onNewFolder}
                  onMove={onMove}
                  onTransfer={onTransfer}
                  onRemove={onRemove}
                  onSelect={onSelect}
                  onDragging={onDragging}
                />
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ProjectContextMenu({
  at,
  onClose,
  onNewNote,
  onNewFolder,
}: {
  at: { x: number; y: number } | null;
  onClose: () => void;
  onNewNote: () => void;
  onNewFolder: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!at) {
      setPos(null);
      return;
    }
    const w = 208,
      h = ref.current?.offsetHeight ?? 88;
    setPos({
      left: Math.min(at.x, window.innerWidth - w - 8),
      top: at.y + h > window.innerHeight - 8 ? Math.max(8, at.y - h) : at.y,
    });
  }, [at]);
  useEffect(() => {
    if (!at) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as globalThis.Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const scroll = () => onClose();
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", key, true);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [at, onClose]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {at && (
        <motion.div
          ref={ref}
          role="menu"
          data-popover
          initial={{ opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.97 }}
          transition={{ duration: 0.12 }}
          style={{ position: "fixed", left: pos?.left ?? at.x, top: pos?.top ?? at.y, transformOrigin: "top left" }}
          className="bg-popover text-popover-foreground z-[100] w-52 rounded-xl border p-1 shadow-lg"
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onClose();
              onNewNote();
            }}
            className="hover:bg-muted flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm [&>svg]:size-4"
          >
            <FilePlus />
            {t("nt.newHere")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onClose();
              onNewFolder();
            }}
            className="hover:bg-muted flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm [&>svg]:size-4"
          >
            <FolderPlus />
            {t("nt.newFolderHere")}
          </button>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
