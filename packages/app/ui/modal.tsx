"use client";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  wide?: boolean | "xl" | "2xl";
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    /* Esc closes only the dialog on top (the WIP question can open over New project) */
    const esc = (e: KeyboardEvent) => {
      const all = document.querySelectorAll("[role=dialog][aria-modal]");
      if (e.key === "Escape" && all[all.length - 1] === ref.current) onClose();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  });
  return (
    <motion.div
      className="fixed inset-page z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          "bg-card w-full overflow-hidden rounded-2xl border shadow-2xl",
          wide === "2xl" ? "max-w-3xl" : wide === "xl" ? "max-w-2xl" : wide ? "max-w-lg" : "max-w-md",
        )}
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
      >
        <div className="space-y-4 px-6 pt-5 pb-5">
          <h2 className="font-semibold">{title}</h2>
          {children}
        </div>
        <div className="bg-muted/40 flex items-center justify-end gap-2 border-t px-6 py-3">{footer}</div>
      </motion.div>
    </motion.div>
  );
}
