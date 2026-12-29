"use client";
import { type ComponentProps, lazy, Suspense } from "react";
/* The window to choose an image (image-picker.tsx), for whoever needs one. It is loaded when it opens: it needs most of
   the page's modules, and some of them use it. */
import { fileUrl } from "@/lib/engine";
import { t } from "@/model/i18n";

const Window = lazy(() => import("./image-picker").then((m) => ({ default: m.ImagePicker })));
export const ImagePicker = (props: ComponentProps<typeof Window>) => (
  <Suspense>
    <Window {...props} />
  </Suspense>
);

export type Picked = { projectId: string; path: string; name: string };
/* the image itself, to cut or to copy to another project */
export async function fileOf(p: Picked): Promise<File> {
  const r = await fetch(fileUrl("file.read", { project: p.projectId, path: p.path }));
  if (!r.ok) throw new Error(t("fl.gone"));
  const blob = await r.blob();
  return new File([blob], p.name, { type: blob.type });
}
