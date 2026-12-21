"use client";
/* The dev's profile: name, focus limits and photo. Name and limits live in ~/.forge/config.toml ([user], [limits]),
   the photo in ~/.forge/avatar.webp; all of it syncs with the home. */
import { t } from "@forge/shared";
import { Check, ImageUp, Loader2, Minus, Plus, RotateCcw, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import Cropper, { type Area } from "react-easy-crop";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Limits } from "../src/harbor/types.ts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Range = Record<keyof Limits, readonly [number, number]>;
export interface Profile {
  name: string | null;
  limits: Limits;
  limitRange: Range;
  avatar: number | null; // file version (mtime); null when there is no photo
}

export function useProfile() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const load = () =>
      fetch("/api/profile")
        .then((r) => r.json())
        .then((env) => env.ok && setProfile(env.data))
        .catch(() => {})
        .finally(() => setLoaded(true));
    load();
    window.addEventListener("forge:config", load);
    return () => window.removeEventListener("forge:config", load);
  }, []);
  const send = async (r: Promise<Response>) => {
    const env = await (await r).json();
    if (!env.ok) throw new Error(env.error.message);
    setProfile(env.data);
  };
  return {
    profile,
    /* undefined while loading, null when not set: the Home asks for it */
    name: loaded ? (profile?.name ?? null) : undefined,
    save: (patch: { name?: string; limits?: Partial<Limits> }) =>
      send(fetch("/api/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) })),
    saveName: (name: string) => send(fetch("/api/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) })),
    uploadAvatar: async (file: Blob, area: Area) => send(fetch("/api/avatar", { method: "PUT", headers: { "Content-Type": "image/webp" }, body: await toAvatar(file, area) })),
    removeAvatar: () => send(fetch("/api/avatar", { method: "DELETE" })),
  };
}
export type ProfileApi = ReturnType<typeof useProfile>;

/* The chosen square of the image (in its own pixels) becomes a 256 px WebP: small, and the same everywhere. */
async function toAvatar(file: Blob, area: Area): Promise<Blob> {
  const img = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, 256, 256);
  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), "image/webp", 0.86));
}

/* Crop before upload (the GitHub/Slack pattern): round mask, drag to position, zoom with the slider, the buttons or
   the wheel. Enter confirms, Esc cancels. */
function CropDialog({ file, onCancel, onConfirm }: { file: File; onCancel: () => void; onConfirm: (area: Area) => Promise<void> }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [area, setArea] = useState<Area | null>(null);
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    if (!area || busy) return;
    setBusy(true);
    try { await onConfirm(area); } finally { setBusy(false); }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
      if (e.key === "Enter") confirm();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  const step = (d: number) => setZoom((z) => Math.min(4, Math.max(1, +(z + d).toFixed(2))));
  return (
    <motion.div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={t("crop.title")}
        className="bg-card w-full max-w-md overflow-hidden rounded-2xl border shadow-2xl"
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
      >
        <div className="px-6 pt-5 pb-4">
          <h2 className="font-semibold">{t("crop.title")}</h2>
          <p className="text-muted-foreground mt-0.5 text-sm">{t("crop.hint")}</p>
        </div>
        <div className="relative h-80 bg-neutral-950">
          {src && <Cropper
            image={src}
            crop={crop}
            zoom={zoom}
            minZoom={1}
            maxZoom={4}
            aspect={1}
            cropShape="round"
            showGrid={false}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropComplete={(_, px) => setArea(px)}
          />}
        </div>
        <div className="flex items-center gap-3 px-6 py-4">
          <button type="button" onClick={() => step(-0.2)} aria-label={t("crop.zoomOut")} className="text-muted-foreground hover:text-foreground [&>svg]:size-4"><ZoomOut /></button>
          <input
            type="range"
            min={1}
            max={4}
            step={0.01}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            aria-label={t("crop.zoom")}
            className="accent-primary h-1.5 flex-1 cursor-pointer"
          />
          <button type="button" onClick={() => step(0.2)} aria-label={t("crop.zoomIn")} className="text-muted-foreground hover:text-foreground [&>svg]:size-4"><ZoomIn /></button>
          <button type="button" onClick={() => { setZoom(1); setCrop({ x: 0, y: 0 }); }} title={t("crop.reset")} aria-label={t("crop.reset")} className="text-muted-foreground hover:text-foreground ml-1 [&>svg]:size-4"><RotateCcw /></button>
        </div>
        <div className="bg-muted/40 flex justify-end gap-2 border-t px-6 py-3">
          <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>{t("setup.cancel")}</Button>
          <Button size="sm" onClick={confirm} disabled={!area || busy}>
            {busy && <Loader2 className="animate-spin" />}
            {t("crop.apply")}
          </Button>
        </div>
      </motion.div>
    </motion.div>
  );
}

const initials = (name: string | null | undefined) =>
  (name ?? "").split(" ").filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";

export function Avatar({ profile, className }: { profile: Profile | null; className?: string }) {
  return (
    <span className={cn("bg-primary/15 text-primary relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold select-none", className)}>
      <AnimatePresence initial={false}>
        {profile?.avatar ? (
          <motion.img
            key={profile.avatar}
            src={`/api/avatar?v=${profile.avatar}`}
            alt=""
            className="absolute inset-0 size-full object-cover"
            initial={{ opacity: 0, scale: 1.08 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
          />
        ) : (
          <motion.span key="initials" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            {initials(profile?.name)}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

/* ---------- settings page ---------- */

function Section({ title, description, children, footer }: { title: string; description: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="bg-card overflow-hidden rounded-2xl border shadow-xs"
    >
      <div className="grid gap-6 p-6 md:grid-cols-[minmax(0,15rem)_1fr] md:gap-10">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-muted-foreground mt-1 text-sm">{description}</p>
        </div>
        <div className="space-y-5 [&_[role=group]]:w-fit">{children}</div>
      </div>
      {footer && <div className="bg-muted/40 flex items-center justify-end gap-3 border-t px-6 py-3">{footer}</div>}
    </motion.section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="text-muted-foreground block text-xs">{hint}</span>}
    </label>
  );
}

function Stepper({ value, range, onChange, unit }: { value: number; range: readonly [number, number]; onChange: (v: number) => void; unit?: string }) {
  const clamp = (v: number) => Math.min(range[1], Math.max(range[0], v));
  return (
    <div className="flex items-center gap-2">
      <div className="bg-background inline-flex items-center rounded-lg border">
        <button type="button" aria-label="−" onClick={() => onChange(clamp(value - 1))} disabled={value <= range[0]} className="text-muted-foreground hover:text-foreground disabled:opacity-40 grid size-9 place-items-center [&>svg]:size-4"><Minus /></button>
        <input
          type="number"
          inputMode="numeric"
          min={range[0]}
          max={range[1]}
          value={value}
          onChange={(e) => e.target.value !== "" && onChange(clamp(Math.round(Number(e.target.value))))}
          className="w-12 [appearance:textfield] bg-transparent text-center text-sm tabular-nums outline-none [&::-webkit-inner-spin-button]:appearance-none"
        />
        <button type="button" aria-label="+" onClick={() => onChange(clamp(value + 1))} disabled={value >= range[1]} className="text-muted-foreground hover:text-foreground disabled:opacity-40 grid size-9 place-items-center [&>svg]:size-4"><Plus /></button>
      </div>
      {unit && <span className="text-muted-foreground text-sm">{unit}</span>}
    </div>
  );
}

function SaveBar({ dirty, onSave, onDiscard, error }: { dirty: boolean; onSave: () => Promise<void>; onDiscard: () => void; error?: string }) {
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  useEffect(() => {
    if (state !== "saved") return;
    const id = setTimeout(() => setState("idle"), 1800);
    return () => clearTimeout(id);
  }, [state]);
  return (
    <>
      {error && <span className="text-destructive mr-auto text-xs">{error}</span>}
      <AnimatePresence>
        {state === "saved" && !dirty && (
          <motion.span initial={{ opacity: 0, x: 6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} className="text-success inline-flex items-center gap-1 text-xs [&>svg]:size-3.5">
            <Check />{t("set.saved")}
          </motion.span>
        )}
      </AnimatePresence>
      {dirty && <Button size="sm" variant="ghost" onClick={onDiscard}>{t("set.discard")}</Button>}
      <Button
        size="sm"
        disabled={!dirty || state === "saving"}
        onClick={async () => {
          setState("saving");
          try { await onSave(); setState("saved"); } catch { setState("idle"); }
        }}
      >
        {state === "saving" && <Loader2 className="animate-spin" />}
        {t("set.save")}
      </Button>
    </>
  );
}

export function SettingsPage({ api, preferences }: { api: ProfileApi; preferences: ReactNode }) {
  const p = api.profile;
  const [name, setName] = useState("");
  const [limits, setLimits] = useState<Limits | null>(null);
  const [errors, setErrors] = useState<{ profile?: string; limits?: string; photo?: string }>({});
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pending, setPending] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /* the form starts from the saved values, and follows them while it has no edits of its own */
  const savedName = p?.name ?? "";
  useEffect(() => setName(savedName), [savedName]);
  const savedLimits = JSON.stringify(p?.limits ?? null);
  useEffect(() => setLimits(p?.limits ?? null), [savedLimits]);

  if (!p || !limits) return null;
  const range = p.limitRange;

  /* picking or dropping a file opens the crop; only the confirmed square is uploaded */
  const upload = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) return setErrors((e) => ({ ...e, photo: t("set.photoType") }));
    setErrors((e) => ({ ...e, photo: undefined }));
    setPending(file);
  };
  const confirmCrop = async (area: Area) => {
    if (!pending) return;
    setUploading(true);
    try {
      await api.uploadAvatar(pending, area);
      setPending(null);
    } catch {
      setPending(null);
      setErrors((e) => ({ ...e, photo: t("set.photoFail") }));
    }
    setUploading(false);
  };

  const cleanName = name.trim().replace(/\s+/g, " ");
  const limitsDirty = JSON.stringify(limits) !== savedLimits;

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t("set.title")}</h1>
        <p className="text-muted-foreground mt-1 text-sm">{t("set.lead")}</p>
      </div>

      <Section
        title={t("set.profile")}
        description={t("set.profileDesc")}
        footer={
          <SaveBar
            dirty={cleanName !== savedName}
            error={errors.profile}
            onDiscard={() => setName(savedName)}
            onSave={async () => {
              if (!cleanName) { setErrors((e) => ({ ...e, profile: t("set.nameEmpty") })); throw new Error(); }
              setErrors((e) => ({ ...e, profile: undefined }));
              await api.save({ name: cleanName });
            }}
          />
        }
      >
        <div className="space-y-1.5">
          <span className="text-sm font-medium">{t("set.photo")}</span>
          <div
            className={cn("flex items-center gap-5 rounded-xl border border-dashed border-transparent p-2 -m-2 transition-colors", dragOver && "border-primary bg-primary/5")}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); upload(e.dataTransfer.files[0]); }}
          >
            <button type="button" onClick={() => fileRef.current?.click()} className="group relative rounded-full" aria-label={t("set.upload")}>
              <Avatar profile={p} className="size-20 text-2xl" />
              <span className="absolute inset-0 grid place-items-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 [&>svg]:size-5">
                {uploading ? <Loader2 className="animate-spin" /> : <ImageUp />}
              </span>
            </button>
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={uploading}>
                  {uploading ? <Loader2 className="animate-spin" /> : <ImageUp />}
                  {p.avatar ? t("set.change") : t("set.upload")}
                </Button>
                {p.avatar && (
                  <Button size="sm" variant="ghost" onClick={() => api.removeAvatar()} disabled={uploading}>
                    <Trash2 />{t("set.remove")}
                  </Button>
                )}
              </div>
              <p className={cn("text-xs", errors.photo ? "text-destructive" : "text-muted-foreground")}>{errors.photo ?? t("set.photoHint")}</p>
            </div>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
            <AnimatePresence>{pending && <CropDialog key={pending.name + pending.lastModified} file={pending} onCancel={() => setPending(null)} onConfirm={confirmCrop} />}</AnimatePresence>
          </div>
        </div>
        <Field label={t("set.name")} hint={t("set.nameHint")}>
          <input
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-10 w-full max-w-sm rounded-lg border px-3 text-sm outline-none focus-visible:ring-3"
          />
        </Field>
      </Section>

      <Section
        title={t("set.focus")}
        description={t("set.focusDesc")}
        footer={
          <SaveBar
            dirty={limitsDirty}
            error={errors.limits}
            onDiscard={() => setLimits(p.limits)}
            onSave={async () => {
              try { await api.save({ limits }); setErrors((e) => ({ ...e, limits: undefined })); }
              catch (err) { setErrors((e) => ({ ...e, limits: (err as Error).message })); throw err; }
            }}
          />
        }
      >
        <Field label={t("set.wip")} hint={t("set.wipHint")}>
          <Stepper value={limits.wipLimit} range={range.wipLimit} unit={t("set.projects")} onChange={(v) => setLimits({ ...limits, wipLimit: v })} />
        </Field>
        <Field label={t("set.cooling")} hint={t("set.coolingHint")}>
          <Stepper value={limits.coolingDays} range={range.coolingDays} unit={t("set.days")} onChange={(v) => setLimits({ ...limits, coolingDays: v })} />
        </Field>
        <Field label={t("set.horizon")} hint={t("set.horizonHint")}>
          <Stepper value={limits.deadlineHorizonDays} range={range.deadlineHorizonDays} unit={t("set.days")} onChange={(v) => setLimits({ ...limits, deadlineHorizonDays: v })} />
        </Field>
      </Section>

      <Section title={t("set.prefs")} description={t("set.prefsDesc")}>
        {preferences}
      </Section>
    </div>
  );
}
