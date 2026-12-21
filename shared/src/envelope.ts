/* The single --json envelope of every command (D156). */
export const SCHEMA = 1;

export type Envelope<T> =
  | { schema: number; ok: true; data: T }
  | { schema: number; ok: false; error: { code: string; message: string; hint?: string } };

export function ok<T>(data: T): Envelope<T> {
  return { schema: SCHEMA, ok: true, data };
}

export function fail(code: string, message: string, hint?: string): Envelope<never> {
  return { schema: SCHEMA, ok: false, error: hint ? { code, message, hint } : { code, message } };
}

/* Exit codes (D156): 0 ok · 1 gate/validation failed · 2 usage error · 3 environment error. */
export const EXIT = { ok: 0, gate: 1, usage: 2, env: 3 } as const;
