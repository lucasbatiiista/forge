"use client";
/* What the construction and the closing of an intent have in common on the page. */
import { t } from "@forge/shared";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { IntentView } from "../src/flow/types.ts";
import { base, field } from "./intent-split";
import { api } from "./tasks";

export const post = (intent: IntentView, body: object) => api(`${base(intent)}/construction`, "POST", body);

export function Ask({
  label,
  placeholder,
  busy,
  onSend,
  onClose,
}: {
  label: string;
  placeholder: string;
  busy: boolean;
  onSend: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  return (
    <div className="space-y-3">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: the user has just asked to write
        autoFocus
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className={cn(field, "py-2.5")}
      />
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !text.trim()} onClick={() => onSend(text.trim())}>
          {label}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t("bd.cancel")}
        </Button>
      </div>
    </div>
  );
}

export const Output = ({ text }: { text: string }) => (
  <pre className="bg-muted/60 max-h-64 overflow-auto rounded-lg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
    {text}
  </pre>
);
