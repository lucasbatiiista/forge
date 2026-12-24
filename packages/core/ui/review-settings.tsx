"use client";
/* Whether a second agent reviews the documents of the intents, and which one: for every project, in Settings, and in
   each project's own. Apart from the intents' pages, which import the settings' parts. */
import { t } from "@forge/shared";
import { useEffect, useState } from "react";
import { Select } from "@/components/ui/select";
import { type ReviewOwn, type ReviewPrefs, SAME_AGENT } from "../src/flow/types.ts";
import { Field, SaveBar, Section, Switch } from "./profile";

type Agents = { id: string; name: string; installed: boolean }[];
type General = { review: ReviewPrefs; agents: Agents };

async function api(method = "GET", body?: unknown): Promise<General> {
  const r = await fetch("/api/intents/review", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const env = await r.json();
  if (!env.ok) throw new Error(env.error?.message);
  return env.data;
}
/* the ones not installed here stay in view, in gray */
const agentOptions = (agents: Agents) =>
  agents.map((a) => ({
    value: a.id,
    label: a.name,
    disabled: !a.installed,
    hint: a.installed ? undefined : t("ag.notInstalled"),
  }));

function useGeneral() {
  const [data, setData] = useState<General | null>(null);
  useEffect(() => {
    const load = () => void api().then(setData, () => {});
    load();
    window.addEventListener("forge:config", load);
    return () => window.removeEventListener("forge:config", load);
  }, []);
  return [data, setData] as const;
}
const KINDS = ["spec", "requirements", "code"] as const;
const agentName = (id: string, agents: Agents, same: string) =>
  id === SAME_AGENT ? t(same) : (agents.find((a) => a.id === id)?.name ?? id);
const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

export function ReviewSettings() {
  const [saved, setSaved] = useGeneral();
  const [draft, setDraft] = useState<ReviewPrefs | null>(null);
  if (!saved) return null;
  const value = draft ?? saved.review;
  return (
    <Section
      title={t("rv.set")}
      description={t("rv.setHint")}
      footer={
        <SaveBar
          dirty={!same(value, saved.review)}
          onDiscard={() => setDraft(null)}
          onSave={async () => {
            setSaved(await api("PUT", value));
            setDraft(null);
          }}
        />
      }
    >
      {KINDS.map((k) => (
        <div key={k} className="flex items-center justify-between gap-6">
          <div>
            <p className="text-sm font-medium">{t(`rv.set.${k}`)}</p>
            <p className="text-muted-foreground text-xs">{t(`rv.setHint.${k}`)}</p>
          </div>
          <Switch checked={value[k]} label={t(`rv.set.${k}`)} onChange={(on) => setDraft({ ...value, [k]: on })} />
        </div>
      ))}
      <Field label={t("rv.set.agent")} hint={t("rv.setHint.agent")}>
        <Select
          className="max-w-sm"
          ariaLabel={t("rv.set.agent")}
          value={value.agent}
          options={[{ value: SAME_AGENT, label: t("rv.sameAgent") }, ...agentOptions(saved.agents)]}
          onChange={(agent) => setDraft({ ...value, agent })}
        />
      </Field>
    </Section>
  );
}

const GENERAL = "general";
export function ProjectReviewSettings({ own, onSave }: { own: ReviewOwn; onSave: (r: ReviewOwn) => Promise<void> }) {
  const [general] = useGeneral();
  const [value, setValue] = useState(own);
  if (!general) return null;
  const as = (v: string) => t("rv.asGeneral", { value: v });
  return (
    <Section
      title={t("rv.set")}
      description={t("rv.setOne")}
      footer={<SaveBar dirty={!same(value, own)} onSave={() => onSave(value)} onDiscard={() => setValue(own)} />}
    >
      {KINDS.map((k) => (
        <Field key={k} label={t(`rv.set.${k}`)}>
          <Select
            className="max-w-sm"
            ariaLabel={t(`rv.set.${k}`)}
            value={value[k] === null ? GENERAL : value[k] ? "on" : "off"}
            options={[
              { value: GENERAL, label: as(t(general.review[k] ? "rv.on" : "rv.off").toLowerCase()) },
              { value: "on", label: t("rv.on") },
              { value: "off", label: t("rv.off") },
            ]}
            onChange={(v) => setValue({ ...value, [k]: v === GENERAL ? null : v === "on" })}
          />
        </Field>
      ))}
      <Field label={t("rv.set.agent")}>
        <Select
          className="max-w-sm"
          ariaLabel={t("rv.set.agent")}
          value={value.agent ?? GENERAL}
          options={[
            { value: GENERAL, label: as(agentName(general.review.agent, general.agents, "rv.sameShort")) },
            { value: SAME_AGENT, label: t("rv.sameAgent") },
            ...agentOptions(general.agents),
          ]}
          onChange={(v) => setValue({ ...value, agent: v === GENERAL ? null : v })}
        />
      </Field>
    </Section>
  );
}
