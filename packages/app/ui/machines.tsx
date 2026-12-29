"use client";
import { Check, ChevronsUpDown, Loader2, Monitor, Pencil, Plus, Settings2, Terminal, Trash2 } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { call, type EngineError } from "@/lib/engine";
import { forgetMachine, goTo, HERE, isAway, machine, machineName, renamed } from "@/lib/machine";
import { cn } from "@/lib/utils";
import type { Machines, RemoteMachine } from "@/model/answers";
import { t } from "@/model/i18n";
import { Why } from "./machine-gate";
import { Modal } from "./modal";
import { inputCls, Section } from "./profile";

/* The user's computers: this one, where Forge may work in Windows or in WSL, and the others reached over ssh. The list is
   of the computer the window is on, so it is the same whichever one the page shows. */

const CHANGED = "forge:machines";
export function useMachines() {
  const [all, setAll] = useState<Machines | null>(null);
  const load = useCallback(() => void call("machines.list").then(setAll, () => {}), []);
  useEffect(() => {
    load();
    window.addEventListener(CHANGED, load);
    return () => window.removeEventListener(CHANGED, load);
  }, [load]);
  return all;
}
const changed = () => window.dispatchEvent(new Event(CHANGED));

export function Glyph({ system }: { system: string }) {
  const Icon = system === "linux" ? Terminal : Monitor;
  return (
    <span className="bg-muted text-muted-foreground inline-flex size-8 shrink-0 items-center justify-center rounded-lg">
      <Icon className="size-4" />
    </span>
  );
}

const SYSTEMS: Record<string, string> = { windows: "Windows", macos: "macOS", linux: "Linux" };
/* Windows, and each distro of WSL: nothing to choose on a computer with only one */
export const systemsOf = (here: Machines["here"]) =>
  here.system === "windows" && !here.fixed && (here.distros.length > 0 || here.wsl)
    ? ["", ...new Set([...here.distros, ...(here.wsl ? [here.wsl] : [])])]
    : [];
const WINDOWS = "windows"; // a Select shows an empty value as nothing chosen
export const systemName = (wsl: string) => (wsl ? `${wsl} (WSL)` : "Windows");
export const workIn = (wsl: string) => call("machines.here", wsl ? { wsl } : {});
const systemOf = (here: Machines["here"]) => (here.wsl ? `WSL (${here.wsl})` : (SYSTEMS[here.system] ?? here.system));

/* ---------- the switcher, at the bottom of the sidebar ---------- */

/* On another computer it does not look like the rest: what is done there is done there. */
export function MachineSwitcher({
  collapsed,
  live,
  onManage,
}: {
  collapsed: boolean;
  live: boolean;
  onManage: () => void;
}) {
  const all = useMachines();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [going, setGoing] = useState(false);
  const [why, setWhy] = useState<Trouble | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const name = isAway
    ? (all?.machines.find((m) => m.id === machine)?.name ?? machineName)
    : all && systemsOf(all.here).length
      ? systemName(all.here.wsl ?? "")
      : t("mc.here");
  const label = `${t("mc.title")}: ${name}`;
  /* Windows and WSL are one computer, but each has its own Forge */
  const system = async (wsl: string) => {
    if (going) return;
    setOpen(false);
    if (wsl === (all?.here.wsl ?? "")) {
      if (isAway) goTo(HERE);
      return;
    }
    setGoing(true);
    try {
      await workIn(wsl);
      goTo(HERE); // other data: nothing on the screen is of it
    } catch (e) {
      setWhy({ ...(e as Trouble), wsl });
      setGoing(false);
    }
  };
  const systems = all ? systemsOf(all.here) : [];
  const row = (id: string, title: string, hint: string, on = id === machine, go = () => goTo(id, title)) => (
    <button
      key={`${id}/${title}`}
      type="button"
      role="menuitemradio"
      aria-checked={on}
      onClick={() => {
        setOpen(false);
        if (!on) go();
      }}
      className="hover:bg-muted flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm"
    >
      <Monitor className="text-muted-foreground size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        <span className="text-muted-foreground block truncate text-xs">{hint}</span>
      </span>
      <Check className={cn("text-primary size-4 shrink-0", !on && "invisible")} />
    </button>
  );
  const act =
    "hover:bg-muted text-muted-foreground hover:text-foreground flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm";
  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={collapsed ? label : undefined}
        className={cn(
          "mb-1 flex h-9 w-full cursor-pointer items-center gap-3 overflow-hidden rounded-lg pl-4 text-left text-sm transition-colors",
          isAway
            ? "bg-primary/15 text-primary hover:bg-primary/20"
            : "text-muted-foreground hover:bg-sidebar-active/60",
        )}
      >
        <span className="relative shrink-0">
          {going ? <Loader2 className="size-4 animate-spin" /> : <Monitor className="size-4" />}
          {isAway && !live && <span className="bg-warning absolute -top-0.5 -right-0.5 size-1.5 rounded-full" />}
        </span>
        <span className={cn("min-w-0 flex-1 truncate font-medium transition-opacity", collapsed && "opacity-0")}>
          {name}
        </span>
        <ChevronsUpDown
          className={cn("mr-2 size-3.5 shrink-0 opacity-70 transition-opacity", collapsed && "opacity-0")}
        />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} width={260}>
        <div role="menu" className="p-1">
          <p className="text-muted-foreground px-2 pt-1 pb-1.5 text-[0.7rem] font-semibold tracking-wide uppercase">
            {t("mc.title")}
          </p>
          {systems.length
            ? systems.map((s) =>
                row(HERE, systemName(s), t("mc.here"), !isAway && s === (all?.here.wsl ?? ""), () => void system(s)),
              )
            : row(HERE, t("mc.here"), all ? systemOf(all.here) : "")}
          {all?.machines.map((m) => row(m.id, m.name, m.target))}
          <div className="bg-border my-1 h-px" />
          <button
            type="button"
            className={act}
            onClick={() => {
              setOpen(false);
              setAdding(true);
            }}
          >
            <Plus className="size-4" />
            {t("mc.add")}
          </button>
          <button
            type="button"
            className={act}
            onClick={() => {
              setOpen(false);
              onManage();
            }}
          >
            <Settings2 className="size-4" />
            {t("mc.manage")}
          </button>
        </div>
      </Popover>
      <AnimatePresence>
        {adding && <AddDialog onClose={() => setAdding(false)} />}
        {why && (
          <Modal
            title={t("mc.out", { name: systemName(why.wsl) })}
            onClose={() => setWhy(null)}
            footer={<Button onClick={() => setWhy(null)}>{t("mc.close")}</Button>}
          >
            <Why why={why} />
          </Modal>
        )}
      </AnimatePresence>
    </>
  );
}
type Trouble = { code: string; message: string; wsl: string };

/* ---------- Settings → Machines ---------- */

export function MachinesSettings({ live }: { live: boolean }) {
  const all = useMachines();
  const [adding, setAdding] = useState(false);
  if (!all) return null;
  return (
    <>
      <Here all={all} live={live} />
      <Section title={t("mc.others")} description={t("mc.othersHint")}>
        {all.machines.length ? (
          <ul className="divide-y rounded-lg border">
            {all.machines.map((m) => (
              <Row key={m.id} m={m} live={live} />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">{t("mc.none")}</p>
        )}
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
          <Plus />
          {t("mc.add")}
        </Button>
        <p className="text-muted-foreground text-xs">{t("mc.goesOn")}</p>
      </Section>
      <AnimatePresence>{adding && <AddDialog onClose={() => setAdding(false)} />}</AnimatePresence>
    </>
  );
}

function Dot({ on, live }: { on: boolean; live: boolean }) {
  if (!on) return null;
  const text = t(live ? "mc.connected" : "mc.lost");
  return (
    <span className="text-muted-foreground flex shrink-0 items-center gap-1.5 text-xs">
      <span className={cn("size-2 rounded-full", live ? "bg-success" : "bg-warning")} />
      {text}
    </span>
  );
}

/* Windows or WSL: the choice exists only where there is one */
function Here({ all, live }: { all: Machines; live: boolean }) {
  const { here } = all;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [why, setWhy] = useState<{ code: string; message: string } | null>(null);
  const change = async (wsl: string) => {
    setAsking(null);
    setBusy(true);
    setWhy(null);
    try {
      await workIn(wsl);
      if (isAway) changed();
      else goTo(HERE); // other data: nothing on the screen is of it
    } catch (e) {
      setWhy(e as EngineError);
    }
    setBusy(false);
  };
  const options = systemsOf(here).map((s) => ({ value: s || WINDOWS, label: systemName(s) }));
  const choice = options.length > 0;
  return (
    <Section title={t("mc.here")} description={t(choice ? "mc.hereHint" : "mc.hereOnly")}>
      <div className="flex flex-wrap items-center gap-3">
        <Glyph system={here.wsl ? "linux" : here.system} />
        <div className="min-w-40 flex-1">
          <p className="text-sm font-medium">{systemOf(here)}</p>
          {here.fixed && <p className="text-muted-foreground text-xs">{t("mc.fixed")}</p>}
        </div>
        {busy && <Loader2 className="text-muted-foreground size-4 animate-spin" />}
        <Dot on={!isAway && !busy} live={live} />
        {choice && (
          <Select
            value={here.wsl ?? WINDOWS}
            onChange={(v) => !busy && v !== (here.wsl ?? WINDOWS) && setAsking(v === WINDOWS ? "" : v)}
            options={options}
            ariaLabel={t("mc.where")}
            className="w-52"
          />
        )}
      </div>
      {why && <Why why={why} />}
      <AnimatePresence>
        {asking !== null && (
          <Modal
            title={t("mc.changeTitle", { name: systemName(asking) })}
            onClose={() => setAsking(null)}
            footer={
              <>
                {" "}
                <Button variant="ghost" onClick={() => setAsking(null)}>
                  {t("setup.cancel")}
                </Button>
                <Button onClick={() => change(asking)}>{t("mc.change")}</Button>
              </>
            }
          >
            <p className="text-sm">{t("mc.changeText")}</p>
          </Modal>
        )}
      </AnimatePresence>
    </Section>
  );
}

function Row({ m, live }: { m: RemoteMachine; live: boolean }) {
  const on = m.id === machine;
  const [name, setName] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [state, setState] = useState<"checking" | { version: string } | { code: string; message: string } | null>(null);
  const check = async () => {
    setState("checking");
    try {
      setState(await call("machines.check", { machine: m.id }));
    } catch (e) {
      setState(e as EngineError);
    }
  };
  const rename = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await call("machines.rename", { machine: m.id, name: name ?? "" });
      if (on) renamed((name ?? "").trim());
      setName(null);
      changed();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const remove = async () => {
    try {
      await call("machines.remove", { machine: m.id });
      if (on) goTo(HERE);
      forgetMachine(m.id);
      changed();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <li className="space-y-3 px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <Glyph system={m.system === "windows" ? "windows" : "linux"} />
        {name === null ? (
          <div className="min-w-40 flex-1">
            <p className="truncate text-sm font-medium">{m.name}</p>
            <p className="text-muted-foreground truncate text-xs select-text">{m.target}</p>
          </div>
        ) : (
          <form onSubmit={rename} className="flex min-w-40 flex-1 gap-2">
            <input
              autoFocus
              value={name}
              maxLength={40}
              aria-label={t("mc.name")}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setName(null)}
              className={cn(inputCls, "h-10")}
            />
            <Button type="submit" size="sm" disabled={!name.trim()}>
              {t("setup.save")}
            </Button>
          </form>
        )}
        <Dot on={on} live={live} />
        <div className="flex gap-1">
          {!on && (
            <Button size="sm" variant="outline" onClick={() => goTo(m.id, m.name)}>
              {t("mc.use")}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={state === "checking"} onClick={check}>
            {state === "checking" && <Loader2 className="animate-spin" />}
            {t("mc.check")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("mc.rename")}
            title={t("mc.rename")}
            onClick={() => setName(m.name)}
          >
            <Pencil />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("mc.remove")}
            title={t("mc.remove")}
            onClick={() => setRemoving(true)}
          >
            <Trash2 />
          </Button>
        </div>
      </div>
      {state &&
        state !== "checking" &&
        ("version" in state ? (
          <p className="text-success text-xs">{t("mc.answers", { version: state.version })}</p>
        ) : (
          <Why why={state} login={m.login} />
        ))}
      <AnimatePresence>
        {removing && (
          <Modal
            title={t("mc.removeTitle", { name: m.name })}
            onClose={() => setRemoving(false)}
            footer={
              <>
                {" "}
                <Button variant="ghost" onClick={() => setRemoving(false)}>
                  {t("setup.cancel")}
                </Button>
                <Button variant="destructive" onClick={remove}>
                  {t("mc.remove")}
                </Button>
              </>
            }
          >
            <p className="text-sm">{t("mc.removeText")}</p>
          </Modal>
        )}
      </AnimatePresence>
    </li>
  );
}

function AddDialog({ onClose }: { onClose: () => void }) {
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<EngineError | null>(null);
  const form = useId();
  const add = async (unchecked: boolean) => {
    if (!target.trim() || busy) return;
    setBusy(true);
    setWhy(null);
    try {
      const m = await call("machines.add", { target, ...(name.trim() && { name }), ...(unchecked && { unchecked }) });
      changed();
      toast.success(t("mc.added", { name: m.name }), {
        action: { label: t("mc.use"), onClick: () => goTo(m.id, m.name) },
      });
      onClose();
    } catch (e) {
      setWhy(e as EngineError);
      setBusy(false);
    }
  };
  const at = target.trim().replace(/^ssh:\/\//, "");
  const [host, port] = /^[^:]+:\d+$/.test(at) ? at.split(":") : [at, ""];
  return (
    <Modal
      title={t("mc.add")}
      wide
      onClose={onClose}
      footer={
        <>
          {why && why.code !== "invalid" && (
            <Button type="button" variant="ghost" className="mr-auto" onClick={() => add(true)}>
              {t("mc.addAnyway")}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("setup.cancel")}
          </Button>
          <Button type="submit" form={form} disabled={busy || !target.trim()}>
            {busy && <Loader2 className="animate-spin" />}
            {t(busy ? "mc.adding" : why ? "mc.again" : "mc.addDo")}
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void add(false);
        }}
      >
        <p className="text-muted-foreground text-sm">{t("mc.addHint")}</p>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{t("mc.target")}</span>
          <input
            autoFocus
            value={target}
            spellCheck={false}
            autoCapitalize="off"
            placeholder={t("mc.targetPh")}
            onChange={(e) => {
              setTarget(e.target.value);
              setWhy(null);
            }}
            className={cn(inputCls, "h-10 font-mono")}
          />
          <span className="text-muted-foreground block text-xs">{t("mc.targetHint")}</span>
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{t("mc.name")}</span>
          <input
            value={name}
            maxLength={40}
            placeholder={t("mc.namePh")}
            onChange={(e) => setName(e.target.value)}
            className={cn(inputCls, "h-10")}
          />
        </label>
        {why && <Why why={why} login={port ? `ssh -p ${port} ${host}` : `ssh ${host}`} />}
      </form>
    </Modal>
  );
}
