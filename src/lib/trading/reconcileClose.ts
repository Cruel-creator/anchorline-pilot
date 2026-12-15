import Decimal from "decimal.js";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { trades } from "@/db/tables";
import { sessionOn, type Session } from "@/lib/calendar/sessions";
import { systemClock, type Clock } from "@/lib/clock";
import { createAlpacaBroker, type BrokerPort } from "./broker";
import { easternDate } from "./exits";
import { loadActiveRules } from "./rules";
import { syncBroker } from "./sync";
import { prepareSessions, type TradeTickCtx } from "./tradeTick";

// Post-close reconcile (EXIT-04, D-22). Read-only toward the broker by construction: the adapter is built with
// writes disallowed, and nothing here calls a write method. It syncs fills, flags any position still open at or
// past its deadline-day close as a breach (never cleared), and reports the day. Alerts make the job row an error.

export interface ReconcileOverrides {
  db?: ReturnType<typeof getDb>;
  broker?: BrokerPort;
  sessions?: Session[];
  clock?: Clock;
  /** Tests only (D-24): restrict the breach scan to these trades. */
  tradeIds?: string[];
}

export interface ReconcileRun {
  stats: Record<string, unknown>;
  alerts: string[];
}

export async function executeReconcileClose(_ctx: TradeTickCtx, o: ReconcileOverrides = {}): Promise<ReconcileRun> {
  void _ctx;
  const db = o.db ?? getDb();
  const clock = o.clock ?? systemClock;
  const now = clock.now();
  const alerts: string[] = [];
  const alert = (a: string) => {
    if (!alerts.includes(a)) alerts.push(a);
  };

  const rules = await loadActiveRules(db, now);
  const sessions = o.sessions ?? (await prepareSessions(db, now));
  const broker = o.broker ?? createAlpacaBroker({ writesAllowed: false });

  const sync = await syncBroker({
    db,
    broker,
    sessions,
    rules: rules.config,
    now,
    ...(o.tradeIds ? { tradeIds: o.tradeIds } : {}),
  });
  for (const a of sync.alerts) alert(a);

  const today = easternDate(now);
  const session = sessionOn(sessions, today);
  const sessionClosed = !!session && now.getTime() >= session.closeUtc.getTime();

  const scanConds = [inArray(trades.status, ["open", "pending_exit"])];
  if (o.tradeIds) scanConds.push(inArray(trades.id, o.tradeIds));
  const stillOpen = await db
    .select()
    .from(trades)
    .where(and(...scanConds));
  let breachFlagged = 0;
  for (const t of stillOpen) {
    if (t.exitByDate === null) {
      alert(`exit_by_missing:${t.symbol}`);
      continue;
    }
    const pastDeadline = t.exitByDate < today || (t.exitByDate === today && sessionClosed);
    if (!pastDeadline) continue;
    if (!t.breach) {
      await db.update(trades).set({ breach: true }).where(eq(trades.id, t.id));
      breachFlagged += 1;
    }
    alert(`exit_overdue:${t.symbol}`);
  }

  // Broker positions against our trades (a read; nothing is changed from here).
  const positions = await broker.getPositions();
  const live = await db
    .select({ symbol: trades.symbol, status: trades.status })
    .from(trades)
    .where(inArray(trades.status, ["pending_entry", "open", "pending_exit"]));
  const known = new Set(live.map((t) => t.symbol.toUpperCase()));
  const held = new Set(positions.filter((p) => new Decimal(p.qty).gt(0)).map((p) => p.symbol.toUpperCase()));
  const positionMissing = stillOpen.filter((t) => !held.has(t.symbol.toUpperCase())).map((t) => t.symbol);
  for (const s of positionMissing) alert(`position_missing:${s}`);
  const unattributed = [...held].filter((s) => !known.has(s)).length;

  const byStatus = await db
    .select({ status: trades.status, n: sql<number>`count(*)::int` })
    .from(trades)
    .groupBy(trades.status);
  const closedRecent = await db
    .select({ symbol: trades.symbol, exitAt: trades.exitAt, pnl: trades.realizedPnl })
    .from(trades)
    .where(and(eq(trades.status, "closed"), gte(trades.exitAt, new Date(now.getTime() - 48 * 3_600_000))));
  const closedToday = closedRecent.filter((t) => t.exitAt && easternDate(t.exitAt) === today);
  const pnlToday = closedToday.reduce((acc, t) => acc.plus(new Decimal(t.pnl ?? "0")), new Decimal(0));

  const stats: Record<string, unknown> = {
    date: today,
    session_closed: sessionClosed,
    sync,
    trades_by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
    still_open: stillOpen.length,
    breach_flagged: breachFlagged,
    closed_today: closedToday.length,
    realized_pnl_today: pnlToday.toFixed(6),
    position_missing: positionMissing.length,
    unattributed_positions: unattributed,
    alert_count: alerts.length,
  };
  return { stats, alerts };
}

/** Job handler body. Any alert throws after the work is done, so job_runs records status error. */
export async function runReconcileClose(ctx: TradeTickCtx, o: ReconcileOverrides = {}): Promise<Record<string, unknown>> {
  const run = await executeReconcileClose(ctx, o);
  if (run.alerts.length > 0) {
    throw new Error(`EXIT_ALERTS: ${run.alerts.join(" | ")} stats=${JSON.stringify(run.stats)}`.slice(0, 900));
  }
  return run.stats;
}
