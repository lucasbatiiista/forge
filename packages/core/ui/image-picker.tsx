"use client";
/* Where every image comes from (a note, a project's image, the profile photo): one window with the images already in
   Forge, of this project or of any other, newest first, and a way to bring new ones, which are kept in Files too. */
import { t } from "@forge/shared";
import { Check, ImageOff, ImageUp, Loader2, X } from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { isImage, type Listing, norm, pasted, rawUrl, SearchBox, useAddFiles } from "./files";
import type { Picked } from "./image-choice";
import { useLive } from "./intents";
import { type Project, ProjectImage, useLooseProjects, useProjects } from "./projects";

type Found = Picked & { mtime: number; about: string };
const ATTACHED = /^:notes\/\.attachments\//;
const SHOWN_MAX = 300;

export function ImagePicker({
  projectId,
  many,
  onPick,
  onClose,
}: {
  projectId?: string; // whose images come first, and where new ones are kept
  many?: boolean;
  onPick: (images: Picked[]) => void;
  onClose: () => void;
}) {
  const { data, load } = useLive<Record<string, Listing>>("/api/files", null);
  const { data: all } = useProjects(null);
  const loose = useLooseProjects();
  const [only, setOnly] = useState(projectId ?? "all");
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<Found[]>([]);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const chooser = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const add = useAddFiles(load);

  const scopes: Project[] = useMemo(
    () => [...loose, ...(all?.projects ?? []).filter((p) => p.status !== "archived" || p.id === projectId)],
    [loose, all, projectId],
  );
  const into = scopes.find((p) => p.id === (only === "all" ? projectId : only)) ?? loose[0]!;
  const images = useMemo(() => {
    const query = norm(q.trim());
    return scopes
      .filter((p) => only === "all" || p.id === only)
      .flatMap((p): Found[] => {
        const l = data?.[p.id];
        if (!l) return [];
        return [...l.entries, ...l.places.filter((e) => ATTACHED.test(e.path))]
          .filter((e) => e.kind === "file" && isImage(e.path))
          .map((e) => ({
            projectId: p.id,
            path: e.path,
            name: e.path.split("/").at(-1)!,
            mtime: e.mtime,
            about: only === "all" ? p.name : (e.shownIn ?? e.path.split("/").slice(0, -1).join(" / ")),
          }));
      })
      .filter((i) => !query || norm(`${i.path} ${i.about}`).includes(query))
      .sort((a, b) => b.mtime - a.mtime);
  }, [scopes, data, only, q]);

  const upload = async (list: File[]) => {
    const good = pasted(list.filter((f) => f.type.startsWith("image/")));
    if (!good.length || busy) return;
    setBusy(true);
    const saved = await add(into.id, many ? good : good.slice(0, 1), "");
    setBusy(false);
    if (saved.length)
      onPick([...chosen, ...saved.map((path) => ({ projectId: into.id, path, name: path.split("/").at(-1)! }))]);
  };
  const same = (a: Picked, b: Picked) => a.projectId === b.projectId && a.path === b.path;
  const click = (i: Found) =>
    many
      ? setChosen((was) => (was.some((x) => same(x, i)) ? was.filter((x) => !same(x, i)) : [...was, i]))
      : onPick([i]);

  /* the window over a note's own: Esc closes only this one */
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("[role=listbox]")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [onClose]);
  useEffect(() => box.current?.querySelector("input")?.focus(), []);

  const none = (icon: ReactNode, text: string) => (
    <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 text-sm [&>svg]:size-6">
      {icon}
      {text}
    </div>
  );
  return createPortal(
    <motion.div
      data-image-picker
      className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-[2px]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.15 }}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      /* what is dropped here is for here, not for the page behind */
      onDragEnter={(e) => e.stopPropagation()}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer.types.includes("Files")) setOver(true);
      }}
      onDragLeave={(e) => {
        e.stopPropagation();
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        void upload([...e.dataTransfer.files]);
      }}
      onPaste={(e) => {
        const list = [...e.clipboardData.files];
        e.stopPropagation();
        if (!list.length) return;
        e.preventDefault();
        void upload(list);
      }}
    >
      <motion.div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={t("ip.title")}
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 34 }}
        className={cn(
          "bg-card flex h-[min(80vh,640px)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border shadow-2xl",
          over && "border-primary ring-primary/30 ring-3",
        )}
      >
        <div className="flex items-center justify-between py-3 pr-3 pl-5">
          <h2 className="font-semibold">{t("ip.title")}</h2>
          <Button size="icon-sm" variant="ghost" title={t("tk.close")} aria-label={t("tk.close")} onClick={onClose}>
            <X />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-5 pb-3">
          <SearchBox value={q} onChange={setQ} label={t("ip.search")} className="h-10 w-64" />
          <Select
            className="w-56 max-sm:w-full"
            value={only}
            onChange={setOnly}
            search={scopes.length > 8}
            ariaLabel={t("gt.project")}
            options={[
              { value: "all", label: t("ip.all") },
              ...scopes.map((p) => ({
                value: p.id,
                text: p.name,
                label: (
                  <span className="flex items-center gap-2">
                    <ProjectImage p={p} className="size-4 rounded text-[0.45rem]" />
                    <span className="truncate">{p.name}</span>
                  </span>
                ),
              })),
            ]}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto border-t px-5 py-4">
          {!data || !all ? null : !images.length ? (
            none(<ImageOff />, t(q.trim() ? "ip.noMatch" : "ip.none"))
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3">
              {images.slice(0, SHOWN_MAX).map((i) => {
                const at = chosen.findIndex((x) => same(x, i));
                return (
                  <li key={`${i.projectId}/${i.path}`}>
                    <button
                      type="button"
                      title={i.name}
                      aria-pressed={many ? at >= 0 : undefined}
                      onClick={() => click(i)}
                      onDoubleClick={() => onPick([i])}
                      className="group focus-visible:ring-ring/50 block w-full rounded-xl text-left outline-none focus-visible:ring-3"
                    >
                      <span
                        className={cn(
                          "bg-muted relative block aspect-[4/3] overflow-hidden rounded-xl border transition-colors",
                          at >= 0 ? "border-primary ring-primary ring-1" : "group-hover:border-foreground/30",
                        )}
                      >
                        <img
                          src={rawUrl(i.projectId, i.path, i.mtime)}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          draggable={false}
                          className="size-full object-cover"
                        />
                        {at >= 0 && (
                          <span className="bg-primary text-primary-foreground absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full text-[0.7rem] font-semibold tabular-nums [&>svg]:size-3">
                            {chosen.length > 1 ? at + 1 : <Check />}
                          </span>
                        )}
                      </span>
                      <span className="mt-1.5 block truncate text-xs font-medium">{i.name}</span>
                      <span className="text-muted-foreground block h-4 truncate text-[0.7rem]">{i.about}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t px-5 py-3">
          <Button variant="outline" onClick={() => chooser.current?.click()} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <ImageUp />}
            {t("ip.upload")}
          </Button>
          <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
            {t("ip.keptIn", { project: into.name })}
          </span>
          {many && (
            <Button disabled={!chosen.length || busy} onClick={() => onPick(chosen)}>
              {chosen.length > 1 ? t("ip.insertN", { n: chosen.length }) : t("ip.insert")}
            </Button>
          )}
          <input
            ref={chooser}
            type="file"
            accept="image/*"
            multiple={many}
            hidden
            onChange={(e) => {
              const list = [...(e.target.files ?? [])];
              e.target.value = "";
              void upload(list);
            }}
          />
        </div>
      </motion.div>
    </motion.div>,
    document.body,
  );
}
