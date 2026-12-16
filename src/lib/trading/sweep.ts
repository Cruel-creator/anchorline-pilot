import Decimal from "decimal.js";
import { and, eq, inArray } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { orders, riskDecisions, trades } from "@/db/tables";
import type { Session } from "@/lib/calendar/sessions";
import type { Clock } from "@/lib/clock";
import { safeErrorText } from "@/lib/redact";
import { isWorkingStatus, type BrokerOrder, type BrokerPort } from "./broker";
import { buildSnapshot } from "./entries";
import { dueExit, type DueResult } from "./exits";
import { cancelWorkingOrder, placeExit, type OrderCtx } from "./orders";
import { evaluateExit, snapshotDigest } from "./risk";
import type { ActiveRules } from "./rules";
import type { SwitchState } from "./switch";
import type { StopExitReason } from "./stops";
import { syncBroker } from "./sync";

// Exit sweep (EXIT-02, EXIT-04, D-21, D-22). For every due trade: cancel each working order on the symbol, confirm
// each is terminal, then send one market sell through the single order module. An unconfirmed cancel never leads
// to a sell. Failures become alerts; the caller finishes its remaining work and then throws so job_runs shows error.
// This module never calls a broker write method itself: only orders.ts does.

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "delete" | "transaction">;

const POLLS = 5;
const POLL_MS = 4_000;
/** A retry only starts when more than this is left of the tick's time budget. */
const RETRY_MIN_MS_LEFT = 40_000;
/** A trade is only started at all when at least this much is left. */
const START_MIN_MS_LEFT = 10_000;

export interface SweepDeps {
  db: Db;
  broker: BrokerPort;
  sessions: readonly Session[];
  rules: ActiveRules;
  sw: SwitchState;
  clock: Clock;
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds left in the tick's budget (defaults to unlimited). */
  msLeft?: () => number;
  /** Tests only: restrict the sweep to these trades (the database is shared, D-24). */
  tradeIds?: string[];
  /** Price and news exits decided this tick by stopEval (stop, trail, target, gap, news_reversal). */
  stopTriggers?: ReadonlyMap<string, StopExitReason>;
}

export interface SweepStats {
  candidates: number;
  due: number;
  attempted: number;
  closed: number;
  breach_flagged: number;
  alerts: string[];
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function poll(
  broker: BrokerPort,
  alpacaOrderId: string,
  sleep: (ms: number) => Promise<void>,
  done: (o: BrokerOrder) => boolean,
): Promise<BrokerOrder | null> {
  let last: BrokerOrder | null = null;
  for (let i = 0; i < POLLS; i += 1) {
    last = await broker.getOrder(alpacaOrderId);
    if (last && done(last)) return last;
    if (i < POLLS - 1) await sleep(POLL_MS);
  }
  return last;
}

/**
 * A stop, trail, target, gap or news-reversal trigger makes the trade due now. The 3-session deadline always wins:
 * a deadline or overdue exit keeps its own reason. A plain "time" exit is replaced by the more specific reason.
 */
export function withStopTrigger(due: DueResult, trigger: StopExitReason | null, status: string): DueResult {
  if (!trigger || status !== "open") return due;
  if (due.due && (due.reason === "deadline" || due.reason === "overdue")) return due;
  return { due: true, reason: trigger, maxAttempts: 2, overdue: false, minutesToClose: due.minutesToClose };
}

export async function runExitSweep(deps: SweepDeps): Promise<SweepStats> {
  const { db, broker, sessions, rules, sw, clock } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const msLeft = deps.msLeft ?? (() => Number.POSITIVE_INFINITY);
  const stats: SweepStats = { candidates: 0, due: 0, attempted: 0, closed: 0, breach_flagged: 0, alerts: [] };
  const alert = (a: string) => {
    if (!stats.alerts.includes(a)) stats.alerts.push(a);
  };
  const orderCtx: OrderCtx = { db, broker, sw, clock, sleep };

  const conds = [inArray(trades.status, ["open", "pending_exit"])];
  if (deps.tradeIds) conds.push(inArray(trades.id, deps.tradeIds));
  const candidates = await db
    .select()
    .from(trades)
    .where(and(...conds));
  stats.candidates = candidates.length;

  const evaluated = candidates
    .map((trade) => ({
      trade,
      due: withStopTrigger(
        dueExit({ trade: { exitByDate: trade.exitByDate, plannedExitDate: trade.plannedExitDate }, now: clock.now(), sessions, rules: rules.config }),
        deps.stopTriggers?.get(trade.id) ?? null,
        trade.status,
      ),
    }))
    .filter((e) => e.due.due)
    .sort((a, b) => Number(b.due.overdue) - Number(a.due.overdue) || (a.trade.exitByDate ?? "").localeCompare(b.trade.exitByDate ?? ""));
  stats.due = evaluated.length;

  for (const { trade, due } of evaluated) {
    const sym = trade.symbol;
    if (due.overdue) {
      // Found past its deadline: flagged for good, never cleared (D-22).
      if (!trade.breach) {
        await db.update(trades).set({ breach: true }).where(eq(trades.id, trade.id));
        stats.breach_flagged += 1;
      }
      alert(`exit_overdue:${sym}`);
      if (trade.exitByDate === null) alert(`exit_by_missing:${sym}`);
    }
    if (sw.frozen) {
      alert(`exit_frozen:${sym}`);
      continue;
    }
    if (!sw.writesAllowed) {
      alert(`exit_readonly:${sym}`);
      continue;
    }
    if (msLeft() < START_MIN_MS_LEFT) {
      alert(`exit_deferred:${sym}`);
      continue;
    }
    try {
      await sweepTrade(trade.id, sym, due, deps, orderCtx, sleep, msLeft, stats, alert);
    } catch (err) {
      alert(`exit_error:${sym}:${safeErrorText(err).slice(0, 80)}`);
    }
  }
  return stats;
}

async function sweepTrade(
  tradeId: string,
  sym: string,
  due: DueResult,
  deps: SweepDeps,
  orderCtx: OrderCtx,
  sleep: (ms: number) => Promise<void>,
  msLeft: () => number,
  stats: SweepStats,
  alert: (a: string) => void,
): Promise<void> {
  const { db, broker, sessions, rules, clock } = deps;
  const reason = due.reason;
  if (!reason) return;
  const reload = async () => {
    const [t] = await db.select().from(trades).where(eq(trades.id, tradeId)).limit(1);
    return t;
  };
  const syncOne = () =>
    syncBroker({ db, broker, sessions, rules: rules.config, now: clock.now(), tradeIds: [tradeId] });

  for (let k = 0; k < due.maxAttempts; k += 1) {
    if (k > 0 && msLeft() < RETRY_MIN_MS_LEFT) {
      alert(`exit_deferred:${sym}`);
      return;
    }
    let t = await reload();
    if (!t || (t.status !== "open" && t.status !== "pending_exit")) return;

    let snap = await buildSnapshot({ db, broker, now: clock.now(), sessions });
    const heldOf = (s: typeof snap) =>
      s.positions.filter((p) => p.symbol.toUpperCase() === sym.toUpperCase()).reduce((acc, p) => acc.plus(new Decimal(p.qty)), new Decimal(0));

    // Cancel every working order on the symbol and confirm each is terminal before anything is sold.
    const working = snap.openOrders.filter((o) => o.symbol.toUpperCase() === sym.toUpperCase());
    if (working.length > 0) {
      for (const w of working) {
        try {
          await cancelWorkingOrder(orderCtx, { alpacaOrderId: w.id });
        } catch (err) {
          if (err instanceof Error && (err.name === "WritesFrozenError" || err.name === "OrdersDisabledError")) throw err;
          alert(`exit_blocked:${sym}:cancel_failed`);
          return;
        }
      }
      for (const w of working) {
        const confirmed = await poll(broker, w.id, sleep, (o) => !isWorkingStatus(o.status));
        if (!confirmed || isWorkingStatus(confirmed.status)) {
          alert(`exit_blocked:${sym}:cancel_unconfirmed`);
          return;
        }
      }
      await syncOne(); // a cancelled order may have filled in part first
      t = await reload();
      if (!t || (t.status !== "open" && t.status !== "pending_exit")) {
        if (t?.status === "closed") stats.closed += 1;
        return;
      }
      snap = await buildSnapshot({ db, broker, now: clock.now(), sessions });
    }

    const held = heldOf(snap).floor();
    if (held.lt(1)) {
      alert(`position_missing:${sym}`);
      return;
    }
    if (held.lt(t.qtyOpen)) alert(`position_short:${sym}`);
    const sellQty = Math.min(t.qtyOpen, held.toNumber());
    if (sellQty < 1) {
      alert(`position_missing:${sym}`);
      return;
    }

    const decision = evaluateExit({ symbol: sym, qty: sellQty }, snap);
    const [rd] = await db
      .insert(riskDecisions)
      .values({
        exitTradeId: t.id,
        intent: { kind: "exit", mode: "live", symbol: sym, qty: sellQty, reason, attempt_hint: k + 1 },
        snapshotDigest: snapshotDigest(snap, sym),
        checks: decision.checks,
        approved: decision.approved,
        adjustedQty: decision.qty,
        ruleVersionId: rules.id,
      })
      .returning({ id: riskDecisions.id });
    if (!decision.approved) {
      alert(`exit_blocked:${sym}:${decision.firstFailure ?? "gate"}`);
      return;
    }

    stats.attempted += 1;
    const placed = await placeExit(orderCtx, { tradeId: t.id, reason, qty: sellQty, riskDecisionId: rd.id });
    if (placed.status === "rejected") {
      alert(`exit_failed:${sym}:rejected`);
      continue; // the trade is back to open; the next attempt (if any) gets the next attempt number
    }
    if (placed.status === "intent_pending") {
      alert(`exit_pending:${sym}`);
      return;
    }
    if (placed.status === "already_placed" || !placed.orderId) {
      alert(`exit_failed:${sym}:already_placed`);
      return;
    }

    const [row] = await db.select({ alpacaOrderId: orders.alpacaOrderId }).from(orders).where(eq(orders.id, placed.orderId)).limit(1);
    if (row?.alpacaOrderId) await poll(broker, row.alpacaOrderId, sleep, (o) => !isWorkingStatus(o.status));
    await syncOne();
    t = await reload();
    if (t?.status === "closed") {
      stats.closed += 1;
      return;
    }
  }
  // Every attempt was used and the position is still not closed.
  alert(`exit_incomplete:${sym}`);
}
