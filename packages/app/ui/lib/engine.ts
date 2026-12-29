/* The only way from the interface to the engine: the app's window passes calls on (src-tauri). */
import { Channel, convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import type { Actions } from "@/model/actions";
import { machine } from "./machine";
import { said } from "./said";

type Input<K extends keyof Actions> = Actions[K]["input"];
type Gives<K extends keyof Actions> = Actions[K]["gives"];

export class EngineError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = "EngineError";
  }
}
const failed = (action: string, e: unknown) => {
  const f = e as { code?: string; message?: string; hint?: string } | string | null;
  return typeof f === "object" && f?.code
    ? new EngineError(f.code, said(action, f.code, f.message ?? f.code), f.hint)
    : new EngineError("internal", String(typeof f === "object" ? (f?.message ?? "") : f));
};

/* an action that needs nothing may be called without an input */
type Given<K extends keyof Actions> =
  Input<K> extends Record<string, never>
    ? [input?: Input<K>]
    : object extends Input<K>
      ? [input?: Input<K>]
      : [input: Input<K>];

export const call = <K extends keyof Actions>(action: K, ...[input]: Given<K>): Promise<Gives<K>> =>
  invoke<Gives<K>>("call", { machine, action, input: input ?? {} }).catch((e) => {
    throw failed(action, e);
  });

type Said<E> = { event: E } | { done: unknown } | { failed: { code: string; message: string; hint?: string } };
export type Going<T> = {
  /** the end; it never comes for one that was closed */
  done: Promise<T>;
  /** resolves when the engine can take another piece; an empty one is the last */
  send: (piece: Uint8Array) => Promise<void>;
  close: () => void;
};
let last = 0;

/** A call that goes on for a while: live data, the terminal, a file being sent. */
export function open<K extends keyof Actions, E = unknown>(
  action: K,
  input: Input<K>,
  on: { event?: (e: E) => void; bytes?: (b: Uint8Array) => void } = {},
): Going<Gives<K>> {
  const id = ++last;
  let over = false;
  const channel = new Channel<Said<E> | ArrayBuffer>();
  const done = new Promise<Gives<K>>((resolve, reject) => {
    channel.onmessage = (m) => {
      if (over) return;
      if (m instanceof ArrayBuffer) on.bytes?.(new Uint8Array(m));
      else if ("event" in m) on.event?.(m.event);
      else {
        over = true;
        if ("failed" in m) reject(failed(action, m.failed));
        else resolve(m.done as Gives<K>);
      }
    };
    invoke("open", { machine, id, action, input, on: channel }).catch((e) => {
      over = true;
      reject(failed(action, e));
    });
  });
  return {
    done,
    send: (piece) =>
      invoke<void>("send", piece, { headers: { call: String(id) } }).catch((e) => {
        throw failed(action, e);
      }),
    close: () => {
      if (over) return;
      over = true;
      void invoke("close", { id });
    },
  };
}

/** A live call for as long as the page wants it: asked again when it ends, as when the engine is changed for a newer one. */
export function follow<K extends keyof Actions, E = unknown>(
  action: K,
  input: Input<K>,
  on: { event: (e: E) => void; lost?: () => void },
): () => void {
  let closed = false;
  let going: Going<unknown> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    const mine = open<K, E>(action, input, on);
    going = mine;
    const ended = () => {
      if (closed) return;
      on.lost?.();
      again = setTimeout(watch, 1000);
    };
    mine.done.then(ended, ended);
  };
  watch();
  return () => {
    closed = true;
    clearTimeout(again);
    going?.close();
  };
}

const PIECE = 1024 * 1024;
/** Sends a file's bytes with an action that takes them (`size` is told to it). */
export async function upload<K extends keyof Actions>(action: K, input: Input<K>, file: Blob): Promise<Gives<K>> {
  const going = open(action, { ...input, size: file.size });
  const sending = (async () => {
    for (let at = 0; at < file.size; at += PIECE)
      await going.send(new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer()));
    await going.send(new Uint8Array());
  })();
  /* refused half way: what the engine says is the reason, not that the call has ended */
  sending.catch(() => {});
  return going.done;
}

type FileAction = "file.read" | "note.image" | "project.image" | "profile.photo" | "construction.record";
const FILES = isTauri() ? convertFileSrc("", "forge") : "forge://localhost/";
/** The address of a file for an image, a video or a link of the page. `v`: which version it is, so that it can be kept. */
export const fileUrl = <K extends FileAction>(
  action: K,
  input: (K extends "profile.photo" ? unknown : Input<K>) & { v?: number },
) =>
  FILES +
  /* also what would end a link in markdown */
  encodeURIComponent(JSON.stringify([action, input, machine])).replace(
    /[()']/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`,
  );
/** What one of these addresses asks for. */
export function askedBy(url: string): [FileAction, Record<string, unknown>] | null {
  if (!url.startsWith(FILES)) return null;
  try {
    return JSON.parse(decodeURIComponent(url.slice(FILES.length)));
  } catch {
    return null;
  }
}

/** What the menu of the tray's icon says, in the language of the interface. */
export const trayWords = (open: string, quit: string) => {
  if (isTauri()) void invoke("tray_words", { open, quit });
};

type Shell = { name: string; dev: boolean; system: string };
/** What the window said of itself before the page ran. */
export const shell: Shell = (globalThis as { __FORGE_WINDOW__?: Shell }).__FORGE_WINDOW__ ?? {
  name: "Forge",
  dev: false,
  system: "",
};
/** What the bar asks the window; it answers how it is. */
export const windowAct = (act: "look" | "drag" | "minimize" | "maximize" | "close") =>
  isTauri()
    ? invoke<{ maximized: boolean; fullscreen: boolean }>("window", { act }).catch(() => null)
    : Promise.resolve(null);
/** Where the maximize button is, for the system's menu of layouts. */
export const maximizeAt = (x: number, y: number, width: number, height: number) => {
  if (isTauri()) void invoke("maximize_at", { x, y, width, height });
};

/** Asks where to keep a file and writes it there. False: the user gave up. */
export const save = <K extends FileAction>(name: string, action: K, input: Input<K>) =>
  invoke<boolean>("save", { machine, action, input, name }).catch((e) => {
    throw failed(action, e);
  });
