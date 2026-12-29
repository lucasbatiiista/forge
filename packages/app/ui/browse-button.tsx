"use client";
import { FolderOpen, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/engine";
import { t } from "@/model/i18n";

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
    call("folder.can-pick").then(
      (r) => setAvailable(r.available),
      () => {},
    );
  }, []);
  if (!available) return null;
  const pick = async () => {
    setOpen(true);
    try {
      const { path } = await call("folder.pick", { start: start.trim(), title });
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
