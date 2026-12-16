import Decimal from "decimal.js";
import { and, eq, inArray, like } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { fills, orders, stopHistory, trades } from "@/db/tables";
import type { Session } from "@/lib/calendar/sessions";
import type { BrokerOrder, BrokerPort, FillActivity } from "./broker";
import { computeExitDates } from "./exits";
import { computePnl, type PnlFill } from "./pnl";
import { computeInitialStop } from "./stops";

// Orders and fills sync (EXIT-01, EXIT-05, D-20). Reads the broker (read-only calls only), stores order state and
// FILL activities idempotently, and moves trades through pending_entry -> open -> pending_exit -> closed from
// the fill rows alone. The first buy fill opens the trade and stamps the calendar-derived exit-by dates.

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "delete" | "transaction">;

export const ACTIVE_TRADE_STATUSES = ["pending_entry", "open", "pending_exit"] as const;
const NON_TERMINAL_ORDER = ["intent", "submitted", "partially_filled"];
const TERMINAL_NO_FILL = ["canceled", "expired", "rejected"];

export type OurOrderStatus = "submitted" | "partially_filled" | "filled" | "canceled" | "expired" | "rejected";

export function mapAlpacaStatus(alpacaStatus: string): OurOrderStatus {
  switch (alpacaStatus) {
    case "filled":
      return "filled";
    case "partially_filled":
      return "partially_filled";
    case "canceled":
      return "canceled";
    case "expired":
      return "expired";
    case "rejected":
      return "rejected";
    default:
      return "submitted";
  }
}

export interface SyncDeps {
  db: Db;
  broker: BrokerPort;
  sessions: readonly Session[];
  rules: { hold_sessions: number };
  now: Date;
  /** Tests only: restrict the sync to these trades (the database is shared, D-24). */
  tradeIds?: string[];
}

export interface SyncStats {
  trades: number;
  orders_checked: number;
  orders_updated: number;
  fills_inserted: number;
  synthetic_fills: number;
  unattributed: number;
  opened: number;
  closed: number;
  failed_entry: number;
  reopened: number;
  alerts: string[];
}

const iso = (d: Date) => d.toISOString();

export async function syncBroker(deps: SyncDeps): Promise<SyncStats> {
  const { db, broker, sessions, rules, now } = deps;
  const stats: SyncStats = {
    trades: 0,
    orders_checked: 0,
    orders_updated: 0,
    fills_inserted: 0,
    synthetic_fills: 0,
    unattributed: 0,
    opened: 0,
    closed: 0,
    failed_entry: 0,
    reopened: 0,
    alerts: [],
  };
  const alert = (a: string) => {
    if (!stats.alerts.includes(a)) stats.alerts.push(a);
  };

  const tradeConds = [inArray(trades.status, [...ACTIVE_TRADE_STATUSES])];
  if (deps.tradeIds) tradeConds.push(inArray(trades.id, deps.tradeIds));
  const activeTrades = await db
    .select()
    .from(trades)
    .where(and(...tradeConds));
  stats.trades = activeTrades.length;
  if (activeTrades.length === 0) return stats;
  const symbolOf = new Map(activeTrades.map((t) => [t.id, t.symbol]));
  const tradeIds = activeTrades.map((t) => t.id);

  const orderRows = await db.select().from(orders).where(inArray(orders.tradeId, tradeIds));

  // 1. Refresh every non-terminal order from the broker.
  for (const o of orderRows) {
    if (!NON_TERMINAL_ORDER.includes(o.status)) continue;
    stats.orders_checked += 1;
    let bo: BrokerOrder | null = null;
    try {
      bo = o.alpacaOrderId ? await broker.getOrder(o.alpacaOrderId) : await broker.getOrderByClientId(o.clientOrderId);
    } catch {
      alert("sync_read_error");
      continue;
    }
    if (!bo) {
      if (o.status !== "intent") alert(`order_missing:${symbolOf.get(o.tradeId) ?? "?"}`);
      continue;
    }
    const status = mapAlpacaStatus(bo.status);
    if (
      o.status !== status ||
      o.alpacaStatus !== bo.status ||
      o.alpacaOrderId !== bo.id ||
      new Decimal(o.filledQty ?? "0").comparedTo(bo.filledQty) !== 0
    ) {
      await db
        .update(orders)
        .set({
          alpacaOrderId: bo.id,
          alpacaStatus: bo.status,
          status,
          filledQty: bo.filledQty,
          filledAvgPrice: bo.filledAvgPrice,
          submittedAt: o.submittedAt ?? bo.submittedAt ?? now,
          raw: bo.raw,
        })
        .where(eq(orders.id, o.id));
      stats.orders_updated += 1;
    }
    o.status = status;
    o.alpacaStatus = bo.status;
    o.alpacaOrderId = bo.id;
    o.filledQty = bo.filledQty;
    o.filledAvgPrice = bo.filledAvgPrice;
  }

  // 2. FILL activities, matched to orders by Alpaca order id; unique activity ids make this idempotent.
  const withAlpacaId = orderRows.filter((o) => o.alpacaOrderId);
  if (withAlpacaId.length > 0) {
    const byAlpacaId = new Map(withAlpacaId.map((o) => [o.alpacaOrderId as string, o]));
    const earliest = Math.min(...orderRows.map((o) => o.createdAt.getTime()));
    const afterIso = iso(new Date(earliest - 86_400_000));
    let activities: FillActivity[] = [];
    try {
      activities = await broker.getFillActivities(afterIso);
    } catch {
      alert("sync_read_error");
    }
    const realFor = new Set<string>();
    for (const a of activities) {
      const o = byAlpacaId.get(a.orderId);
      if (!o) {
        stats.unattributed += 1;
        continue;
      }
      const inserted = await db
        .insert(fills)
        .values({
          alpacaActivityId: a.activityId,
          orderId: o.id,
          qty: a.qty,
          price: a.price,
          transactionTime: a.transactionTime,
          raw: { ...a, transactionTime: iso(a.transactionTime) },
        })
        .onConflictDoNothing({ target: fills.alpacaActivityId })
        .returning({ id: fills.id });
      if (inserted.length > 0) {
        stats.fills_inserted += 1;
        realFor.add(o.id);
      }
    }
    // A synthetic fill is only a fallback: once a real activity exists for the order it is removed.
    for (const orderId of realFor) {
      await db.delete(fills).where(and(eq(fills.orderId, orderId), like(fills.alpacaActivityId, "synthetic:%")));
    }

    // 3. Fallback: a filled order that has no fill row at all gets one flagged synthetic fill.
    const filled = orderRows.filter((o) => o.status === "filled" && o.alpacaOrderId);
    if (filled.length > 0) {
      const existing = await db
        .select({ orderId: fills.orderId })
        .from(fills)
        .where(
          inArray(
            fills.orderId,
            filled.map((o) => o.id),
          ),
        );
      const have = new Set(existing.map((r) => r.orderId));
      for (const o of filled) {
        if (have.has(o.id)) continue;
        if (!o.filledAvgPrice || !o.filledQty || new Decimal(o.filledQty).lte(0)) {
          alert(`fill_unpriced:${symbolOf.get(o.tradeId) ?? "?"}`);
          continue;
        }
        const ins = await db
          .insert(fills)
          .values({
            alpacaActivityId: `synthetic:${o.alpacaOrderId}`,
            orderId: o.id,
            qty: o.filledQty,
            price: o.filledAvgPrice,
            transactionTime: now,
            raw: { synthetic: true, reason: "no_fill_activity" },
          })
          .onConflictDoNothing({ target: fills.alpacaActivityId })
          .returning({ id: fills.id });
        if (ins.length > 0) stats.synthetic_fills += 1;
      }
    }
  }

  // 4. Trade state from the fill rows.
  const fillRows = await db
    .select({ fill: fills, side: orders.side, tradeId: orders.tradeId })
    .from(fills)
    .innerJoin(orders, eq(fills.orderId, orders.id))
    .where(inArray(orders.tradeId, tradeIds));

  for (const t of activeTrades) {
    const tf = fillRows.filter((r) => r.tradeId === t.id);
    const pnlFills: PnlFill[] = tf.map((r) => ({ side: r.side === "sell" ? "sell" : "buy", qty: r.fill.qty, price: r.fill.price }));
    const pnl = computePnl(pnlFills);
    const buyQty = new Decimal(pnl.bought_qty);
    const sellQty = new Decimal(pnl.sold_qty);
    const net = buyQty.minus(sellQty);
    const tOrders = orderRows.filter((o) => o.tradeId === t.id);
    const isWorking = (o: { status: string }) => NON_TERMINAL_ORDER.includes(o.status);

    if (t.status === "pending_entry") {
      if (buyQty.gt(0)) {
        const buyTimes = tf
          .filter((r) => r.side !== "sell")
          .map((r) => (r.fill.transactionTime ?? now).getTime());
        const entryAt = new Date(Math.min(...buyTimes));
        let dates: ReturnType<typeof computeExitDates>;
        try {
          dates = computeExitDates(sessions, entryAt, rules);
        } catch {
          // Do not guess a deadline: leave the trade pending_entry and make the failure visible.
          alert(`exit_dates_unavailable:${t.symbol}`);
          continue;
        }
        // The stop comes from the real fill price and the ATR recorded at entry (spec 12.2). A trade without an
        // ATR (legacy or test) simply has no price stop; the 3-session deadline still applies to it.
        const stop = t.atr && pnl.avg_entry ? computeInitialStop({ entry: pnl.avg_entry, atr: t.atr, quality: t.qualityScore ?? "1" }) : null;
        await db
          .update(trades)
          .set({
            status: "open",
            entryAt,
            avgEntry: pnl.avg_entry,
            qtyOpen: net.toNumber(),
            exitByDate: dates.exitByDate,
            plannedExitDate: dates.plannedExitDate,
            ...(stop ? { initialStop: stop.stopPrice, stopPrice: stop.stopPrice, targetPrice: stop.targetPrice, highestPrice: pnl.avg_entry, trailState: null } : {}),
          })
          .where(eq(trades.id, t.id));
        if (stop) {
          await db.insert(stopHistory).values({ tradeId: t.id, kind: "initial", oldStop: null, newStop: stop.stopPrice, price: pnl.avg_entry, atr: t.atr });
        }
        stats.opened += 1;
      } else {
        const buyOrders = tOrders.filter((o) => o.side === "buy");
        if (buyOrders.length > 0 && buyOrders.every((o) => TERMINAL_NO_FILL.includes(o.status))) {
          await db.update(trades).set({ status: "failed_entry" }).where(eq(trades.id, t.id));
          stats.failed_entry += 1;
        }
      }
      continue;
    }

    // open or pending_exit
    if (net.lt(0)) alert(`oversold:${t.symbol}`);
    if (sellQty.gt(0) && net.lte(0)) {
      const sellTimes = tf.filter((r) => r.side === "sell").map((r) => (r.fill.transactionTime ?? now).getTime());
      await db
        .update(trades)
        .set({
          status: "closed",
          qtyOpen: 0,
          exitAt: new Date(Math.max(...sellTimes)),
          avgEntry: pnl.avg_entry,
          avgExit: pnl.avg_exit,
          realizedPnl: pnl.realized_pnl,
          realizedPnlPct: pnl.realized_pnl_pct,
        })
        .where(eq(trades.id, t.id));
      stats.closed += 1;
      continue;
    }
    const qtyOpen = Math.max(0, net.toNumber());
    const sellOrders = tOrders.filter((o) => o.side === "sell");
    const reopen = t.status === "pending_exit" && sellOrders.length > 0 && !sellOrders.some(isWorking) && qtyOpen > 0;
    const avgChanged = pnl.avg_entry !== null && new Decimal(t.avgEntry ?? "0").comparedTo(pnl.avg_entry) !== 0;
    if (qtyOpen !== t.qtyOpen || avgChanged || reopen) {
      await db
        .update(trades)
        .set({ qtyOpen, ...(avgChanged ? { avgEntry: pnl.avg_entry } : {}), ...(reopen ? { status: "open" } : {}) })
        .where(eq(trades.id, t.id));
      if (reopen) stats.reopened += 1;
    }
  }
  return stats;
}
