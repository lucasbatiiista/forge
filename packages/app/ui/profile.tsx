"use client";
import { ImageUp, Loader2, Minus, Plus, Trash2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { Area } from "react-easy-crop";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { call, fileUrl, upload } from "@/lib/engine";
import { isAway, machineName } from "@/lib/machine";
import { cn } from "@/lib/utils";
import type { Machine } from "@/model/answers";
import { t } from "@/model/i18n";
import type { Limits } from "@/model/projects";
/* The dev's profile: name, focus limits and photo. Name and limits live in ~/.forge/config.toml ([user], [limits]),
   the photo in ~/.forge/avatar.webp; all of it syncs with the home. */
import { AreasSettings } from "./areas";
import { ClearDataSettings } from "./clear-data";
import { CropDialog, cropToWebp } from "./crop";
import { DataFolderSettings } from "./data-folder";
import { fileOf, ImagePicker } from "./image-choice";
import { InstalledSettings } from "./installed";
import { LlmSettings } from "./llm-settings";
import { MachinesSettings } from "./machines";
import { ReviewSettings } from "./review-settings";
import { SummarySettings } from "./summary";
import { Swap } from "./swap";
import { SyncSettings } from "./sync";
import { ToolsSettings } from "./tools";
import { UpdateSettings } from "./update";

type Range = Record<"wipLimit" | "coolingDays" | "deadlineHorizonDays", readonly [number, number]>;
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
      call("profile.get")
        .then((p) => {
          setProfile(p);
          setLoaded(true);
        })
        .catch(() => {}); // unknown is not "not set": asked again when the engine is back
    load();
    window.addEventListener("forge:config", load);
    return () => window.removeEventListener("forge:config", load);
  }, []);
  const send = async (r: Promise<Profile>) => setProfile(await r);
  return {
    profile,
    /* undefined while loading, null when not set: the Home asks for it */
    name: loaded ? (profile?.name ?? null) : undefined,
    save: (patch: { name?: string; limits?: Partial<Limits> }) => send(call("profile.save", patch)),
    saveName: (name: string) => send(call("profile.save", { name })),
    uploadAvatar: async (file: Blob, area: Area) => send(upload("profile.set-photo", {}, await cropToWebp(file, area))),
    removeAvatar: () => send(call("profile.remove-photo")),
  };
}
export type ProfileApi = ReturnType<typeof useProfile>;

const initials = (name: string | null | undefined) =>
  (name ?? "")
    .split(" ")
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

export function Avatar({ profile, className }: { profile: Profile | null; className?: string }) {
  return (
    <span
      className={cn(
        "bg-primary/15 text-primary relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold select-none",
        className,
      )}
    >
      <AnimatePresence initial={false}>
        {profile?.avatar ? (
          <motion.img
            key={profile.avatar}
            src={fileUrl("profile.photo", { v: profile.avatar })}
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

export function Section({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="bg-card overflow-hidden rounded-2xl border shadow-xs"
    >
      {/* the card takes the page's width; what it is on the left (up to 24rem), the fields on the right, kept together
          (up to 4xl) so a switch never ends up far from its label on a wide screen */}
      <div className="grid gap-6 p-6 md:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] md:gap-10 lg:gap-14">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-muted-foreground mt-1 max-w-sm text-sm">{description}</p>
        </div>
        {/* one column width for every card's controls: inputs, selects and chip rows fill it, switches end on its right edge */}
        <div className="w-full max-w-2xl space-y-5 [&_[role=group]]:w-fit">{children}</div>
      </div>
      {footer && <div className="bg-muted/40 flex items-center justify-end gap-3 border-t px-6 py-3">{footer}</div>}
    </motion.section>
  );
}

/* the one text field look of the settings pages */
export const inputCls =
  "bg-background focus-visible:ring-ring/40 focus-visible:border-ring w-full rounded-lg border px-3 text-sm outline-none focus-visible:ring-3";

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the field passed as children
    <label className="block space-y-1.5">
      <span className="block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="text-muted-foreground block text-xs">{hint}</span>}
    </label>
  );
}

export function Stepper({
  value,
  range,
  onChange,
  unit,
}: {
  value: number;
  range: readonly [number, number];
  onChange: (v: number) => void;
  unit?: string;
}) {
  const clamp = (v: number) => Math.min(range[1], Math.max(range[0], v));
  return (
    <div className="flex items-center gap-2">
      <div className="bg-background inline-flex items-center rounded-lg border">
        <button
          type="button"
          aria-label="−"
          onClick={() => onChange(clamp(value - 1))}
          disabled={value <= range[0]}
          className="text-muted-foreground hover:text-foreground disabled:opacity-40 grid size-9 place-items-center [&>svg]:size-4"
        >
          <Minus />
        </button>
        <input
          type="number"
          inputMode="numeric"
          min={range[0]}
          max={range[1]}
          value={value}
          onChange={(e) => e.target.value !== "" && onChange(clamp(Math.round(Number(e.target.value))))}
          className="w-12 [appearance:textfield] bg-transparent text-center text-sm tabular-nums outline-none [&::-webkit-inner-spin-button]:appearance-none"
        />
        <button
          type="button"
          aria-label="+"
          onClick={() => onChange(clamp(value + 1))}
          disabled={value >= range[1]}
          className="text-muted-foreground hover:text-foreground disabled:opacity-40 grid size-9 place-items-center [&>svg]:size-4"
        >
          <Plus />
        </button>
      </div>
      {unit && <span className="text-muted-foreground text-sm">{unit}</span>}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors",
        checked ? "bg-primary justify-end" : "bg-muted-foreground/30 justify-start",
      )}
    >
      <motion.span
        layout
        transition={{ type: "spring", stiffness: 600, damping: 35 }}
        className="bg-background size-5 rounded-full shadow-sm"
      />
    </button>
  );
}

/* Save and Discard stay with the card; the outcome ("Saved", or why not) goes to the toast. */
export function SaveBar({
  dirty,
  onSave,
  onDiscard,
}: {
  dirty: boolean;
  onSave: () => Promise<void>;
  onDiscard: () => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <>
      {dirty && (
        <Button size="sm" variant="ghost" onClick={onDiscard}>
          {t("set.discard")}
        </Button>
      )}
      <Button
        size="sm"
        disabled={!dirty || saving}
        onClick={async () => {
          setSaving(true);
          try {
            await onSave();
            toast.success(t("set.saved"));
          } catch (e) {
            toast.error((e as Error).message || t("prj.failed"));
          } finally {
            setSaving(false);
          }
        }}
      >
        {saving && <Loader2 className="animate-spin" />}
        {t("set.save")}
      </Button>
    </>
  );
}

/* This machine's name ([machine] name in local/machine.toml, never synced). Empty goes back to the computer's name. */
function MachineSettings() {
  const [saved, setSaved] = useState<Machine | null>(null);
  const [name, setName] = useState("");
  const load = () =>
    call("machine.get")
      .then((m) => {
        setSaved(m);
        setName(m.name === m.hostname ? "" : m.name);
      })
      .catch(() => {});
  useEffect(() => {
    load();
    window.addEventListener("forge:config", load);
    return () => window.removeEventListener("forge:config", load);
  }, []);
  if (!saved) return null;
  const current = saved.name === saved.hostname ? "" : saved.name;
  return (
    <Section
      title={isAway ? machineName : t("set.machine")}
      description={t("set.machineDesc")}
      footer={
        <SaveBar
          dirty={name.trim() !== current}
          onDiscard={() => setName(current)}
          onSave={async () => {
            const m = await call("machine.save", { name });
            setSaved(m);
            setName(m.name === m.hostname ? "" : m.name);
          }}
        />
      }
    >
      <Field label={t("set.machineName")} hint={t("set.machineHint")}>
        <input
          value={name}
          maxLength={saved.max}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("set.machinePh")}
          className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-10 w-full rounded-lg border px-3 text-sm outline-none focus-visible:ring-3"
        />
      </Field>
    </Section>
  );
}

/* What the close button does, on this machine ([app] close in local/machine.toml). It changes at once. */
function WindowSettings() {
  const [stays, setStays] = useState<boolean | null>(null);
  useEffect(() => {
    const load = () =>
      call("machine.get")
        .then((m) => setStays(m.closeToTray))
        .catch(() => {});
    load();
    window.addEventListener("forge:config", load);
    return () => window.removeEventListener("forge:config", load);
  }, []);
  if (stays === null) return null;
  const save = async (closeToTray: boolean) => {
    setStays(closeToTray);
    try {
      await call("machine.save", { closeToTray });
    } catch (e) {
      setStays(!closeToTray);
      toast.error((e as Error).message || t("prj.failed"));
    }
  };
  return (
    <Section title={t("set.window")} description={t("set.windowDesc")}>
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-0.5">
          <div className="text-sm font-medium">{t("set.closeToTray")}</div>
          <p className="text-muted-foreground text-xs">{t(stays ? "set.closeStays" : "set.closeQuits")}</p>
        </div>
        <Switch checked={stays} onChange={save} label={t("set.closeToTray")} />
      </div>
    </Section>
  );
}

type SettingsTab = "profile" | "areas" | "machines" | "general";
const readTab = (): SettingsTab => {
  const v = typeof window === "undefined" ? null : new URLSearchParams(location.search).get("tab");
  return v === "areas" || v === "machines" || v === "general" ? v : "profile";
};

export function SettingsPage({
  api,
  preferences,
  machine,
  live,
}: {
  api: ProfileApi;
  preferences: ReactNode;
  machine?: string | null;
  live: boolean;
}) {
  const p = api.profile;
  /* the tab lives in the address (?tab=areas), so reload, back and "Manage areas" land on it */
  const [tab, setTabState] = useState<SettingsTab>(readTab);
  useEffect(() => {
    const on = () => setTabState(readTab());
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const setTab = (k: SettingsTab) => {
    history.replaceState(null, "", k === "profile" ? "/settings" : `/settings?tab=${k}`);
    setTabState(k);
  };
  const [name, setName] = useState("");
  const [limits, setLimits] = useState<Limits | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pending, setPending] = useState<File | null>(null);
  const [picking, setPicking] = useState(false);
  const stopPicking = useCallback(() => setPicking(false), []);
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
    if (!file.type.startsWith("image/")) return void toast.error(t("set.photoType"));
    setPending(file);
  };
  const confirmCrop = async (area: Area) => {
    if (!pending) return;
    setUploading(true);
    try {
      await api.uploadAvatar(pending, area);
      setPending(null);
      toast.success(t("toast.photoSaved"));
    } catch {
      setPending(null);
      toast.error(t("set.photoFail"));
    }
    setUploading(false);
  };

  const cleanName = name.trim().replace(/\s+/g, " ");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t("set.title")}</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          {isAway ? t("mc.lead", { name: machineName }) : t("set.lead")}
        </p>
      </div>

      <div role="tablist" className="flex gap-1 border-b">
        {(["profile", "areas", "machines", "general"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "relative inline-flex cursor-pointer items-center px-3 pt-1 pb-2.5 text-sm transition-colors",
              tab === k ? "text-foreground font-medium" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t(`set.tab.${k}`)}
            {tab === k && (
              <motion.span
                layoutId="settings-tab"
                className="bg-primary absolute inset-x-1 -bottom-px h-0.5 rounded-full"
                transition={{ type: "spring", stiffness: 500, damping: 40 }}
              />
            )}
          </button>
        ))}
      </div>

      {/* Profile: who you are, and how the page looks for you. Areas: each area's identity and focus.
          Machines: the computers whose Forge is used here. General: what holds for the whole Forge (this machine, the AI model, sync). */}
      <Swap id={tab} className="space-y-6">
        {tab === "profile" ? (
          <>
            <Section
              title={t("set.profile")}
              description={t("set.profileDesc")}
              footer={
                <SaveBar
                  dirty={cleanName !== savedName}
                  onDiscard={() => setName(savedName)}
                  onSave={async () => {
                    if (!cleanName) throw new Error(t("set.nameEmpty"));
                    await api.save({ name: cleanName });
                  }}
                />
              }
            >
              <div className="space-y-1.5">
                <span className="text-sm font-medium">{t("set.photo")}</span>
                <div
                  className={cn(
                    "flex items-center gap-5 rounded-xl border border-dashed border-transparent p-2 -m-2 transition-colors",
                    dragOver && "border-primary bg-primary/5",
                  )}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    upload(e.dataTransfer.files[0]);
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setPicking(true)}
                    className="group relative rounded-full"
                    aria-label={t("set.upload")}
                  >
                    <Avatar profile={p} className="size-20 text-2xl" />
                    <span className="absolute inset-0 grid place-items-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 [&>svg]:size-5">
                      {uploading ? <Loader2 className="animate-spin" /> : <ImageUp />}
                    </span>
                  </button>
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => setPicking(true)} disabled={uploading}>
                        {uploading ? <Loader2 className="animate-spin" /> : <ImageUp />}
                        {p.avatar ? t("set.change") : t("set.upload")}
                      </Button>
                      {p.avatar && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => api.removeAvatar().then(() => toast(t("toast.photoRemoved")))}
                          disabled={uploading}
                        >
                          <Trash2 />
                          {t("set.remove")}
                        </Button>
                      )}
                    </div>
                    <p className="text-muted-foreground text-xs">{t("set.photoHint")}</p>
                  </div>
                  {picking && (
                    <ImagePicker
                      onClose={stopPicking}
                      onPick={([image]) => {
                        stopPicking();
                        fileOf(image!).then(upload, (e: Error) => toast.error(e.message));
                      }}
                    />
                  )}
                  <AnimatePresence>
                    {pending && (
                      <CropDialog
                        key={pending.name + pending.lastModified}
                        file={pending}
                        shape="round"
                        onCancel={() => setPending(null)}
                        onConfirm={confirmCrop}
                      />
                    )}
                  </AnimatePresence>
                </div>
              </div>
              <Field label={t("set.name")} hint={t("set.nameHint")}>
                <input
                  value={name}
                  maxLength={40}
                  onChange={(e) => setName(e.target.value)}
                  className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-10 w-full rounded-lg border px-3 text-sm outline-none focus-visible:ring-3"
                />
              </Field>
            </Section>

            <Section title={t("set.prefs")} description={t("set.prefsDesc")}>
              {preferences}
            </Section>
          </>
        ) : tab === "areas" ? (
          <AreasSettings range={range} />
        ) : tab === "machines" ? (
          <MachinesSettings live={live} />
        ) : (
          <>
            <MachineSettings />
            <DataFolderSettings />
            {!isAway && <WindowSettings />}
            <InstalledSettings />
            <ToolsSettings />
            <LlmSettings machine={machine ?? null} />
            <SummarySettings />
            <ReviewSettings />
            <SyncSettings />
            <UpdateSettings />
            <ClearDataSettings />
          </>
        )}
      </Swap>
    </div>
  );
}
