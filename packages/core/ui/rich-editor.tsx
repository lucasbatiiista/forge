"use client";
/* The text editor for task descriptions (and, next, notes): formatted as you type, so nobody needs to know markdown,
   but it reads and writes plain markdown (the file stays the source of truth). Tiptap + its markdown extension.
   onChange fires only on the user's own edits: opening a text never rewrites it. */
import { t } from "@forge/shared";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { type Editor, EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Code,
  CodeSquare,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Strikethrough,
  Table,
  Unlink,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const LinkedImage = Image.extend({
  renderHTML({ node }) {
    const { src, alt } = node.attrs as { src?: string; alt?: string };
    const text = alt || t("in.image");
    return /^https?:\/\//.test(src ?? "")
      ? ["a", { href: src, target: "_blank", rel: "noreferrer noopener", class: "mr-2" }, text]
      : ["span", {}, text];
  },
});

/* onImage: where pasted and dropped images go (notes); it returns the address the editor shows. onPick: the images the
   user chooses with the button of the bar */
export type ImageUpload = (file: File) => Promise<string>;
export type ImagePick = () => Promise<{ src: string; alt: string }[]>;

/* readOnly: shows the text formatted, without the toolbar; ticking a checklist item still works and calls onChange
   (the task page saves it at once). onSubmit: Ctrl/Cmd+Enter (comments). */
/* page: a full pane of writing (notes): the toolbar across the top, a centered sheet that scrolls under it with `header`
   (the title) above the text; a click anywhere on the sheet puts the cursor in the text */
export function RichEditor({
  value,
  onChange,
  placeholder,
  className,
  autoFocus,
  readOnly,
  compact,
  plain,
  page,
  header,
  onSubmit,
  onImage,
  onPick,
  imagesAsLinks,
  onEdit,
}: {
  value: string;
  onChange?: (md: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean | number; // a number: the place in the text
  readOnly?: boolean;
  compact?: boolean;
  plain?: boolean; // no toolbar: a field to write in as in a chat, with the tools over what is selected
  page?: boolean;
  header?: ReactNode;
  onSubmit?: () => void;
  onImage?: ImageUpload;
  onPick?: ImagePick;
  onEdit?: (at: number | true) => void; // readOnly: a click on the text, and where in it
  imagesAsLinks?: boolean; // text from other people: nothing it names is loaded
}) {
  const upload = useRef(onImage);
  upload.current = onImage;
  const submit = useRef(onSubmit);
  submit.current = onSubmit;
  const change = useRef(onChange);
  change.current = onChange;
  const self = useRef<Editor | null>(null);
  const editor = useEditor({
    immediatelyRender: false,
    autofocus: typeof autoFocus === "number" ? autoFocus : autoFocus ? "end" : false,
    editable: !readOnly,
    extensions: [
      StarterKit.configure({
        underline: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
        heading: { levels: [1, 2, 3] },
      }),
      TaskList,
      /* read-only: Tiptap leaves the document alone when a box is ticked, so apply it here (and onUpdate saves it) */
      TaskItem.configure({
        nested: true,
        onReadOnlyChecked: (node, checked) => {
          const ed = self.current;
          if (!ed) return false;
          let pos = -1;
          ed.state.doc.descendants((n, p) => {
            if (n === node) {
              pos = p;
              return false;
            }
            return pos < 0;
          });
          if (pos < 0) return false;
          ed.view.dispatch(ed.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked }));
          return true;
        },
      }),
      TableKit,
      (imagesAsLinks ? LinkedImage : Image).configure({ inline: false, allowBase64: false }),
      Placeholder.configure({ placeholder: placeholder ?? "" }),
      Markdown,
    ],
    content: value,
    contentType: "markdown",
    onUpdate: ({ editor: e }) => change.current?.(e.getMarkdown()),
    editorProps: {
      attributes: {
        class: cn(
          "forge-prose outline-none",
          readOnly ? "" : page ? "min-h-40 pb-24" : compact ? "min-h-16 px-3.5 py-2.5" : "min-h-32 px-3.5 py-3",
        ),
      },
      handleKeyDown: (_v, ev) => {
        if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey) && submit.current) {
          submit.current();
          return true;
        }
        return false;
      },
      /* images pasted or dropped go up first, then into the text where they landed */
      handlePaste: (view, ev) => {
        const files = imageFiles(ev.clipboardData?.files);
        if (!files.length || !upload.current || !self.current) return false;
        ev.preventDefault();
        insertImages(self.current, files, view.state.selection.from, upload.current);
        return true;
      },
      handleDrop: (view, ev, _slice, moved) => {
        const files = imageFiles((ev as DragEvent).dataTransfer?.files);
        if (moved || !files.length || !upload.current || !self.current) return false;
        ev.preventDefault();
        const at =
          view.posAtCoords({ left: (ev as DragEvent).clientX, top: (ev as DragEvent).clientY })?.pos ??
          view.state.selection.from;
        insertImages(self.current, files, at, upload.current);
        return true;
      },
    },
  });
  self.current = editor;
  /* a read-only text follows its value (saved elsewhere, or changed by the other machine) */
  useEffect(() => {
    if (editor && readOnly && editor.getMarkdown() !== value)
      editor.commands.setContent(value, { contentType: "markdown", emitUpdate: false });
  }, [editor, readOnly, value]);
  /* the same instance can switch modes (React reuses it in place): editable follows readOnly */
  useEffect(() => {
    if (editor && editor.isEditable === !!readOnly) editor.setEditable(!readOnly, false);
  }, [editor, readOnly]);
  if (readOnly)
    return (
      <EditorContent
        editor={editor}
        className={className}
        onClick={
          onEdit &&
          ((e) => {
            /* a link opens, a checkbox ticks, and a selection made to copy stays */
            if ((e.target as Element).closest("a, input, label") || !document.getSelection()?.isCollapsed) return;
            onEdit(editor?.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? true);
          })
        }
      />
    );
  if (page)
    return (
      <div className={cn("flex min-h-0 flex-col", className)}>
        {editor && (
          <div className="[&>div]:bg-muted/20 shrink-0 [&>div]:px-3 [&>div]:py-1.5">
            <Toolbar editor={editor} onPick={onPick} />
          </div>
        )}
        {editor && <SelectionMenu editor={editor} />}
        <div
          className="min-h-0 flex-1 cursor-text overflow-y-auto"
          onMouseDown={(e) => {
            /* the empty part of the sheet: the cursor goes to the end of the text */
            if (!editor || (e.target as HTMLElement).closest(".ProseMirror, input, button, textarea")) return;
            e.preventDefault();
            editor.chain().focus("end").run();
          }}
        >
          <div className="w-full px-8 pt-8 pb-12">
            {header}
            <EditorContent editor={editor} />
          </div>
        </div>
      </div>
    );
  return (
    <div
      className={cn(
        "bg-background focus-within:ring-ring/40 focus-within:border-ring overflow-hidden rounded-lg border focus-within:ring-3",
        className,
      )}
    >
      {editor &&
        !plain &&
        (compact ? <CompactToolbar editor={editor} onPick={onPick} /> : <Toolbar editor={editor} onPick={onPick} />)}
      {editor && <SelectionMenu editor={editor} />}
      <EditorContent editor={editor} />
    </div>
  );
}

function Btn({
  on,
  active,
  label,
  children,
  disabled,
  tab,
}: {
  on: () => void;
  active?: boolean;
  label: string;
  children: ReactNode;
  disabled?: boolean;
  tab?: boolean; // reached with Tab; a tool of the bar is not, so that Tab goes from the field before to the text
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      tabIndex={tab ? undefined : -1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={on}
      className={cn(
        "grid size-7 place-items-center rounded-md transition-colors disabled:opacity-40 [&>svg]:size-4",
        active ? "bg-primary/12 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

const Sep = () => <span className="bg-border mx-1 h-4 w-px" />;

/* comments: the toolbar shows only while you write */
function CompactToolbar({ editor, onPick }: { editor: Editor; onPick?: ImagePick }) {
  const show = useEditorState({ editor, selector: ({ editor: e }) => e.isFocused || !e.isEmpty });
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="overflow-hidden"
        >
          <Toolbar editor={editor} onPick={onPick} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Toolbar({ editor, onPick }: { editor: Editor; onPick?: ImagePick }) {
  const bar = useRef<HTMLDivElement>(null);
  /* out of the Tab order, the tools are one shortcut away from the text: Alt+F10, then the arrows */
  useEffect(() => {
    const el = editor.view.dom;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "F10" || !e.altKey) return;
      e.preventDefault();
      bar.current?.querySelector("button")?.focus();
    };
    el.addEventListener("keydown", key);
    return () => el.removeEventListener("keydown", key);
  }, [editor]);
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      task: e.isActive("taskList"),
      quote: e.isActive("blockquote"),
      block: e.isActive("codeBlock"),
      link: e.isActive("link"),
      table: e.isActive("table"),
    }),
  });
  const c = () => editor.chain().focus();
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={t("ed.toolbar")}
      onKeyDown={(e) => {
        if ((e.target as Element).tagName !== "BUTTON") return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          editor.commands.focus();
        }
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        e.preventDefault();
        const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button:enabled")];
        const to = all.indexOf(e.target as HTMLElement) + (e.key === "ArrowRight" ? 1 : -1);
        all.at(to % all.length)?.focus();
      }}
      className="bg-muted/30 flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1"
    >
      <Btn label={t("ed.h2")} active={s.h2} on={() => c().toggleHeading({ level: 2 }).run()}>
        <Heading2 />
      </Btn>
      <Btn label={t("ed.h3")} active={s.h3} on={() => c().toggleHeading({ level: 3 }).run()}>
        <Heading3 />
      </Btn>
      <Sep />
      <Btn label={t("ed.bold")} active={s.bold} on={() => c().toggleBold().run()}>
        <Bold />
      </Btn>
      <Btn label={t("ed.italic")} active={s.italic} on={() => c().toggleItalic().run()}>
        <Italic />
      </Btn>
      <Btn label={t("ed.strike")} active={s.strike} on={() => c().toggleStrike().run()}>
        <Strikethrough />
      </Btn>
      <Btn label={t("ed.code")} active={s.code} on={() => c().toggleCode().run()}>
        <Code />
      </Btn>
      <LinkButton editor={editor} active={s.link} />
      <Sep />
      <Btn label={t("ed.bullet")} active={s.bullet} on={() => c().toggleBulletList().run()}>
        <List />
      </Btn>
      <Btn label={t("ed.ordered")} active={s.ordered} on={() => c().toggleOrderedList().run()}>
        <ListOrdered />
      </Btn>
      <Btn label={t("ed.task")} active={s.task} on={() => c().toggleTaskList().run()}>
        <ListChecks />
      </Btn>
      <Sep />
      <Btn label={t("ed.quote")} active={s.quote} on={() => c().toggleBlockquote().run()}>
        <Quote />
      </Btn>
      <Btn label={t("ed.codeBlock")} active={s.block} on={() => c().toggleCodeBlock().run()}>
        <CodeSquare />
      </Btn>
      <Btn
        label={t("ed.table")}
        active={s.table}
        on={() =>
          s.table ? c().deleteTable().run() : c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
        }
      >
        <Table />
      </Btn>
      <Btn label={t("ed.rule")} on={() => c().setHorizontalRule().run()}>
        <Minus />
      </Btn>
      {onPick && (
        <Btn
          label={t("ed.image")}
          on={() => {
            const at = editor.state.selection.from;
            void onPick().then((images) => images.reduce((pos, i) => placeImage(editor, pos, i), at));
          }}
        >
          <ImagePlus />
        </Btn>
      )}
    </div>
  );
}

/* the link: a small field instead of the browser's prompt */
function LinkButton({ editor, active }: { editor: Editor; active: boolean }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (open) setUrl((editor.getAttributes("link").href as string | undefined) ?? "");
  }, [open, editor]);
  const apply = () => {
    const c = editor.chain().focus().extendMarkRange("link");
    if (url.trim()) c.setLink({ href: url.trim() }).run();
    else c.unsetLink().run();
    setOpen(false);
  };
  return (
    <span className="relative">
      <Btn label={t("ed.link")} active={active} on={() => setOpen((o) => !o)}>
        <Link2 />
      </Btn>
      {open && (
        <span className="bg-popover absolute top-8 left-0 z-20 flex w-72 items-center gap-1 rounded-lg border p-1.5 shadow-md">
          <input
            autoFocus
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                apply();
              }
              if (e.key === "Escape") setOpen(false);
            }}
            className="min-w-0 flex-1 bg-transparent px-1.5 text-sm outline-none"
          />
          {active && (
            <Btn
              tab
              label={t("ed.unlink")}
              on={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                setOpen(false);
              }}
            >
              <Unlink />
            </Btn>
          )}
          <button
            type="button"
            onClick={apply}
            className="bg-primary text-primary-foreground rounded-md px-2 py-1 text-xs"
          >
            OK
          </button>
        </span>
      )}
    </span>
  );
}

/* select text: bold, italic, strike, code, link, right where you are */
function SelectionMenu({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      link: e.isActive("link"),
    }),
  });
  const c = () => editor.chain().focus();
  return (
    <BubbleMenu
      editor={editor}
      shouldShow={({ editor: e, state }) => !state.selection.empty && !e.isActive("codeBlock")}
      className="bg-popover z-30 flex items-center gap-0.5 rounded-lg border p-1 shadow-md"
    >
      <Btn label={t("ed.bold")} active={s.bold} on={() => c().toggleBold().run()}>
        <Bold />
      </Btn>
      <Btn label={t("ed.italic")} active={s.italic} on={() => c().toggleItalic().run()}>
        <Italic />
      </Btn>
      <Btn label={t("ed.strike")} active={s.strike} on={() => c().toggleStrike().run()}>
        <Strikethrough />
      </Btn>
      <Btn label={t("ed.code")} active={s.code} on={() => c().toggleCode().run()}>
        <Code />
      </Btn>
      <LinkButton editor={editor} active={s.link} />
    </BubbleMenu>
  );
}

const imageFiles = (list: FileList | null | undefined): File[] =>
  [...(list ?? [])].filter((f) => /^image\/(png|jpeg|webp|gif)$/.test(f.type));

export const altOf = (name: string) =>
  name
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[-_[\]]+/g, " ")
    .trim();
/* returns where the next one goes */
function placeImage(editor: Editor, at: number, attrs: { src: string; alt: string }): number {
  editor.chain().focus().insertContentAt(Math.min(at, editor.state.doc.content.size), { type: "image", attrs }).run();
  return editor.state.selection.to;
}

async function insertImages(editor: Editor, files: File[], at: number, upload: ImageUpload) {
  let pos = at;
  for (const file of files) {
    try {
      const src = await upload(file);
      const alt = altOf(file.name);
      pos = placeImage(editor, pos, { src, alt });
    } catch (e) {
      toast.error(t("ed.imageFailed", { why: (e as Error).message }));
    }
  }
}
