"use client";
import { Loader2, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import Cropper, { type Area } from "react-easy-crop";
import { Button } from "@/components/ui/button";
/* Crop before upload, shared by the profile photo and the project image: drag to position, zoom, then only the
   chosen square is sent, as a 256 px WebP. */
import { t } from "@/model/i18n";

/* The chosen square of the image (in its own pixels) becomes a 256 px WebP: small, and the same everywhere. */
export async function cropToWebp(file: Blob, area: Area): Promise<Blob> {
  const img = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, 256, 256);
  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), "image/webp", 0.86));
}

/* Crop before upload (the GitHub/Slack pattern): round mask for people, a rounded square for projects, drag to position, zoom with the slider, the buttons or
   the wheel. Enter confirms, Esc cancels. */
export function CropDialog({
  file,
  shape,
  onCancel,
  onConfirm,
}: {
  file: File;
  shape: "round" | "rect";
  onCancel: () => void;
  onConfirm: (area: Area) => Promise<void>;
}) {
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
    try {
      await onConfirm(area);
    } finally {
      setBusy(false);
    }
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
    <motion.div
      className="fixed inset-page z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={t(shape === "round" ? "crop.title" : "crop.titleImage")}
        className="bg-card w-full max-w-md overflow-hidden rounded-2xl border shadow-2xl"
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
      >
        <div className="px-6 pt-5 pb-4">
          <h2 className="font-semibold">{t(shape === "round" ? "crop.title" : "crop.titleImage")}</h2>
          <p className="text-muted-foreground mt-0.5 text-sm">{t("crop.hint")}</p>
        </div>
        <div className="relative h-80 bg-neutral-950">
          {src && (
            <Cropper
              image={src}
              crop={crop}
              zoom={zoom}
              minZoom={1}
              maxZoom={4}
              aspect={1}
              cropShape={shape}
              classes={shape === "rect" ? { cropAreaClassName: "rounded-[22%]" } : undefined}
              showGrid={false}
              onCropChange={setCrop}
              onZoomChange={setZoom}
              onCropComplete={(_, px) => setArea(px)}
            />
          )}
        </div>
        <div className="flex items-center gap-3 px-6 py-4">
          <button
            type="button"
            onClick={() => step(-0.2)}
            aria-label={t("crop.zoomOut")}
            className="text-muted-foreground hover:text-foreground [&>svg]:size-4"
          >
            <ZoomOut />
          </button>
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
          <button
            type="button"
            onClick={() => step(0.2)}
            aria-label={t("crop.zoomIn")}
            className="text-muted-foreground hover:text-foreground [&>svg]:size-4"
          >
            <ZoomIn />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setCrop({ x: 0, y: 0 });
            }}
            title={t("crop.reset")}
            aria-label={t("crop.reset")}
            className="text-muted-foreground hover:text-foreground ml-1 [&>svg]:size-4"
          >
            <RotateCcw />
          </button>
        </div>
        <div className="bg-muted/40 flex justify-end gap-2 border-t px-6 py-3">
          <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
            {t("setup.cancel")}
          </Button>
          <Button size="sm" onClick={confirm} disabled={!area || busy}>
            {busy && <Loader2 className="animate-spin" />}
            {t("crop.apply")}
          </Button>
        </div>
      </motion.div>
    </motion.div>
  );
}
