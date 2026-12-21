/* A small markdown subset for short texts written by the AI model: paragraphs, "-"/"*"/"1." lists, **bold**, *italic*
   and `code`. Builds React elements (never raw HTML), so a model's answer cannot inject markup. */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let last = 0,
    i = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${key}-${i++}`;
    if (tok.startsWith("**"))
      out.push(
        <strong key={k} className="text-foreground font-semibold">
          {tok.slice(2, -2)}
        </strong>,
      );
    else if (tok.startsWith("`"))
      out.push(
        <code key={k} className="bg-muted rounded px-1 py-0.5 font-mono text-[0.85em]">
          {tok.slice(1, -1)}
        </code>,
      );
    else out.push(<em key={k}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) {
      blocks.push(<p key={`p${blocks.length}`}>{inline(para.join(" "), `p${blocks.length}`)}</p>);
      para = [];
    }
  };
  const flushList = () => {
    if (!list) return;
    const k = `l${blocks.length}`;
    const items = list.items.map((it, i) => {
      const box = /^\[( |x|X)\]\s+(.*)$/.exec(it); // "- [ ] a" / "- [x] b": a checklist item
      // biome-ignore lint/suspicious/noArrayIndexKey: items of a parsed text, identified by their place
      if (!box) return <li key={i}>{inline(it, `${k}-${i}`)}</li>;
      const done = box[1] !== " ";
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: items of a parsed text, identified by their place
        <li key={i} className="-ml-5 flex list-none items-start gap-2">
          <span
            className={cn(
              "mt-[0.2em] grid size-3.5 shrink-0 place-items-center rounded border text-[0.6rem] leading-none",
              done ? "border-success bg-success text-background" : "border-muted-foreground/50",
            )}
          >
            {done ? "✓" : ""}
          </span>
          <span className={cn(done && "text-muted-foreground line-through")}>{inline(box[2] ?? "", `${k}-${i}`)}</span>
        </li>
      );
    });
    blocks.push(
      list.ordered ? (
        <ol key={k} className="list-decimal space-y-1 pl-5">
          {items}
        </ol>
      ) : (
        <ul key={k} className="marker:text-primary/60 list-disc space-y-1 pl-5">
          {items}
        </ul>
      ),
    );
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^#{1,6}\s+/, ""); // headings read as plain lines
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const num = line.match(/^\d+[.)]\s+(.*)$/);
    if (bullet || num) {
      flushPara();
      const ordered = !!num;
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet ?? num)![1] ?? "");
    } else if (!line) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return <div className={cn("space-y-2.5", className)}>{blocks}</div>;
}

/* the same text without its markdown, for one- or two-line previews */
export function plain(text: string): string {
  return text
    .split("\n")
    .map((l) => l.trim().replace(/^#{1,6}\s+|^[-*•]\s+|^\d+[.)]\s+/, ""))
    .filter(Boolean)
    .join(" · ")
    .replace(/\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g, "$1$2$3");
}
