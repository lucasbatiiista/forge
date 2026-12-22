"use client";
/* A select drawn by Forge, never the browser's native one: a trigger like the text inputs, and a menu that opens under it
   with a check on the current option. With `search`, a filter field on top (long lists, such as a provider's models);
   the typed text can also be picked as is (`allowCustom`). Keyboard: ↑/↓ move, Enter picks, Esc closes. */
import { Check, ChevronDown, Search } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export interface SelectOption {
  value: string;
  label?: ReactNode;
  hint?: ReactNode;
  disabled?: boolean; // shown in gray, and cannot be chosen
  text?: string; // what the search looks at when the label is not plain text
}

export function Select({
  value,
  options,
  onChange,
  placeholder,
  search = false,
  searchPlaceholder,
  empty,
  allowCustom,
  customLabel,
  className,
  mono,
  ariaLabel,
  trigger,
  triggerClassName,
  menuWidth = 192,
}: {
  value: string;
  options: SelectOption[];
  onChange: (v: string) => void;
  placeholder?: string;
  search?: boolean;
  searchPlaceholder?: string;
  empty?: string;
  allowCustom?: boolean;
  customLabel?: (q: string) => ReactNode;
  className?: string;
  mono?: boolean;
  ariaLabel?: string;
  /* a trigger drawn by the caller (a status chip, a priority chip) in place of the text-field look */
  trigger?: ReactNode;
  triggerClassName?: string;
  /* the menu is at least this wide (px), so a small chip still opens a readable menu */
  menuWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  /* the menu lives in a portal with fixed position: a card's overflow never clips it, and opening it moves nothing */
  const [pos, setPos] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const r = root.current?.getBoundingClientRect();
      if (!r) return;
      const below = window.innerHeight - r.bottom,
        want = 340;
      const up = below < want && r.top > below;
      const width = Math.max(r.width, menuWidth);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      setPos(
        up
          ? {
              position: "fixed",
              left,
              width,
              bottom: window.innerHeight - r.top + 6,
              maxHeight: Math.min(want, r.top - 12),
              transformOrigin: "bottom",
            }
          : {
              position: "fixed",
              left,
              width,
              top: r.bottom + 6,
              maxHeight: Math.min(want, below - 12),
              transformOrigin: "top",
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
  }, [open]);
  /* scrolls only the list, never the page */
  const reveal = (i: number, center = false) => {
    const ul = list.current,
      li = ul?.querySelector<HTMLElement>(`[data-i="${i}"]`);
    if (!ul || !li) return;
    if (center) ul.scrollTop = li.offsetTop - ul.clientHeight / 2 + li.offsetHeight / 2;
    else if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight)
      ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight;
  };

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const base = s
      ? options.filter(
          (o) =>
            o.value.toLowerCase().includes(s) ||
            (o.text ?? (typeof o.label === "string" ? o.label : "")).toLowerCase().includes(s),
        )
      : options;
    if (allowCustom && s && !options.some((o) => o.value.toLowerCase() === s))
      return [...base, { value: q.trim(), label: customLabel ? customLabel(q.trim()) : q.trim() }];
    return base;
  }, [q, options, allowCustom, customLabel]);

  /* opening starts on the current option, scrolled into view */
  useEffect(() => {
    if (!open) return;
    setQ("");
    const i = Math.max(
      0,
      options.findIndex((o) => o.value === value),
    );
    setActive(i);
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true });
      reveal(i, true);
    });
    const away = (e: MouseEvent) => {
      const n = e.target as Node;
      if (!root.current?.contains(n) && !menu.current?.contains(n)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    reveal(active);
  }, [active]);

  const pick = (v: string) => {
    if (options.find((o) => o.value === v)?.disabled) return;
    onChange(v);
    setOpen(false);
    root.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(shown.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (shown[active]) pick(shown[active].value);
    }
  };
  const current = options.find((o) => o.value === value);

  return (
    <div ref={root} className={cn("relative", className)}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (open) onKey(e);
          else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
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
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                mono && "font-mono text-[0.8rem]",
                !value && "text-muted-foreground",
              )}
            >
              {value ? (current?.label ?? value) : placeholder}
            </span>
            <ChevronDown
              className={cn("text-muted-foreground size-4 shrink-0 transition-transform", open && "rotate-180")}
            />
          </>
        )}
      </button>
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && pos && (
              <motion.div
                ref={menu}
                data-popover
                onKeyDown={onKey}
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98 }}
                transition={{ duration: 0.14, ease: "easeOut" }}
                style={pos}
                className="bg-popover text-popover-foreground z-[100] flex flex-col overflow-hidden rounded-lg border shadow-lg"
              >
                {search && (
                  <div className="flex items-center gap-2 border-b px-3">
                    <Search className="text-muted-foreground size-4 shrink-0" />
                    <input
                      ref={input}
                      value={q}
                      onChange={(e) => {
                        setQ(e.target.value);
                        setActive(0);
                      }}
                      placeholder={searchPlaceholder}
                      spellCheck={false}
                      className="placeholder:text-muted-foreground h-10 w-full bg-transparent text-sm outline-none"
                    />
                  </div>
                )}
                <ul
                  ref={list}
                  id={id}
                  role="listbox"
                  tabIndex={-1}
                  className="relative min-h-0 flex-1 overflow-y-auto p-1"
                >
                  {shown.length === 0 && <li className="text-muted-foreground px-2.5 py-2 text-sm">{empty}</li>}
                  {shown.map((o, i) => (
                    <li
                      key={o.value}
                      data-i={i}
                      role="option"
                      aria-selected={o.value === value}
                      aria-disabled={o.disabled || undefined}
                      onMouseMove={() => setActive(i)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(o.value)}
                      className={cn(
                        "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm",
                        i === active && !o.disabled && "bg-accent text-accent-foreground",
                        o.disabled && "text-muted-foreground cursor-not-allowed opacity-60",
                      )}
                    >
                      <span
                        className={cn(
                          "flex min-w-0 flex-1 items-center gap-2 truncate",
                          mono && "font-mono text-[0.8rem]",
                        )}
                      >
                        {o.label ?? o.value}
                      </span>
                      {o.hint && <span className="text-muted-foreground shrink-0 text-xs">{o.hint}</span>}
                      <Check
                        className={cn("text-primary size-4 shrink-0", o.value === value ? "opacity-100" : "opacity-0")}
                      />
                    </li>
                  ))}
                </ul>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  );
}
