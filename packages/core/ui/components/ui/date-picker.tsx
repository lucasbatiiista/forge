"use client";
/* A date picker drawn by Forge, never the browser's native one: a trigger like the text inputs (or a caller's own), and a
   calendar in a portal with fixed position (a card's overflow never clips it; it flips up near the bottom; opening
   scrolls nothing). Value and onChange use "YYYY-MM-DD" ("" for none). Keyboard: arrows move a day/week,
   PageUp/PageDown a month, Enter picks, Esc closes. Names of months and days follow the page's language. */
import { t } from "@forge/shared";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (v: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? new Date(+m[1]!, +m[2]! - 1, +m[3]!) : null;
};
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d: Date, n: number) => {
  const x = new Date(d.getFullYear(), d.getMonth() + n, 1);
  return new Date(
    x.getFullYear(),
    x.getMonth(),
    Math.min(d.getDate(), new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()),
  );
};
const lang = () => (typeof document !== "undefined" && document.documentElement.lang) || "en";

export function formatDate(v: string): string {
  const d = parse(v);
  return d ? d.toLocaleDateString(lang(), { day: "numeric", month: "short", year: "numeric" }) : v;
}

export function DatePicker({
  value,
  onChange,
  placeholder,
  className,
  clearable = true,
  trigger,
  triggerClassName,
  ariaLabel,
  tone,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  clearable?: boolean;
  /* a trigger drawn by the caller in place of the text-field look */
  trigger?: ReactNode;
  triggerClassName?: string;
  ariaLabel?: string;
  /* "late": the date shows in red */
  tone?: "late";
}) {
  const [open, setOpen] = useState(false);
  const selected = parse(value);
  const [focus, setFocus] = useState<Date>(() => selected ?? new Date());
  const root = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const r = root.current?.getBoundingClientRect();
      if (!r) return;
      const w = 288,
        h = 340,
        below = window.innerHeight - r.bottom;
      const up = below < h && r.top > below;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
      setPos(
        up
          ? {
              position: "fixed",
              left,
              width: w,
              bottom: window.innerHeight - r.top + 6,
              transformOrigin: "bottom left",
            }
          : { position: "fixed", left, width: w, top: r.bottom + 6, transformOrigin: "top left" },
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setFocus(parse(value) ?? new Date());
    requestAnimationFrame(() => pop.current?.focus({ preventScroll: true }));
    const away = (e: MouseEvent) => {
      const n = e.target as Node;
      if (!root.current?.contains(n) && !pop.current?.contains(n)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    setOpen(false);
    root.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  };
  const pick = (d: Date | null) => {
    onChange(d ? iso(d) : "");
    close();
  };
  const onKey = (e: React.KeyboardEvent) => {
    const move: Record<string, () => Date> = {
      ArrowLeft: () => addDays(focus, -1),
      ArrowRight: () => addDays(focus, 1),
      ArrowUp: () => addDays(focus, -7),
      ArrowDown: () => addDays(focus, 7),
      PageUp: () => addMonths(focus, -1),
      PageDown: () => addMonths(focus, 1),
    };
    if (move[e.key]) {
      e.preventDefault();
      setFocus(move[e.key]!());
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(focus);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  /* six weeks from the Sunday (en, pt-BR) on or before the 1st */
  const first = new Date(focus.getFullYear(), focus.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const today = iso(new Date());
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    addDays(start, i).toLocaleDateString(lang(), { weekday: "narrow" }),
  );
  const month = focus.toLocaleDateString(lang(), { month: "long", year: "numeric" });

  return (
    <div ref={root} className={cn("relative", className)}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={
          trigger !== undefined
            ? cn("focus-visible:ring-ring/40 cursor-pointer outline-none focus-visible:ring-2", triggerClassName)
            : cn(
                "bg-background focus-visible:ring-ring/40 focus-visible:border-ring flex h-10 w-full cursor-pointer items-center gap-2 rounded-lg border px-3 text-left text-sm outline-none transition-colors focus-visible:ring-3",
                open && "border-ring ring-ring/40 ring-3",
                triggerClassName,
              )
        }
      >
        {trigger !== undefined ? (
          trigger
        ) : (
          <>
            <CalendarDays className="text-muted-foreground size-4 shrink-0" />
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                !value && "text-muted-foreground",
                tone === "late" && value && "text-destructive font-medium",
              )}
            >
              {value ? formatDate(value) : (placeholder ?? t("dp.pick"))}
            </span>
            {clearable && value && <span className="w-4 shrink-0" />}
          </>
        )}
      </button>
      {trigger === undefined && clearable && value && (
        <button
          type="button"
          aria-label={t("dp.clear")}
          onClick={() => onChange("")}
          className="text-muted-foreground hover:text-foreground hover:bg-muted absolute top-1/2 right-2 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-md [&>svg]:size-3.5"
        >
          <X />
        </button>
      )}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && pos && (
              <motion.div
                ref={pop}
                data-popover
                role="dialog"
                aria-label={ariaLabel ?? t("dp.pick")}
                tabIndex={-1}
                onKeyDown={onKey}
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98 }}
                transition={{ duration: 0.14, ease: "easeOut" }}
                style={pos}
                className="bg-popover text-popover-foreground z-[100] rounded-xl border p-3 shadow-lg outline-none"
              >
                <div className="mb-2 flex items-center gap-1">
                  <span className="flex-1 pl-1 text-sm font-semibold capitalize">{month}</span>
                  <button
                    type="button"
                    aria-label={t("dp.prev")}
                    onClick={() => setFocus((f) => addMonths(f, -1))}
                    className="hover:bg-muted text-muted-foreground hover:text-foreground grid size-7 cursor-pointer place-items-center rounded-md [&>svg]:size-4"
                  >
                    <ChevronLeft />
                  </button>
                  <button
                    type="button"
                    aria-label={t("dp.next")}
                    onClick={() => setFocus((f) => addMonths(f, 1))}
                    className="hover:bg-muted text-muted-foreground hover:text-foreground grid size-7 cursor-pointer place-items-center rounded-md [&>svg]:size-4"
                  >
                    <ChevronRight />
                  </button>
                </div>
                <div className="text-muted-foreground mb-1 grid grid-cols-7 text-center text-[0.7rem] font-medium uppercase">
                  {weekdays.map((w, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: weekday initials can repeat (S, S); the column is the identity
                    <span key={i} className="py-1">
                      {w}
                    </span>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-0.5">
                  {days.map((d) => {
                    const k = iso(d),
                      out = d.getMonth() !== focus.getMonth(),
                      sel = k === value,
                      foc = k === iso(focus);
                    return (
                      <button
                        key={k}
                        type="button"
                        tabIndex={-1}
                        onClick={() => pick(d)}
                        onMouseEnter={() => setFocus(d)}
                        className={cn(
                          "relative grid h-8 cursor-pointer place-items-center rounded-md text-sm tabular-nums transition-colors",
                          out && "text-muted-foreground/50",
                          sel
                            ? "bg-primary text-primary-foreground font-semibold"
                            : foc
                              ? "bg-accent text-accent-foreground"
                              : "hover:bg-muted",
                          k === today && !sel && "text-primary font-semibold",
                        )}
                      >
                        {d.getDate()}
                        {k === today && (
                          <span
                            className={cn(
                              "absolute bottom-1 size-1 rounded-full",
                              sel ? "bg-primary-foreground" : "bg-primary",
                            )}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex items-center justify-between border-t pt-2">
                  <button
                    type="button"
                    onClick={() => pick(new Date())}
                    className="text-primary hover:bg-primary/10 cursor-pointer rounded-md px-2 py-1 text-sm font-medium"
                  >
                    {t("dp.today")}
                  </button>
                  {clearable && value && (
                    <button
                      type="button"
                      onClick={() => pick(null)}
                      className="text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer rounded-md px-2 py-1 text-sm"
                    >
                      {t("dp.clear")}
                    </button>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  );
}
