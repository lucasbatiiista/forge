"use client";
import { AlertTriangle, CloudOff, Loader2, Trash2 } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/engine";
import { isAway, machineName, ownStorage } from "@/lib/machine";
import { cn } from "@/lib/utils";
import type { ClearPart, ClearPreview } from "@/model/answers";
import { t } from "@/model/i18n";
import { Modal } from "./modal";
import { inputCls, Section } from "./profile";

/* Deleting the user's data for good, one part at a time or everything. The engine says what there is and what must go
   along (crates/forge-engine/src/clear.rs); here it is only chosen. */

const GROUPS = {
  content: ["tasks", "notes", "files", "intents", "activity", "trash"],
  places: ["projects", "areas"],
  settings: ["profile", "preferences", "projectSettings", "ai", "sync"],
};
/** Said by the page that opens after clearing. */
const NOTICE = "forge-clear-notice";

export function useClearNotice() {
  useEffect(() => {
    const kind = sessionStorage.getItem(NOTICE);
    if (!kind) return;
    sessionStorage.removeItem(NOTICE);
    if (kind === "left") toast.warning(t("cd.left"));
    else toast.success(t("cd.done"));
  }, []);
}

export function ClearDataSettings() {
  const [open, setOpen] = useState(false);
  return (
    <Section title={t("cd.title")} description={t("cd.desc")}>
      <Button
        size="sm"
        variant="outline"
        className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={() => setOpen(true)}
      >
        <Trash2 />
        {t("cd.open")}
      </Button>
      <AnimatePresence>{open && <ClearDialog onClose={() => setOpen(false)} />}</AnimatePresence>
    </Section>
  );
}

/* what the window itself keeps. The language stays: the next screen has to be read */
function forget(parts: Set<string>) {
  for (const key of ownStorage.keys()) {
    const ofProjects = key === "forge-quick-note-project" || key.startsWith("forge-gnotes-");
    const goes = parts.has("preferences") ? key.startsWith("forge-") && key !== "forge-lang" : ofProjects;
    if (goes && (parts.has("preferences") || parts.has("projects"))) ownStorage.removeItem(key);
  }
}

/* the engine gives its place to another one, which starts from what is left */
async function nextEngine() {
  await new Promise((go) => setTimeout(go, 400));
  for (let i = 0; i < 50; i++) {
    try {
      return void (await call("profile.get"));
    } catch {
      await new Promise((go) => setTimeout(go, 200));
    }
  }
}

function ClearDialog({ onClose }: { onClose: () => void }) {
  const [preview, setPreview] = useState<ClearPreview | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [typed, setTyped] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const typedId = useId();
  useEffect(() => {
    call("data.clear-preview").then(
      (p) => {
        setPreview(p);
        setChosen(new Set(p.parts.map((x) => x.id)));
      },
      (e: Error) => setWhy(e.message),
    );
  }, []);

  const parts = preview?.parts ?? [];
  const phrase = t("cd.phrase");
  const confirmed = typed.trim().toLowerCase() === phrase;
  const every = parts.length > 0 && chosen.size === parts.length;
  const can = confirmed && chosen.size > 0 && !busy && !preview?.busy;

  /* a project does not go without what is in it, and what is in it does not stay without the project */
  const toggle = (part: ClearPart, on: boolean) => {
    const next = new Set(chosen);
    if (on) for (const id of [part.id, ...part.needs]) next.add(id);
    else for (const p of parts) if (p.id === part.id || p.needs.includes(part.id)) next.delete(p.id);
    setChosen(next);
    setWhy("");
  };

  const run = async () => {
    if (!can) return;
    setBusy(true);
    setWhy("");
    try {
      const done = await call("data.clear", {
        parts: [...chosen],
        confirm: phrase,
        loseUnsaved: chosen.has("intents") && !!preview?.unsaved.length, // the dialog named them
      });
      forget(chosen);
      sessionStorage.setItem(NOTICE, done.left.length ? "left" : "done");
      await nextEngine();
      if (chosen.has("projects") || chosen.has("profile")) location.href = "/";
      else location.reload();
    } catch (e) {
      setWhy((e as Error).message);
      setBusy(false);
    }
  };

  const synced = [...GROUPS.content, ...GROUPS.places, "profile", "preferences", "projectSettings"].some(
    (id) => id !== "trash" && chosen.has(id),
  );

  return (
    <Modal
      title={t("cd.dialog")}
      wide="xl"
      onClose={() => !busy && onClose()}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>
            {t("setup.cancel")}
          </Button>
          <Button size="sm" variant="destructive" onClick={() => void run()} disabled={!can}>
            {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
            {t(busy ? "cd.busy" : every ? "cd.all" : "cd.some", { n: chosen.size })}
          </Button>
        </>
      }
    >
      <form
        className="-mx-1 max-h-[calc(100dvh-13rem)] space-y-4 overflow-y-auto px-1 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div className="border-destructive/40 bg-destructive/10 flex gap-3 rounded-lg border px-3 py-2.5 text-sm">
          <AlertTriangle className="text-destructive mt-0.5 size-4 shrink-0" />
          <div>
            <p className="text-destructive font-medium">{t("cd.alert")}</p>
            {isAway && <p className="mt-0.5 font-medium">{t("mc.on", { name: machineName })}</p>}
            <p className="text-muted-foreground mt-0.5">{t("cd.alertDesc")}</p>
          </div>
        </div>

        {!preview && !why && <Loader2 className="text-muted-foreground mx-auto my-8 size-5 animate-spin" />}
        {preview && (
          <fieldset disabled={busy} className="overflow-hidden rounded-lg border">
            <legend className="sr-only">{t("cd.what")}</legend>
            <Row
              id="all"
              label={t("cd.everything")}
              checked={every}
              some={chosen.size > 0 && !every}
              onChange={() => setChosen(every ? new Set() : new Set(parts.map((p) => p.id)))}
              className="bg-muted/40 border-b px-3 py-2.5"
              focus
            />
            {/* the list scrolls, the alert and the confirmation stay in sight */}
            <div className="max-h-[max(9rem,calc(100dvh-32rem))] space-y-3 overflow-y-auto p-3">
              {Object.entries(GROUPS).map(([group, ids]) => (
                <div key={group}>
                  <p className="text-muted-foreground mb-1 text-xs font-medium">{t(`cd.group.${group}`)}</p>
                  {ids.map((id) => {
                    const part = parts.find((p) => p.id === id);
                    if (!part) return null;
                    return (
                      <Row
                        key={id}
                        id={id}
                        label={t(`cd.part.${id}`)}
                        hint={t(`cd.hint.${id}`)}
                        count={part.count}
                        checked={chosen.has(id)}
                        onChange={(on) => toggle(part, on)}
                        className="py-1.5"
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </fieldset>
        )}

        {preview?.sync && (chosen.has("sync") || synced) && (
          <Note warn={!chosen.has("sync")} icon={<CloudOff />}>
            {t(chosen.has("sync") ? "cd.syncOff" : "cd.syncOn", { remote: preview.remote ?? "" })}
          </Note>
        )}
        {preview && preview.unsaved.length > 0 && chosen.has("intents") && (
          <Note warn icon={<AlertTriangle />}>
            {t("cd.unsaved", { list: preview.unsaved.join(", ") })}
          </Note>
        )}
        {preview?.busy && (
          <Note warn icon={<AlertTriangle />}>
            {t("df.err.agent")}
          </Note>
        )}

        <div className="space-y-1.5">
          <label htmlFor={typedId} className="block text-sm">
            {t("cd.typeBefore")} <strong className="font-mono font-semibold select-text">{phrase}</strong>{" "}
            {t("cd.typeAfter")}
          </label>
          <input
            id={typedId}
            value={typed}
            disabled={busy || !preview}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
            className={cn(inputCls, "h-9 font-mono")}
          />
        </div>
        {why && (
          <p role="alert" className="text-destructive text-sm break-words">
            {why}
          </p>
        )}
      </form>
    </Modal>
  );
}

function Note({ warn, icon, children }: { warn: boolean; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <p
      className={cn(
        "flex gap-2 text-sm break-words [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
        warn ? "text-warning" : "text-muted-foreground",
      )}
    >
      {icon}
      <span className="min-w-0">{children}</span>
    </p>
  );
}

function Row({
  id,
  label,
  hint,
  count,
  checked,
  some,
  onChange,
  className,
  focus,
}: {
  id: string;
  label: string;
  hint?: string;
  count?: number | null;
  checked: boolean;
  some?: boolean;
  onChange: (on: boolean) => void;
  className?: string;
  focus?: boolean;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = !!some;
  }, [some]);
  useEffect(() => {
    if (focus) box.current?.focus();
  }, [focus]);
  return (
    <label className={cn("flex cursor-pointer items-start gap-2.5 text-sm", className)}>
      <input
        ref={box}
        type="checkbox"
        checked={checked}
        aria-describedby={hint ? `clear-${id}` : undefined}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-primary mt-0.5 size-4 shrink-0"
      />
      <span className="min-w-0 flex-1">
        <span className="font-medium">{label}</span>
        {hint && (
          <span id={`clear-${id}`} className="text-muted-foreground block text-xs">
            {hint}
          </span>
        )}
      </span>
      {typeof count === "number" && (
        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
          {count.toLocaleString(document.documentElement.lang)}
        </span>
      )}
    </label>
  );
}
