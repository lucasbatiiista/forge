"use client";
import { FolderInput, FolderOpen, Loader2 } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/engine";
import { isAway, machineName } from "@/lib/machine";
import { cn } from "@/lib/utils";
import type { DataFolder, DataTarget } from "@/model/answers";
import { t } from "@/model/i18n";
import { BrowseButton } from "./browse-button";
import { Modal } from "./modal";
import { inputCls, Section } from "./profile";

/* Where this machine keeps the user's data: open it in the system's file manager, or take it to another folder. */
export function DataFolderSettings() {
  const [data, setData] = useState<DataFolder | null>(null);
  const [moving, setMoving] = useState(false);
  const load = () => void call("data.folder").then(setData, () => {});
  useEffect(load, []);
  if (!data) return null;
  return (
    <Section title={t("df.title")} description={t("df.desc")}>
      <div className="space-y-3">
        <p className="bg-muted/40 rounded-lg border px-3 py-2 font-mono text-sm break-all select-text">{data.path}</p>
        <div className="flex flex-wrap gap-2">
          {data.manager && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => call("data.open").catch((e: Error) => toast.error(e.message))}
            >
              <FolderOpen />
              {t("fl.revealFolder", { app: t(`fl.app.${data.manager}`) })}
            </Button>
          )}
          {!data.fixed && (
            <Button size="sm" variant="outline" onClick={() => setMoving(true)}>
              <FolderInput />
              {t("df.move")}
            </Button>
          )}
        </div>
        {data.fixed && <p className="text-muted-foreground text-xs">{t("df.fixed")}</p>}
      </div>
      <AnimatePresence>
        {moving && (
          <MoveDialog
            onClose={() => setMoving(false)}
            onMoved={(path) => {
              setMoving(false);
              setData({ ...data, path }); // the engine is giving its place to the next one: not asked now
            }}
          />
        )}
      </AnimatePresence>
    </Section>
  );
}

function MoveDialog({ onClose, onMoved }: { onClose: () => void; onMoved: (path: string) => void }) {
  const [path, setPath] = useState("");
  const [to, setTo] = useState<DataTarget | null>(null);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  /* says where it would go while the path is typed */
  useEffect(() => {
    setTo(null);
    setWhy("");
    if (!path.trim()) return;
    let old = false;
    const wait = setTimeout(
      () =>
        call("data.check", { path }).then(
          (r) => !old && setTo(r),
          (e: Error) => !old && setWhy(e.message),
        ),
      250,
    );
    return () => {
      old = true;
      clearTimeout(wait);
    };
  }, [path]);
  const move = async () => {
    if (!to || busy) return;
    setBusy(true);
    try {
      await call("data.move", { path: to.path, useExisting: to.existing });
      if (to.existing) return location.reload(); // other data: nothing on the screen is of it
      toast.success(t("df.moved"), { description: to.path });
      onMoved(to.path);
    } catch (e) {
      setWhy((e as Error).message);
      setTo(null);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t("df.moveTitle")}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>
            {t("setup.cancel")}
          </Button>
          <Button size="sm" onClick={() => void move()} disabled={!to || busy}>
            {busy && <Loader2 className="animate-spin" />}
            {t(busy ? "df.moving" : to?.existing ? "df.use" : "df.moveHere")}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void move();
        }}
      >
        <p className="text-muted-foreground text-sm">{t("df.moveDesc")}</p>
        {isAway && <p className="text-sm font-medium">{t("mc.on", { name: machineName })}</p>}
        <div className="flex gap-2">
          <input
            autoFocus
            value={path}
            disabled={busy}
            aria-label={t("df.new")}
            placeholder={t("df.new")}
            onChange={(e) => setPath(e.target.value)}
            className={cn(inputCls, "h-9 min-w-0 flex-1")}
          />
          <BrowseButton start={path} title={t("df.moveTitle")} onPick={setPath} />
        </div>
        {to && (
          <p className={cn("text-sm break-words", to.existing ? "text-warning" : "text-muted-foreground")}>
            {t(to.existing ? "df.existing" : "df.goes", { path: to.path })}
          </p>
        )}
        {why && (
          <p role="alert" className="text-destructive text-sm break-words">
            {why}
          </p>
        )}
      </form>
    </Modal>
  );
}
