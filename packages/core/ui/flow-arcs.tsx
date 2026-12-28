"use client";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export type Arc = {
  id: string;
  from: number; // the step, by its place; a step can lead back to itself
  to: number;
  label: string;
  level?: number; // how far from the steps, so that two do not cross
  times?: number; // how many times it was taken
  live?: boolean; // the work is where it led
};

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const seen = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, []);
  return [ref, width] as const;
}

const STEP = 22;
const FIRST = 14;
const R = 8;
export const said = (a: Arc) => (a.times && a.times > 1 ? `${a.label} · ${a.times}×` : a.label);
const tone = (a: Arc) => (a.live ? "text-destructive" : a.times ? "text-warning" : "text-muted-foreground/60");

/* `xs`: where the middle of each step is, in pixels. `side`: over the steps or under them. */
export function Arcs({
  arcs,
  xs,
  width,
  side,
  labels = true,
  on = "bg-card",
}: {
  arcs: Arc[];
  xs: number[];
  width: number;
  side: "top" | "bottom";
  labels?: boolean;
  on?: string; // what is behind, for a label to cover its line
}) {
  if (!arcs.length || !width) return null;
  const top = side === "top";
  const own = labels && arcs.some((a) => a.from === a.to) ? 8 : 0;
  const height = FIRST + STEP * Math.max(...arcs.map((a) => a.level ?? 0)) + 10 + own;
  const at = (y: number) => (top ? height - y : y);
  const shapes = arcs.map((a) => {
    const self = a.from === a.to;
    const back = a.to <= a.from;
    /* what leaves and what arrives at the same step stay apart */
    const x1 = xs[a.from]! + (self ? 9 : back ? -5 : 5);
    const x2 = xs[a.to]! + (self ? -9 : (back ? 5 : -5) + (a.level ?? 0) * -8);
    const y = FIRST + STEP * (a.level ?? 0);
    const s = x2 < x1 ? -1 : 1;
    const d = `M${x1},${at(0)} V${at(y - R)} Q${x1},${at(y)} ${x1 + s * R},${at(y)} H${x2 - s * R} Q${x2},${at(y)} ${x2},${at(y - R)} V${at(5)}`;
    const head = `M${x2 - 4},${at(6)} L${x2},${at(0)} L${x2 + 4},${at(6)} z`;
    return { a, self, d, head, x: (x1 + x2) / 2, y: at(y), room: Math.abs(x2 - x1) - 2 * R };
  });
  return (
    <div className="relative" style={{ height }}>
      <svg aria-hidden width={width} height={height} className="absolute inset-0 overflow-visible">
        {/* those taken are drawn over the others */}
        {shapes
          .toSorted((p, q) => (p.a.times ?? 0) - (q.a.times ?? 0))
          .map(({ a, d, head }) => (
            <g key={a.id} className={cn("transition-colors duration-500", tone(a))}>
              <path
                d={d}
                fill="none"
                stroke="currentColor"
                strokeWidth={a.times ? 2 : 1.25}
                strokeDasharray={a.times ? undefined : "4 4"}
              />
              <path d={head} fill="currentColor" />
            </g>
          ))}
      </svg>
      {labels &&
        shapes.map(({ a, self, x, y, room }) => (
          <span
            key={a.id}
            style={{ left: x, top: self ? y + (top ? -9 : 10) : y, maxWidth: self ? 110 : Math.max(room, 40) }}
            className={cn(
              on,
              "absolute -translate-x-1/2 -translate-y-1/2 truncate px-1.5 text-[11px] leading-4 whitespace-nowrap",
              a.times ? cn("font-medium", tone(a)) : "text-muted-foreground",
            )}
            title={said(a)}
          >
            {said(a)}
          </span>
        ))}
    </div>
  );
}
