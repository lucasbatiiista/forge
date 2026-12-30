"use client";
/* A popover anchored to its trigger, drawn in a portal with fixed position (a card's overflow never clips it; it flips up
   near the bottom and stays inside the window; opening scrolls nothing). Closes on a click outside or Esc. Carries
   `data-popover`, so a modal under it ignores that Esc. */
import { AnimatePresence, motion } from "motion/react";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export function Popover({
  open,
  onClose,
  anchor,
  children,
  width = 320,
  align = "start",
  className,
}: {
  open: boolean;
  onClose: () => void;
  anchor: React.RefObject<HTMLElement | null>;
  children: ReactNode;
  width?: number;
  align?: "start" | "end";
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const h = box.current?.offsetHeight ?? 360,
        below = window.innerHeight - r.bottom;
      const up = below < h + 12 && r.top > below;
      const x = align === "end" ? r.right - width : r.left;
      const left = Math.max(8, Math.min(x, window.innerWidth - width - 8));
      setPos(
        up
          ? {
              position: "fixed",
              left,
              width,
              bottom: window.innerHeight - r.top + 6,
              maxHeight: r.top - 12,
              transformOrigin: `bottom ${align === "end" ? "right" : "left"}`,
            }
          : {
              position: "fixed",
              left,
              width,
              top: r.bottom + 6,
              maxHeight: below - 12,
              transformOrigin: `top ${align === "end" ? "right" : "left"}`,
            },
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, width, align, anchor]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const n = e.target as Node;
      if (box.current?.contains(n) || anchor.current?.contains(n)) return;
      if ((n as Element).closest?.("[data-popover]")) return; // a select or calendar opened from inside
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const others = [...document.querySelectorAll("[data-popover]")].filter((x) => x !== box.current);
      if (others.length) return; // an inner popover closes first
      e.stopPropagation();
      onClose();
      anchor.current?.focus({ preventScroll: true });
    };
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key, true);
    };
  }, [open, onClose, anchor]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          ref={box}
          data-popover
          role="dialog"
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.98 }}
          transition={{ duration: 0.14, ease: "easeOut" }}
          style={pos ?? { position: "fixed", left: -9999, top: 0, width }}
          className={cn(
            "bg-popover text-popover-foreground z-[90] flex flex-col overflow-hidden rounded-xl border shadow-lg",
            className,
          )}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
