import { eq } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { systemFlags } from "@/db/tables";

// Trading switch (D-12). Entries are armed by the system_flags row `entries_enabled` ({ "enabled": true }).
// ORDERS_DISABLED=true freezes every broker write, exits included. Anything else fails closed.
type Db = Pick<ReturnType<typeof getDb>, "select">;

export interface SwitchState {
  /** ORDERS_DISABLED was exactly "true": no broker write of any kind. */
  frozen: boolean;
  /** New entries may be placed. */
  entriesEnabled: boolean;
  /** Any broker write (entry, exit, cancel) may be sent. */
  writesAllowed: boolean;
  mode: "shadow" | "live" | "frozen";
  reason: string;
}

export function decideSwitch(input: { envDisabled: string | undefined; flagValue: unknown }): SwitchState {
  const frozen = input.envDisabled === "true";
  const v = input.flagValue;
  const flagOn = typeof v === "object" && v !== null && !Array.isArray(v) && (v as { enabled?: unknown }).enabled === true;
  const entriesEnabled = flagOn && !frozen;
  const writesAllowed = !frozen;
  const mode = frozen ? "frozen" : entriesEnabled ? "live" : "shadow";
  const reason = frozen ? "ORDERS_DISABLED" : entriesEnabled ? "entries_enabled flag" : flagOn ? "flag_ignored" : "no_entries_flag";
  return { frozen, entriesEnabled, writesAllowed, mode, reason };
}

export async function resolveSwitch(
  db: Db,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<SwitchState> {
  const envDisabled = env.ORDERS_DISABLED;
  try {
    const rows = await db.select().from(systemFlags).where(eq(systemFlags.key, "entries_enabled")).limit(1);
    return decideSwitch({ envDisabled, flagValue: rows[0]?.value ?? null });
  } catch {
    // Fail closed: a read error means shadow. The freeze still applies.
    const s = decideSwitch({ envDisabled, flagValue: null });
    return { ...s, reason: "flag_read_error" };
  }
}
