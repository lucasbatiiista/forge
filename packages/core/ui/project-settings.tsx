"use client";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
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
import { Check, FolderOpen, FolderSearch, GitBranch, GripVertical, Loader2, Plus, Trash2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
/* A project's settings (/projects/<id>/settings), split by where each fact lives (D104, D167, D185):
   General (name in the pulse; description in project.yaml), Folder and repos (repos by remote in project.yaml; the
   folder and each clone's path only for this machine, local/machine.toml), Sync (config.yaml). */
import { DatePicker } from "@/components/ui/date-picker";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { ReviewOwn } from "../src/flow/types.ts";
import { DOCUMENTS_PATH, type Documents, fillPath, suggestedRepo } from "../src/projects/documents.ts";
import { AreaSelect, areaName, refreshAreas, useAreas } from "./areas";
import { Field, inputCls, SaveBar, Section } from "./profile";
import { ProjectReviewSettings } from "./review-settings";
import { ProjectSummarySettings } from "./summary";
import { type Board, CATEGORIES, CATEGORY_DOT, type Category, type Column, colName } from "./tasks";
import { MissingTool, useMissing } from "./tools";

type Sync = "full" | "index" | "none";
type Repo = { name: string; remote: string; key?: string; path: string | null; found?: boolean };
type Settings = {
  description: string;
  repos: Repo[];
  folder: { path: string; exists: boolean } | null;
  sync: Sync;
  documents: Documents | null;
  summaryTtl: number | null;
  review: ReviewOwn;
};
type Detected = { name: string; remote: string; key: string; path: string };
/* without a remote, its key is all that says which one it is */
const asRepo = ({ name, remote, key, path }: Detected): Repo => ({ name, remote, path, ...(remote ? {} : { key }) });

async function api(url: string, method = "GET", body?: unknown) {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const env = await r.json();
  if (!env.ok) throw new Error(why(env.error?.message ?? ""));
  return env.data;
}

/* the server's reasons, in the page's language */
function why(m: string): string {
  const remote = /^"(.*)" is not a git remote/.exec(m);
  if (remote) return t("ps.err.remote", { v: remote[1]! });
  const folder = /^(.*) is not a folder on this machine$/.exec(m);
  if (folder) return t("ps.err.folder", { v: folder[1]! });
  const twice = /^(.*) is listed twice$/.exec(m);
  if (twice) return t("ps.err.twice", { v: twice[1]! });
  const taken = /^a project with id "(.*)" already exists$/.exec(m);
  if (taken) return t("ps.err.idExists", { v: taken[1]! });
  if (/^id must use lowercase/.test(m)) return t("ps.err.idFormat");
  if (/^the folder (is a path inside|needs \{id\})/.test(m))
    return t("ps.err.docsPath", { id: "{id}", slug: "{slug}" });
  const inUse = /^the requirements of this project go to (.*); choose another/.exec(m);
  if (inUse) return t("ps.err.docsInUse", { v: inUse[1]! });
  if (/^use a full path/.test(m)) return t("ps.err.full");
  return m || t("prj.failed");
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/* keep browser-local state (open folders, last note, quick-note project) pointing at the renamed id */
function migrateLocalStorage(oldId: string, newId: string) {
  try {
    for (const prefix of ["forge-notes-open:", "forge-notes-last:"]) {
      const v = localStorage.getItem(prefix + oldId);
      if (v !== null) {
        localStorage.setItem(prefix + newId, v);
        localStorage.removeItem(prefix + oldId);
      }
    }
    if (localStorage.getItem("forge-quick-note-project") === oldId)
      localStorage.setItem("forge-quick-note-project", newId);
    const closed = JSON.parse(localStorage.getItem("forge-gnotes-closed-proj") ?? "[]") as string[];
    if (closed.includes(oldId))
      localStorage.setItem("forge-gnotes-closed-proj", JSON.stringify(closed.map((x) => (x === oldId ? newId : x))));
    const folders = JSON.parse(localStorage.getItem("forge-gnotes-folders") ?? "{}") as Record<string, string[]>;
    if (oldId in folders) {
      folders[newId] = folders[oldId]!;
      delete folders[oldId];
      localStorage.setItem("forge-gnotes-folders", JSON.stringify(folders));
    }
  } catch {}
}

/* host/owner/repo of a remote, as the server keys it, to show and to catch duplicates before sending */
function keyOf(remote: string): string | null {
  const r = remote.trim();
  const scp = /^[\w.-]+@([\w.-]+):(.+?)(?:\.git)?\/?$/.exec(r);
  if (scp) return `${scp[1]}/${scp[2]}`.toLowerCase();
  try {
    const u = new URL(r);
    const path = u.pathname
      .replace(/^\/+/, "")
      .replace(/\.git\/?$/, "")
      .replace(/\/$/, "");
    return u.hostname && path.includes("/") ? `${u.hostname}/${path}`.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function ProjectSettings({
  id,
  name,
  deadline,
  machine,
  area,
  onArea,
  imageSlot,
  onPulse,
  onRenamed,
}: {
  id: string;
  name: string;
  deadline: string | null;
  machine: string | null;
  area?: string;
  onArea?: () => Promise<void>;
  imageSlot: ReactNode;
  onPulse: (patch: { name?: string; deadline?: string | null }) => Promise<void>;
  onRenamed: (newId: string) => Promise<void>;
}) {
  const [s, setS] = useState<Settings | null>(null);
  const load = async () => setS(await api(`/api/projects/${id}/settings`));
  useEffect(() => {
    load().catch((e) => toast.error((e as Error).message));
  }, [id]);
  if (!s)
    return (
      <div className="text-muted-foreground flex justify-center py-16">
        <Loader2 className="size-5 animate-spin" />
      </div>
    );
  const save = async (body: Partial<Record<string, unknown>>) =>
    setS(await api(`/api/projects/${id}/settings`, "PUT", body));
  return (
    <div className="space-y-6">
      <General
        key={`g-${id}-${name}-${s.description}-${deadline}`}
        id={id}
        name={name}
        description={s.description}
        deadline={deadline ?? ""}
        imageSlot={imageSlot}
        areaSlot={<ProjectArea id={id} area={area} onChanged={onArea} />}
        onSave={async (nextId, n, d, dl) => {
          if (!n.trim()) throw new Error(t("prj.needName"));
          const cleanId = nextId.trim().toLowerCase();
          if (!ID_RE.test(cleanId)) throw new Error(t("ps.err.idFormat"));
          const pulse: { name?: string; deadline?: string | null } = {};
          if (n.trim() !== name) pulse.name = n.trim();
          if (dl !== (deadline ?? "")) pulse.deadline = dl || null;
          if (Object.keys(pulse).length) await onPulse(pulse);
          if (d !== s.description) await save({ description: d });
          if (cleanId !== id) {
            const res = await api(`/api/projects/${id}/rename`, "POST", { id: cleanId });
            migrateLocalStorage(id, res.id);
            await onRenamed(res.id);
            toast.success(t("toast.idChanged", { id: res.id }));
          }
        }}
      />
      <Repos key={`r-${JSON.stringify([s.folder, s.repos])}`} id={id} machine={machine} settings={s} onSave={save} />
      {s.repos.length > 0 && (
        <DocsCard
          key={`d-${JSON.stringify([s.documents, s.repos])}`}
          repos={s.repos}
          documents={s.documents}
          onSave={(documents) => save({ documents })}
        />
      )}
      <ProjectReviewSettings
        key={`r-${JSON.stringify(s.review)}`}
        own={s.review}
        onSave={(review) => save({ review })}
      />
      <Statuses id={id} />
      <ProjectSummarySettings
        key={`t-${s.summaryTtl}`}
        ttl={s.summaryTtl}
        onSave={(summaryTtl) => save({ summaryTtl })}
      />
      <SyncCard key={`s-${s.sync}`} sync={s.sync} onSave={(sync) => save({ sync })} />
    </div>
  );
}

/** The description is the project's line in the list: short on purpose (the server still takes up to 500). */
export const DESCRIPTION_SHORT = 160;

function General({
  id,
  name,
  description,
  deadline,
  imageSlot,
  areaSlot,
  onSave,
}: {
  id: string;
  name: string;
  description: string;
  deadline: string;
  imageSlot: ReactNode;
  areaSlot?: ReactNode;
  onSave: (id: string, name: string, description: string, deadline: string) => Promise<void>;
}) {
  const [pid, setPid] = useState(id);
  const [n, setN] = useState(name);
  const [d, setD] = useState(description);
  const [dl, setDl] = useState(deadline);
  const cleanId = pid.trim().toLowerCase();
  const idValid = ID_RE.test(cleanId);
  const dirty = cleanId !== id || n !== name || d.trim() !== description || dl !== deadline;
  return (
    <Section
      title={t("ps.general")}
      description={t("ps.generalHint")}
      footer={
        <SaveBar
          dirty={dirty}
          onSave={async () => {
            if (!idValid) {
              toast.error(t("ps.err.idFormat"));
              return;
            }
            if (!d.trim()) {
              toast.error(t("prj.needDescription"));
              return;
            }
            await onSave(cleanId, n, d.trim(), dl);
          }}
          onDiscard={() => {
            setPid(id);
            setN(name);
            setD(description);
            setDl(deadline);
          }}
        />
      }
    >
      <div className="space-y-1.5">
        <span className="block text-sm font-medium">{t("prj.image")}</span>
        {imageSlot}
      </div>
      <Field label={t("prj.name")}>
        <input value={n} maxLength={80} onChange={(e) => setN(e.target.value)} className={cn(inputCls, "h-10")} />
      </Field>
      <Field label={t("prj.idLabel")} hint={t("ps.idHint")}>
        <input
          value={pid}
          maxLength={64}
          spellCheck={false}
          onChange={(e) => setPid(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
          className={cn(inputCls, "h-10 font-mono text-[0.8rem]", !idValid && "border-destructive")}
        />
      </Field>
      <Field label={t("ps.description")} hint={t("ps.descriptionHint")}>
        <textarea
          value={d}
          maxLength={Math.max(DESCRIPTION_SHORT, description.length)}
          rows={2}
          onChange={(e) => setD(e.target.value)}
          placeholder={t("ps.descriptionPlaceholder")}
          className={cn(inputCls, "py-2")}
        />
      </Field>
      {areaSlot}
      <Field label={t("prj.deadline")} hint={t("prj.optional")}>
        <div className="flex items-center gap-2">
          <DatePicker value={dl} onChange={setDl} ariaLabel={t("prj.deadline")} className="w-56" />
        </div>
      </Field>
    </Section>
  );
}

/* the project's area, saved as soon as it is picked (like the status), with Undo; shown only with more than one area */
function ProjectArea({ id, area, onChanged }: { id: string; area?: string; onChanged?: () => Promise<void> }) {
  const ar = useAreas();
  if (!ar.many) return null;
  const value = area && ar.byId(area) ? area : ar.areas[0]!.id;
  const move = async (to: string, undo = true) => {
    const r = await fetch(`/api/projects/${id}/area`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ area: to }),
    }).then((x) => x.json());
    if (!r.ok) {
      toast.error(r.error?.message ?? t("prj.failed"));
      return;
    }
    await refreshAreas();
    await onChanged?.();
    if (undo)
      toast.success(t("ar.moved", { area: areaName(ar.byId(to)) }), {
        action: { label: t("toast.undo"), onClick: () => void move(value, false) },
      });
  };
  return (
    <Field label={t("ar.area")} hint={t("ar.areaHint")}>
      <AreaSelect
        value={value}
        onChange={(v) => {
          if (v !== value) void move(v);
        }}
        className="w-56"
      />
    </Field>
  );
}

/* opens the system's folder dialog (the server does it: a page cannot learn a folder's path); nothing where there is none */
export function BrowseButton({
  start,
  title,
  onPick,
  small,
}: {
  start: string;
  title: string;
  onPick: (path: string) => void;
  small?: boolean;
}) {
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    api("/api/pick-folder").then(
      (r: { available: boolean }) => setAvailable(r.available),
      () => {},
    );
  }, []);
  if (!available) return null;
  const pick = async () => {
    setOpen(true);
    try {
      const { path } = (await api("/api/pick-folder", "POST", { start: start.trim(), title })) as {
        path: string | null;
      };
      if (path) onPick(path);
    } catch {
      toast.error(t("ps.browseFail"));
    } finally {
      setOpen(false);
    }
  };
  return (
    <Button
      type="button"
      variant={small ? "ghost" : "outline"}
      size={small ? "icon-sm" : "default"}
      aria-label={t("ps.browse")}
      title={t("ps.browseHint")}
      disabled={open}
      onClick={(e) => {
        e.preventDefault();
        void pick();
      }}
    >
      {open ? <Loader2 className="animate-spin" /> : <FolderOpen />}
      {!small && t("ps.browse")}
    </Button>
  );
}

/* the project's folder on this machine, set where it is missed: choosing one in the file explorer saves it at once, a
   typed path with Enter or the button */
export function FolderForm({ project, onSaved }: { project: string; onSaved: () => void | Promise<void> }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (folder: string) => {
    if (!folder.trim() || busy) return;
    setPath(folder);
    setBusy(true);
    setError("");
    try {
      await api(`/api/projects/${project}/settings`, "PUT", { folder: folder.trim() });
      toast.success(t("ps.folderSaved"));
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-0 flex-1 basis-40">
          <FolderOpen className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <input
            value={path}
            onChange={(e) => {
              setPath(e.target.value);
              setError("");
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
              e.preventDefault();
              void save(path);
            }}
            placeholder="~/projects/forge"
            aria-label={t("ps.folder")}
            aria-invalid={!!error}
            spellCheck={false}
            className={cn(inputCls, "h-9 pl-9 font-mono text-[0.8rem]")}
          />
        </div>
        <BrowseButton start={path} title={t("ps.folder")} onPick={(p) => void save(p)} />
        <Button type="button" disabled={!path.trim() || busy} onClick={() => void save(path)}>
          {busy ? <Loader2 className="animate-spin" /> : <Check />}
          {t("ps.useFolder")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive mt-2 text-xs">
          {error}
        </p>
      )}
    </div>
  );
}

function Repos({
  id,
  machine,
  settings,
  onSave,
}: {
  id: string;
  machine: string | null;
  settings: Settings;
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [folder, setFolder] = useState(settings.folder?.path ?? "");
  const [repos, setRepos] = useState<Repo[]>(settings.repos);
  const [adding, setAdding] = useState("");
  const noGit = useMissing("git");
  const [detected, setDetected] = useState<Detected[] | null>(null);
  const [detecting, setDetecting] = useState(false);
  const dirty =
    folder.trim() !== (settings.folder?.path ?? "") ||
    JSON.stringify(repos.map(({ name, remote, path, key }) => ({ name, remote, path, key }))) !==
      JSON.stringify(settings.repos.map(({ name, remote, path, key }) => ({ name, remote, path, key })));
  const keys = new Set(repos.flatMap((r) => [r.key, keyOf(r.remote)]));
  const fresh = (detected ?? []).filter((d) => !keys.has(d.key));
  const where = t("ps.onThisMachine"); // help texts stay generic, never this setup's values

  const add = (r: Repo) => setRepos((x) => [...x, r]);
  const addTyped = () => {
    const k = keyOf(adding);
    if (!k) return toast.error(t("ps.err.remote", { v: adding.trim() }));
    if (keys.has(k)) return toast.error(t("ps.err.twice", { v: k }));
    add({ name: k.split("/").pop()!, remote: adding.trim(), path: null });
    setAdding("");
  };
  const detect = async () => {
    setDetecting(true);
    try {
      const { repos: found } = await api(`/api/projects/${id}/detect`, "POST", { folder: folder.trim() });
      setDetected(found);
      if (!found.length) toast(t("ps.noneFound"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setDetecting(false);
    }
  };

  return (
    <Section
      title={t("ps.repos")}
      description={t("ps.reposHint")}
      footer={
        <SaveBar
          dirty={dirty}
          onSave={() =>
            onSave({
              folder: folder.trim(),
              repos: repos.map(({ name, remote, key, path }) => ({ name, remote, key, path: path ?? "" })),
            })
          }
          onDiscard={() => {
            setFolder(settings.folder?.path ?? "");
            setRepos(settings.repos);
            setDetected(null);
          }}
        />
      }
    >
      <Field label={t("ps.folder")} hint={t("ps.folderHint", { where })}>
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-56 flex-1">
            <FolderOpen className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
            <input
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              placeholder="~/projects/forge"
              spellCheck={false}
              className={cn(inputCls, "h-10 pl-9 font-mono text-[0.8rem]")}
            />
          </div>
          <BrowseButton start={folder} title={t("ps.folder")} onPick={setFolder} />
          <Button
            type="button"
            variant="outline"
            onClick={(e) => {
              e.preventDefault();
              detect();
            }}
            disabled={!folder.trim() || detecting || !!noGit}
          >
            {detecting ? <Loader2 className="animate-spin" /> : <FolderSearch />}
            {t("ps.detect")}
          </Button>
        </div>
      </Field>
      {noGit && <MissingTool tool={noGit} text={t("ps.noGit")} />}

      <AnimatePresence initial={false}>
        {fresh.length > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="border-primary/30 bg-primary/5 space-y-2 rounded-xl border border-dashed p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{t("ps.found", { n: fresh.length })}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    for (const d of fresh) add(asRepo(d));
                  }}
                >
                  <Plus />
                  {t("ps.addAll")}
                </Button>
              </div>
              {fresh.map((d) => (
                <div key={d.key} className="flex items-center gap-3 text-sm">
                  <GitBranch className="text-muted-foreground size-4 shrink-0" />
                  <span className="font-medium">{d.name}</span>
                  <span className="text-muted-foreground truncate font-mono text-xs">{d.key}</span>
                  <Button size="sm" variant="outline" className="ml-auto" onClick={() => add(asRepo(d))}>
                    <Plus />
                    {t("ps.add")}
                  </Button>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="space-y-1.5">
        <span className="block text-sm font-medium">{t("ps.repoList")}</span>
        {repos.length === 0 ? (
          <p className="text-muted-foreground rounded-xl border border-dashed px-4 py-5 text-center text-sm">
            {t("ps.noRepos")}
          </p>
        ) : (
          <ul className="divide-y rounded-xl border">
            {repos.map((r, i) => (
              <motion.li
                layout
                key={r.key ?? r.remote}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3"
              >
                <GitBranch className="text-muted-foreground size-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <input
                    value={r.name}
                    maxLength={60}
                    aria-label={t("prj.name")}
                    onChange={(e) => setRepos((x) => x.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))}
                    className="hover:bg-muted/60 focus:bg-background -ml-1.5 w-full rounded-md px-1.5 py-0.5 text-sm font-medium outline-none focus:ring-2 focus:ring-ring/40"
                  />
                  <div className="text-muted-foreground truncate font-mono text-xs">
                    {keyOf(r.remote) ?? (r.remote || t("ps.onlyHere"))}
                  </div>
                </div>
                <ClonePath
                  value={r.path}
                  found={r.found ?? r.path !== null}
                  onChange={(path) =>
                    setRepos((x) => x.map((y, j) => (j === i ? { ...y, path, found: undefined } : y)))
                  }
                />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t("set.remove")}
                  title={t("set.remove")}
                  onClick={() => setRepos((x) => x.filter((_, j) => j !== i))}
                >
                  <Trash2 />
                </Button>
              </motion.li>
            ))}
          </ul>
        )}
        <div className="flex gap-2 pt-1">
          <input
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTyped();
              }
            }}
            placeholder="git@github.com:you/repo.git"
            spellCheck={false}
            className={cn(inputCls, "h-9 font-mono text-[0.8rem]")}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-9"
            onClick={addTyped}
            disabled={!adding.trim()}
          >
            <Plus />
            {t("ps.add")}
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">{t("ps.repoListHint", { where })}</p>
      </div>
    </Section>
  );
}

/* where a repo is cloned on this machine: shown as a chip, edited in place */
function ClonePath({
  value,
  found,
  onChange,
}: {
  value: string | null;
  found: boolean;
  onChange: (v: string | null) => void;
}) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(value ?? "");
  if (edit) {
    const done = () => {
      setEdit(false);
      onChange(v.trim() || null);
    };
    return (
      <div className="flex w-full items-center gap-1 sm:w-80">
        <input
          autoFocus
          value={v}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              done();
            }
            if (e.key === "Escape") setEdit(false);
          }}
          placeholder="~/projects/forge/forge"
          spellCheck={false}
          className={cn(inputCls, "h-8 font-mono text-xs")}
        />
        <BrowseButton small start={v} title={t("ps.clonePathEdit")} onPick={setV} />
        <Button size="icon-sm" variant="ghost" aria-label="OK" onClick={done}>
          <Check />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={t("set.discard")} onClick={() => setEdit(false)}>
          <X />
        </Button>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        setV(value ?? "");
        setEdit(true);
      }}
      title={t("ps.clonePathEdit")}
      className={cn(
        "inline-flex max-w-xs items-center gap-1.5 truncate rounded-md border px-2 py-1 font-mono text-xs transition-colors",
        value
          ? found
            ? "text-foreground hover:bg-muted"
            : "border-warning/40 text-warning hover:bg-warning/10"
          : "text-muted-foreground border-dashed hover:bg-muted",
      )}
    >
      {value ? (
        <>
          <span className={cn("size-1.5 shrink-0 rounded-full", found ? "bg-success" : "bg-warning")} />
          <span className="truncate">{value}</span>
        </>
      ) : (
        t("ps.notCloned")
      )}
    </button>
  );
}

const SYNC: Sync[] = ["full", "index", "none"];
const IN_FORGE = "forge"; // never a repo's key, which has its host
/* where the requirements of the next intents go: Forge, or one of the repos */
function DocsCard({
  repos,
  documents,
  onSave,
}: {
  repos: Repo[];
  documents: Documents | null;
  onSave: (d: Documents | null) => Promise<void>;
}) {
  const noGit = useMissing("git");
  const [repo, setRepo] = useState(documents?.repo ?? "");
  const [path, setPath] = useState(documents?.path ?? DOCUMENTS_PATH);
  const suggested = suggestedRepo(repos)?.key;
  const picked = repos.find((r) => r.key === repo);
  const dirty = repo !== (documents?.repo ?? "") || (!!repo && path !== (documents?.path ?? DOCUMENTS_PATH));
  return (
    <Section
      title={t("ps.docs")}
      description={t("ps.docsHint")}
      footer={
        <SaveBar
          dirty={dirty}
          onSave={() => onSave(repo ? { repo, path } : null)}
          onDiscard={() => {
            setRepo(documents?.repo ?? "");
            setPath(documents?.path ?? DOCUMENTS_PATH);
          }}
        />
      }
    >
      <Field label={t("ps.docsPlace")}>
        <Select
          ariaLabel={t("ps.docsPlace")}
          value={repo || IN_FORGE}
          onChange={(v) => setRepo(v === IN_FORGE ? "" : v)}
          options={[
            { value: IN_FORGE, label: t("ps.docsForge") },
            ...repos.map((r) => ({
              value: r.key!,
              label: r.name,
              disabled: !!noGit,
              hint: r.key === suggested ? t("ps.docsSuggested") : undefined,
            })),
          ]}
        />
      </Field>
      {noGit && <MissingTool tool={noGit} text={t("ps.docsNoGit")} />}
      {repo && (
        <>
          {picked && !picked.found && <p className="text-warning text-xs">{t("ps.docsNotHere")}</p>}
          <Field
            label={t("ps.docsFolder")}
            hint={t("ps.docsFolderHint", {
              id: "{id}",
              slug: "{slug}",
              example: `${fillPath(path, "0012", t("ps.docsSample"))}/prd.md`,
            })}
          >
            <input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              spellCheck={false}
              className={cn(inputCls, "h-10 font-mono text-[0.8rem]")}
            />
          </Field>
          <p className="text-muted-foreground text-xs">{t("ps.docsHow")}</p>
        </>
      )}
    </Section>
  );
}

function SyncCard({ sync, onSave }: { sync: Sync; onSave: (s: Sync) => Promise<void> }) {
  const [v, setV] = useState(sync);
  return (
    <Section
      title={t("ps.sync")}
      description={t("ps.syncHint")}
      footer={<SaveBar dirty={v !== sync} onSave={() => onSave(v)} onDiscard={() => setV(sync)} />}
    >
      <div role="radiogroup" aria-label={t("ps.sync")} className="space-y-2">
        {SYNC.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={v === k}
            onClick={() => setV(k)}
            className={cn(
              "flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors",
              v === k ? "border-primary bg-primary/5" : "hover:bg-muted/50",
            )}
          >
            <span
              className={cn(
                "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border-2",
                v === k ? "border-primary" : "border-muted-foreground/40",
              )}
            >
              {v === k && <motion.span layoutId="sync-dot" className="bg-primary size-1.5 rounded-full" />}
            </span>
            <span>
              <span className="block text-sm font-medium">{t(`ps.sync.${k}`)}</span>
              <span className="text-muted-foreground block text-xs">{t(`ps.sync.${k}Hint`)}</span>
            </span>
          </button>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{t("ps.syncPending")}</p>
    </Section>
  );
}

/* ---------- task statuses (the board's columns) ---------- */

type Row = Column & { key: string; isNew?: boolean };
const toRows = (b: Board): Row[] => b.columns.map((c) => ({ ...c, name: colName(c), key: c.id }));

function Statuses({ id }: { id: string }) {
  const [board, setBoard] = useState<Board | null>(null);
  const load = async () => setBoard(await api(`/api/projects/${id}/tasks`));
  useEffect(() => {
    load().catch((e) => toast.error((e as Error).message));
  }, [id]);
  if (!board) return null;
  return <StatusList key={JSON.stringify(board.columns)} id={id} board={board} onSaved={setBoard} />;
}

function StatusList({ id, board, onSaved }: { id: string; board: Board; onSaved: (b: Board) => void }) {
  const [rows, setRows] = useState<Row[]>(() => toRows(board));
  const [moveTo, setMoveTo] = useState<string>("");
  const count = (cid: string) => board.tasks.filter((x) => x.column === cid).length;
  const removedWithTasks = board.columns.filter((c) => !rows.some((r) => r.key === c.id) && count(c.id) > 0);
  const original = JSON.stringify(toRows(board).map(({ key, name, category }) => ({ key, name, category })));
  const dirty = JSON.stringify(rows.map(({ key, name, category }) => ({ key, name, category }))) !== original;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const target = rows.some((r) => r.key === moveTo) ? moveTo : (rows[0]?.key ?? "");

  const onEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    setRows((x) =>
      arrayMove(
        x,
        x.findIndex((r) => r.key === e.active.id),
        x.findIndex((r) => r.key === e.over!.id),
      ),
    );
  };
  const add = () => {
    let n = rows.length + 1;
    while (rows.some((r) => r.key === `status-${n}`)) n++;
    setRows((x) => [...x, { key: `status-${n}`, id: `status-${n}`, name: "", category: "doing", isNew: true }]);
  };
  const save = async () => {
    if (rows.some((r) => !r.name?.trim())) throw new Error(t("tk.err.name"));
    const taken = new Set<string>();
    const finalId: Record<string, string> = {};
    const columns = rows.map((r) => {
      let cid = r.id;
      if (r.isNew) {
        const base =
          r
            .name!.normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 28) || "status";
        cid = base;
        let i = 2;
        while (taken.has(cid) || board.columns.some((c) => c.id === cid) || rows.some((o) => !o.isNew && o.id === cid))
          cid = `${base}-${i++}`;
      }
      taken.add(cid);
      finalId[r.key] = cid;
      /* keep a default status's built-in name (so it follows the language) unless it was renamed */
      const builtIn = board.columns.find((c) => c.id === r.id && !r.isNew);
      const name = builtIn && builtIn.name === null && r.name === colName(builtIn) ? null : r.name!.trim();
      return { id: cid, name, category: r.category };
    });
    onSaved(
      await api(`/api/projects/${id}/board`, "PUT", {
        columns,
        moveTo: removedWithTasks.length ? finalId[target] : undefined,
      }),
    );
  };

  return (
    <Section
      title={t("ps.tasks")}
      description={t("ps.tasksHint")}
      footer={<SaveBar dirty={dirty} onSave={save} onDiscard={() => setRows(toRows(board))} />}
    >
      <div className="space-y-1.5">
        <div className="text-muted-foreground grid grid-cols-[1.25rem_minmax(0,1fr)_auto_2rem_2rem] items-center gap-3 px-3 text-xs font-medium">
          <span />
          <span>{t("ps.statusName")}</span>
          <span>{t("tk.category")}</span>
          <span className="text-center">#</span>
          <span />
        </div>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onEnd}>
          <SortableContext items={rows.map((r) => r.key)} strategy={verticalListSortingStrategy}>
            <ul className="divide-y rounded-xl border">
              {rows.map((r) => (
                <StatusRow
                  key={r.key}
                  row={r}
                  tasks={r.isNew ? 0 : count(r.id)}
                  last={rows.length === 1}
                  onChange={(patch) => setRows((x) => x.map((y) => (y.key === r.key ? { ...y, ...patch } : y)))}
                  onRemove={() => setRows((x) => x.filter((y) => y.key !== r.key))}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
        {rows.length < 12 && (
          <button
            type="button"
            onClick={add}
            className="text-muted-foreground hover:text-foreground hover:bg-muted flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm transition-colors [&>svg]:size-4"
          >
            <Plus />
            {t("ps.addStatus")}
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {removedWithTasks.length > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="border-warning/40 bg-warning/5 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm">
              <span>
                {t("ps.moveTasks", {
                  n: removedWithTasks.reduce((n, c) => n + count(c.id), 0),
                  names: removedWithTasks.map(colName).join(", "),
                })}
              </span>
              <Select
                value={target}
                onChange={setMoveTo}
                ariaLabel={t("tk.column")}
                className="w-56"
                triggerClassName="h-9"
                options={rows.map((r) => ({ value: r.key, label: r.name || t("tk.columnName") }))}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <p className="text-muted-foreground text-xs">{t("ps.categoryHint")}</p>
    </Section>
  );
}

function StatusRow({
  row,
  tasks,
  last,
  onChange,
  onRemove,
}: {
  row: Row;
  tasks: number;
  last: boolean;
  onChange: (p: Partial<Row>) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.key });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "bg-card grid grid-cols-[1.25rem_minmax(0,1fr)_auto_2rem_2rem] items-center gap-3 px-3 py-2 first:rounded-t-xl last:rounded-b-xl",
        isDragging && "relative z-10 shadow-lg",
      )}
    >
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground cursor-grab touch-none active:cursor-grabbing"
        aria-label={t("ps.reorder")}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-4" />
      </button>
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn("size-2 shrink-0 rounded-full", CATEGORY_DOT[row.category])} />
        <input
          value={row.name ?? ""}
          maxLength={40}
          autoFocus={row.isNew}
          placeholder={t("tk.columnName")}
          onChange={(e) => onChange({ name: e.target.value })}
          className="hover:bg-muted/60 focus:bg-background focus:ring-ring/40 min-w-0 flex-1 rounded-md px-1.5 py-1 text-sm outline-none focus:ring-2"
        />
      </div>
      <CategoryPicker value={row.category} onChange={(category) => onChange({ category })} />
      <span className="text-muted-foreground text-center text-xs tabular-nums" title={t("ps.statusTasks")}>
        {tasks}
      </span>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t("set.remove")}
        title={t("set.remove")}
        disabled={last}
        onClick={onRemove}
      >
        <Trash2 />
      </Button>
    </li>
  );
}

function CategoryPicker({ value, onChange }: { value: Category; onChange: (c: Category) => void }) {
  return (
    <div role="radiogroup" aria-label={t("tk.category")} className="bg-muted flex rounded-lg p-0.5 text-xs">
      {CATEGORIES.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          onClick={() => onChange(c)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors",
            value === c ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span className={cn("size-1.5 rounded-full", CATEGORY_DOT[c])} />
          {t(`tk.cat.${c}`)}
        </button>
      ))}
    </div>
  );
}
