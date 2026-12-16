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
import { drainSignals, type DrainOpts, type DrainStats, type RiskDeps } from "./entries";
import { applyStreakRule, type StreakResult } from "./guardData";
import { createRiskDeps } from "./riskDeps";
import { evaluateStops, type StopEvalStats } from "./stopEval";
import { recoverIntents, type RecoveryStats } from "./orders";
import { loadActiveRules } from "./rules";
import type { StopExitReason } from "./stops";
import { runExitSweep, type SweepStats } from "./sweep";
import { resolveSwitch, type SwitchState } from "./switch";
import { syncBroker, type SyncStats } from "./sync";

// Trade tick (D-04, D-12, D-21). Resolves the switch, builds a read-only broker unless a write is actually needed,
// reads the account safety state back, recovers stuck intents, syncs fills, runs the exit sweep, and only then
// drains queued signals through the one gate. A failing exit never stops the remaining work.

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
  /** Tests only (D-24): restrict sync and sweep to these trades. */
  tradeIds?: string[];
  /** Tests only: milliseconds left in the tick's budget. */
  msLeft?: () => number;
  /** Company check sources. Omit for production wiring; null disables the risk pass (legacy tests only). */
  risk?: RiskDeps | null;
}

export interface TradeTickRun {
  stats: Record<string, unknown>;
  /** Non-empty means the run is an error: the job row must say so. */
  alerts: string[];
}

const NON_TERMINAL_TRADES = ["pending_entry", "open", "pending_exit"];
const NON_TERMINAL_ORDERS = ["intent", "submitted", "partially_filled"];

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Sessions from 14 days back to 30 days ahead: the exit-by lookahead (3 sessions) always fits. */
export async function prepareSessions(db: ReturnType<typeof getDb>, now: Date): Promise<Session[]> {
  const from = new Date(now.getTime() - 14 * 86_400_000);
  const to = new Date(now.getTime() + 30 * 86_400_000);
  const years: number[] = [];
  for (let y = from.getUTCFullYear(); y <= to.getUTCFullYear(); y += 1) years.push(y);
  await ensureCalendarYears(db, getAlpaca(), years);
  return loadSessions(db, ymd(from), ymd(to));
}

/** Runs one tick and reports; never throws for a stage failure (those become `alerts`). */
export async function executeTradeTick(ctx: TradeTickCtx, o: TradeTickOverrides = {}): Promise<TradeTickRun> {
  const startedMs = Date.now();
  const BUDGET_MS = 280_000;
  const msLeft = o.msLeft ?? (() => (ctx.deadline.aborted ? 0 : BUDGET_MS - (Date.now() - startedMs)));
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

  // Fills sync, then the exit sweep, then the drain: exits are never blocked behind entries and the entry
  // snapshot sees up-to-date positions. A failure here is recorded as an alert and the rest still runs.
  let sync: SyncStats | { failed: true } = { failed: true };
  try {
    sync = await syncBroker({ db, broker, sessions, rules: rules.config, now: clock.now(), ...(o.tradeIds ? { tradeIds: o.tradeIds } : {}) });
    for (const a of sync.alerts) alerts.push(a);
  } catch (err) {
    alerts.push(`sync_error: ${safeErrorText(err).slice(0, 120)}`);
  }
  // Losing-streak rule (spec 12.3): may append an automatic rule version; it takes effect from the next session.
  let streak: StreakResult | { failed: true } = { failed: true };
  try {
    streak = await applyStreakRule(db, { now: clock.now(), sessions });
  } catch (err) {
    alerts.push(`streak_error: ${safeErrorText(err).slice(0, 120)}`);
  }

  // Stops (spec 12.2): ratchet each open trade's stop at the latest trade price and collect the exits that are due.
  let stopEval: StopEvalStats | { failed: true } = { failed: true };
  let stopTriggers: ReadonlyMap<string, StopExitReason> | undefined;
  try {
    const r = await evaluateStops({ db, broker, sessions, clock, ...(o.tradeIds ? { tradeIds: o.tradeIds } : {}) });
    stopEval = r.stats;
    stopTriggers = r.triggers;
    for (const a of r.stats.alerts) alerts.push(a);
  } catch (err) {
    alerts.push(`stop_eval_error: ${safeErrorText(err).slice(0, 120)}`);
  }

  let exitSweep: SweepStats | { failed: true } = { failed: true };
  try {
    exitSweep = await runExitSweep({
      db,
      broker,
      sessions,
      rules,
      sw: effective,
      clock,
      msLeft,
      ...(stopTriggers ? { stopTriggers } : {}),
      ...(o.sleep ? { sleep: o.sleep } : {}),
      ...(o.tradeIds ? { tradeIds: o.tradeIds } : {}),
    });
    for (const a of exitSweep.alerts) alerts.push(a);
  } catch (err) {
    alerts.push(`exit_sweep_error: ${safeErrorText(err).slice(0, 120)}`);
  }

  let drain: DrainStats | null = null;
  let entriesBlocked: string | null = null;
  if (safety?.ok) {
    try {
      drain = await drainSignals(
        {
          db,
          broker,
          clock,
          sessions,
          rules,
          sw: effective,
          risk: o.risk === undefined ? createRiskDeps({ db, broker, clock }) : o.risk,
          ...(o.sleep ? { sleep: o.sleep } : {}),
        },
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
    sync,
    streak,
    stopEval,
    exitSweep,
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
    // Exit-side alerts (a failed, blocked or overdue exit) are named EXIT_ALERTS so the job_runs row says so.
    const exitSide = run.alerts.some((a) => /^(exit_|position_|sync_|order_|oversold|fill_)/.test(a));
    const prefix = exitSide ? "EXIT_ALERTS" : "TRADE_TICK_ALERTS";
    throw new Error(`${prefix}: ${run.alerts.join(" | ")} stats=${JSON.stringify(run.stats)}`.slice(0, 900));
  }
  return run.stats;
}
