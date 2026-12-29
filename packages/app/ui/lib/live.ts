import { useCallback, useEffect, useMemo, useState } from "react";
import type { Actions } from "@/model/actions";
import { call } from "./engine";

/** What an action answers, asked again when `tick` changes. `action` null: nothing is asked. `data` is undefined until it
    comes, and null when it could not be read. */
export function useLive<K extends keyof Actions>(
  action: K | null,
  input: Actions[K]["input"],
  tick: unknown,
): { data: Actions[K]["gives"] | null | undefined; load: () => Promise<void> } {
  type Data = Actions[K]["gives"] | null;
  const key = action && JSON.stringify([action, input]);
  const [state, setState] = useState<{ key: string | null; data: Data } | null>(null);
  const asked = useMemo(() => (key ? (JSON.parse(key) as [K, Actions[K]["input"]]) : null), [key]);
  const load = useCallback(async () => {
    if (!asked) return;
    const data: Data = await call(...asked).catch(() => null);
    setState({ key, data });
  }, [asked, key]);
  useEffect(() => {
    void load();
  }, [load, tick]);
  /* another question: the answer of the one before is not shown for it */
  return { data: state?.key === key ? state.data : undefined, load };
}
