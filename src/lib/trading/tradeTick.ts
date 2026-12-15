import { inArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { orders, trades } from "@/db/tables";
import { getAlpaca } from "@/lib/alpaca/client";
import { isSafetyConfigOk } from "@/lib/alpaca/account";
import { ensureCalendarYears, loadSessions } from "@/lib/calendar/repository";
import type { Session } from "@/lib/calendar/sessions";
import { systemClock, type Clock } from "@/lib/clock";
import { safeErrorText } from "@/lib/redact";
import { createAlpacaBroker, type BrokerPort } from "./broker";
import { drainSignals, type DrainOpts, type DrainStats } from "./entries";
import { recoverIntents, type RecoveryStats } from "./orders";
import { loadActiveRules } from "./rules";
import { resolveSwitch, type SwitchState } from "./switch";

// Trade tick (D-04, D-12). Resolves the switch, builds a read-only broker unless a write is actually needed,
// reads the account safety state back, recovers stuck intents, then drains queued signals through the one gate.

export interface TradeTickCtx {
  now: Date;
  deadline: AbortSignal;
}

export interface TradeTickOverrides {
  db?: ReturnType<typeof getDb>;
  broker?: BrokerPort;
  sessions?: Session[];
  clock?: Clock;
  sw?: SwitchState;
  env?: Record<string, string | undefined>;
  sleep?: (ms: number) => Promise<void>;
  drain?: DrainOpts;
}

export interface TradeTickRun {
  stats: Record<string, unknown>;
  /** Non-empty means the run is an error: the job row must say so. */
  alerts: string[];
}

const NON_TERMINAL_TRADES = ["pending_entry", "open", "pending_exit"];
const NON_TERMINAL_ORDERS = ["intent", "submitted", "partially_filled"];

const ymd = (d: Date) => d.toISOString().slice(0, 10);

async function prepareSessions(db: ReturnType<typeof getDb>, now: Date): Promise<Session[]> {
  const from = new Date(now.getTime() - 10 * 86_400_000);
  const to = new Date(now.getTime() + 30 * 86_400_000);
  const years: number[] = [];
  for (let y = from.getUTCFullYear(); y <= to.getUTCFullYear(); y += 1) years.push(y);
  await ensureCalendarYears(db, getAlpaca(), years);
  return loadSessions(db, ymd(from), ymd(to));
}

/** Runs one tick and reports; never throws for a stage failure (those become `alerts`). */
export async function executeTradeTick(_ctx: TradeTickCtx, o: TradeTickOverrides = {}): Promise<TradeTickRun> {
  void _ctx;
  const db = o.db ?? getDb();
  const clock = o.clock ?? systemClock;
  const now = clock.now();
  const alerts: string[] = [];

  const rules = await loadActiveRules(db, now);
  const sw = o.sw ?? (await resolveSwitch(db, o.env ?? process.env));
  const sessions = o.sessions ?? (await prepareSessions(db, now));

  const [t] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(trades)
    .where(inArray(trades.status, NON_TERMINAL_TRADES));
  const [ord] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(orders)
    .where(inArray(orders.status, NON_TERMINAL_ORDERS));
  const nonTerminal = { trades: t?.n ?? 0, orders: ord?.n ?? 0 };

  // Read-only unless entries are armed or something non-terminal may need a write (an exit, a cancel, a recovery).
  const writes = sw.writesAllowed && !sw.frozen && (sw.entriesEnabled || nonTerminal.trades + nonTerminal.orders > 0);
  const effective: SwitchState = { ...sw, writesAllowed: writes };
  const broker = o.broker ?? createAlpacaBroker({ writesAllowed: writes });

  let safety: { ok: boolean; changed: boolean } | null = null;
  try {
    const { changed, state } = await broker.ensureSafety();
    const ok = isSafetyConfigOk(state) && state.status === "ACTIVE" && state.tradingBlocked === false;
    safety = { ok, changed };
  } catch (err) {
    alerts.push(`safety_error: ${safeErrorText(err)}`);
  }

  let recovery: RecoveryStats | null = null;
  if (writes) {
    try {
      recovery = await recoverIntents({ db, broker, sw: effective, clock, ...(o.sleep ? { sleep: o.sleep } : {}) });
      if (recovery.errors > 0) alerts.push(`recover_errors: ${recovery.errors}`);
    } catch (err) {
      alerts.push(`recover_error: ${safeErrorText(err)}`);
    }
  }

  // 02-03 INSERTION POINT: fills sync and the exit sweep run here, before the drain, so exits are never
  // blocked behind entries and the snapshot sees up-to-date positions.

  let drain: DrainStats | null = null;
  let entriesBlocked: string | null = null;
  if (safety?.ok) {
    try {
      drain = await drainSignals(
        { db, broker, clock, sessions, rules, sw: effective, ...(o.sleep ? { sleep: o.sleep } : {}) },
        o.drain ?? {},
      );
      for (const a of drain.alerts) alerts.push(a);
    } catch (err) {
      alerts.push(`drain_error: ${safeErrorText(err)}`);
    }
  } else {
    entriesBlocked = "safety_config";
  }

  const stats: Record<string, unknown> = {
    switch_mode: sw.mode,
    switch_reason: sw.reason,
    rule_version: rules.version,
    writes_allowed: writes,
    non_terminal: nonTerminal,
    safety,
    recovery,
    entries_blocked: entriesBlocked,
    drain,
    alert_count: alerts.length,
  };
  return { stats, alerts };
}

/** Job handler body. Any alert throws after the tick ran, so job_runs records status error. */
export async function runTradeTick(ctx: TradeTickCtx, overrides: TradeTickOverrides = {}): Promise<Record<string, unknown>> {
  const run = await executeTradeTick(ctx, overrides);
  if (run.alerts.length > 0) {
    throw new Error(`TRADE_TICK_ALERTS: ${run.alerts.join(" | ")} stats=${JSON.stringify(run.stats)}`.slice(0, 900));
  }
  return run.stats;
}
