import Decimal from "decimal.js";
import { and, asc, eq, lt } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { newsItems, orders, signals, trades } from "@/db/tables";
import type { Clock } from "@/lib/clock";
import { safeErrorText } from "@/lib/redact";
import type { BrokerOrder, BrokerPort, SubmitOrderRequest } from "./broker";
import { entryClientOrderId, exitClientOrderId, type ExitReason } from "./risk";
import type { SwitchState } from "./switch";

// The only module that sends or cancels an order (D-05, T-02-07). Every function first enforces the trading
// switch, before touching the database or the broker. Entries and exits are write-ahead: the trade and the
// order row (status intent) are committed first, then the POST; an ambiguous failure is resolved by looking
// the order up by its deterministic client order id before anything is ever sent a second time (D-19).

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "transaction">;

export interface OrderCtx {
  db: Db;
  broker: BrokerPort;
  sw: SwitchState;
  clock: Clock;
  sleep?: (ms: number) => Promise<void>;
}

export class EntriesDisabledError extends Error {
  constructor(message = "ENTRIES_DISABLED: the entries switch is off") {
    super(message);
    this.name = "EntriesDisabledError";
  }
}

export class WritesFrozenError extends Error {
  constructor(message = "WRITES_FROZEN: ORDERS_DISABLED freezes every broker write") {
    super(message);
    this.name = "WritesFrozenError";
  }
}

function enforce(ctx: OrderCtx, kind: "entry" | "write"): void {
  if (!ctx.sw.writesAllowed || ctx.sw.frozen) throw new WritesFrozenError();
  if (kind === "entry" && !ctx.sw.entriesEnabled) throw new EntriesDisabledError();
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const LOOKUP_DELAY_MS = 250;
const INTENT_RECOVERY_AGE_MS = 60_000;

export type BrokerErrorKind = "duplicate" | "rejected" | "ambiguous";

function statusOf(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const direct = (err as { status?: unknown }).status;
  if (typeof direct === "number") return direct;
  const viaResponse = (err as { response?: { status?: unknown } }).response?.status;
  return typeof viaResponse === "number" ? viaResponse : undefined;
}

/** duplicate: the client order id was already used; rejected: a definite 4xx; ambiguous: timeout, network, 5xx, 408, 429. */
export function classifyBrokerError(err: unknown): BrokerErrorKind {
  const status = statusOf(err);
  const msg = err instanceof Error ? err.message : String(err);
  if ((status === 422 || status === 409 || status === 400) && /client[_ ]?order[_ ]?id/i.test(msg) && /(unique|already|duplicate|exist)/i.test(msg)) {
    return "duplicate";
  }
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) return "rejected";
  return "ambiguous";
}

type OrderStatus = "intent" | "submitted" | "partially_filled" | "filled" | "canceled" | "expired" | "rejected";

function ourStatus(alpacaStatus: string): OrderStatus {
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

const price2 = (p: string) => new Decimal(p).toFixed(2);

async function adoptOrder(db: Db, orderRowId: string, bo: BrokerOrder, now: Date): Promise<OrderStatus> {
  const status = ourStatus(bo.status);
  await db
    .update(orders)
    .set({
      alpacaOrderId: bo.id,
      alpacaStatus: bo.status,
      status,
      submittedAt: bo.submittedAt ?? now,
      filledQty: bo.filledQty,
      filledAvgPrice: bo.filledAvgPrice,
      raw: bo.raw,
    })
    .where(eq(orders.id, orderRowId));
  return status;
}

export type PlaceStatus = "already_placed" | "submitted" | "adopted" | "rejected" | "intent_pending";
export interface PlaceResult {
  status: PlaceStatus;
  tradeId: string;
  orderId: string | null;
}

type Side = "buy" | "sell";

interface SubmitJob {
  orderRowId: string;
  tradeId: string;
  signalId: string | null;
  side: Side;
  request: SubmitOrderRequest;
  /** Existing gate results, merged with the broker error on a definite rejection (entries). */
  gateResults?: Record<string, unknown>;
}

async function finishRejected(ctx: OrderCtx, job: SubmitJob, reason: string): Promise<void> {
  await ctx.db.update(orders).set({ status: "rejected", alpacaStatus: "rejected" }).where(eq(orders.id, job.orderRowId));
  if (job.side === "buy") {
    await ctx.db
      .update(trades)
      .set({ status: "failed_entry", gateResults: { ...(job.gateResults ?? {}), broker_error: reason } })
      .where(eq(trades.id, job.tradeId));
    if (job.signalId) await ctx.db.update(signals).set({ status: "consumed" }).where(eq(signals.id, job.signalId));
  } else {
    await ctx.db.update(trades).set({ status: "open" }).where(eq(trades.id, job.tradeId));
  }
}

async function finishAccepted(ctx: OrderCtx, job: SubmitJob, bo: BrokerOrder): Promise<PlaceStatus | "rejected_by_status"> {
  const status = await adoptOrder(ctx.db, job.orderRowId, bo, ctx.clock.now());
  if (status === "rejected") {
    await finishRejected(ctx, job, "broker_status_rejected");
    return "rejected_by_status";
  }
  if (job.side === "buy" && job.signalId) {
    await ctx.db.update(signals).set({ status: "consumed" }).where(eq(signals.id, job.signalId));
  }
  return "submitted";
}

/** Sends the already-committed intent. Never re-sends after an ambiguous failure without a lookup first. */
async function submitAndRecord(ctx: OrderCtx, job: SubmitJob): Promise<PlaceResult> {
  const base = { tradeId: job.tradeId, orderId: job.orderRowId };
  let accepted: BrokerOrder | null = null;
  let failure: unknown = null;
  try {
    accepted = await ctx.broker.submitOrder(job.request);
  } catch (err) {
    failure = err;
  }
  if (accepted) {
    const r = await finishAccepted(ctx, job, accepted);
    return { ...base, status: r === "rejected_by_status" ? "rejected" : "submitted" };
  }

  const name = failure instanceof Error ? failure.name : "";
  if (name === "OrdersDisabledError" || name === "PaperGuardError") throw failure; // the intent row stays for recovery

  const kind = classifyBrokerError(failure);
  if (kind === "rejected") {
    await finishRejected(ctx, job, safeErrorText(failure));
    return { ...base, status: "rejected" };
  }

  // duplicate or ambiguous: the order may exist at the broker. Look it up by client order id.
  await (ctx.sleep ?? defaultSleep)(LOOKUP_DELAY_MS);
  let found: BrokerOrder | null = null;
  try {
    found = await ctx.broker.getOrderByClientId(job.request.clientOrderId);
  } catch {
    found = null;
  }
  if (found) {
    const r = await finishAccepted(ctx, job, found);
    return { ...base, status: r === "rejected_by_status" ? "rejected" : "adopted" };
  }
  return { ...base, status: "intent_pending" };
}

export interface PlaceEntryArgs {
  signalId: string;
  newsItemId: string;
  alpacaNewsId: number;
  symbol: string;
  qty: number;
  limitPrice: string;
  riskDecisionId: string;
  ruleVersionId: string;
  headline: string;
  url: string | null;
  source: string | null;
  rationale: string;
  scoreComponents: Record<string, unknown>;
  gateResults: Record<string, unknown>;
  /** Company risk data stored on the trade (spec 12.1/12.2). The stop itself is set from the fill price at sync. */
  risk?: { atr: string | null; qualityScore: string; sector: string; profile: unknown };
}

export async function placeEntry(ctx: OrderCtx, args: PlaceEntryArgs): Promise<PlaceResult> {
  enforce(ctx, "entry");
  const symbol = args.symbol.toUpperCase();
  if (!Number.isInteger(args.qty) || args.qty < 1) throw new Error("PLACE_ENTRY: qty must be a whole number of at least 1");
  if (args.rationale.trim() === "") throw new Error("PLACE_ENTRY: a written rationale is required");
  const clientOrderId = entryClientOrderId(args.alpacaNewsId, symbol);
  const limitPrice = price2(args.limitPrice);

  const written = await ctx.db.transaction(async (tx) => {
    const [trade] = await tx
      .insert(trades)
      .values({
        signalId: args.signalId,
        newsItemId: args.newsItemId,
        symbol,
        status: "pending_entry",
        qtyOpen: 0,
        rationale: args.rationale,
        headline: args.headline,
        url: args.url,
        source: args.source,
        scoreComponents: args.scoreComponents,
        gateResults: args.gateResults,
        ruleVersionId: args.ruleVersionId,
        ...(args.risk
          ? { atr: args.risk.atr, qualityScore: args.risk.qualityScore, sector: args.risk.sector, riskProfile: args.risk.profile as never }
          : {}),
      })
      .onConflictDoNothing({ target: trades.signalId })
      .returning({ id: trades.id });
    if (!trade) {
      const [existing] = await tx.select({ id: trades.id }).from(trades).where(eq(trades.signalId, args.signalId)).limit(1);
      const [ord] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.clientOrderId, clientOrderId)).limit(1);
      return { created: false as const, tradeId: existing.id, orderId: ord?.id ?? null };
    }
    const [ord] = await tx
      .insert(orders)
      .values({
        clientOrderId,
        tradeId: trade.id,
        signalId: args.signalId,
        newsItemId: args.newsItemId,
        side: "buy",
        type: "limit",
        tif: "day",
        qty: args.qty,
        limitPrice,
        status: "intent",
        riskDecisionId: args.riskDecisionId,
        ruleVersionId: args.ruleVersionId,
      })
      .onConflictDoNothing({ target: orders.clientOrderId })
      .returning({ id: orders.id });
    if (!ord) throw new Error("PLACE_ENTRY: client order id already exists for another trade");
    await tx.update(signals).set({ status: "approved" }).where(eq(signals.id, args.signalId));
    return { created: true as const, tradeId: trade.id, orderId: ord.id };
  });

  if (!written.created) return { status: "already_placed", tradeId: written.tradeId, orderId: written.orderId };
  return submitAndRecord(ctx, {
    orderRowId: written.orderId,
    tradeId: written.tradeId,
    signalId: args.signalId,
    side: "buy",
    gateResults: args.gateResults,
    request: { clientOrderId, symbol, side: "buy", type: "limit", qty: args.qty, limitPrice, timeInForce: "day" },
  });
}

export interface PlaceExitArgs {
  tradeId: string;
  reason: ExitReason;
  qty: number;
  riskDecisionId?: string | null;
}

export async function placeExit(ctx: OrderCtx, args: PlaceExitArgs): Promise<PlaceResult> {
  enforce(ctx, "write");
  const [row] = await ctx.db
    .select({ trade: trades, alpacaNewsId: newsItems.alpacaNewsId })
    .from(trades)
    .innerJoin(newsItems, eq(trades.newsItemId, newsItems.id))
    .where(eq(trades.id, args.tradeId))
    .limit(1);
  if (!row) throw new Error("PLACE_EXIT: trade not found");
  const { trade, alpacaNewsId } = row;
  if (!Number.isInteger(args.qty) || args.qty < 1 || args.qty > trade.qtyOpen) {
    throw new Error("PLACE_EXIT: qty must be a whole number between 1 and the trade's open quantity");
  }

  const written = await ctx.db.transaction(async (tx) => {
    const sells = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tradeId, trade.id), eq(orders.side, "sell")));
    const attempt = sells.length + 1;
    const clientOrderId = exitClientOrderId(alpacaNewsId, trade.symbol, args.reason, attempt);
    const [ord] = await tx
      .insert(orders)
      .values({
        clientOrderId,
        tradeId: trade.id,
        signalId: trade.signalId,
        newsItemId: trade.newsItemId,
        side: "sell",
        type: "market",
        tif: "day",
        qty: args.qty,
        status: "intent",
        riskDecisionId: args.riskDecisionId ?? null,
        ruleVersionId: trade.ruleVersionId,
      })
      .onConflictDoNothing({ target: orders.clientOrderId })
      .returning({ id: orders.id });
    if (!ord) return { created: false as const, clientOrderId, orderId: null };
    await tx.update(trades).set({ status: "pending_exit", exitReason: args.reason }).where(eq(trades.id, trade.id));
    return { created: true as const, clientOrderId, orderId: ord.id };
  });

  if (!written.created) return { status: "already_placed", tradeId: trade.id, orderId: null };
  return submitAndRecord(ctx, {
    orderRowId: written.orderId,
    tradeId: trade.id,
    signalId: trade.signalId,
    side: "sell",
    request: { clientOrderId: written.clientOrderId, symbol: trade.symbol, side: "sell", type: "market", qty: args.qty, timeInForce: "day" },
  });
}

/** Cancels a working order. An order that is already terminal is not an error. */
export async function cancelWorkingOrder(ctx: OrderCtx, args: { alpacaOrderId: string }): Promise<{ canceled: boolean }> {
  enforce(ctx, "write");
  try {
    await ctx.broker.cancelOrder(args.alpacaOrderId);
    return { canceled: true };
  } catch (err) {
    const status = statusOf(err);
    if (status === 404 || status === 422) return { canceled: false };
    throw err;
  }
}

export interface RecoveryStats {
  examined: number;
  adopted: number;
  resubmitted: number;
  abandoned: number;
  still_pending: number;
  errors: number;
}

/** Resolves orders stuck in `intent` for more than 60 seconds (a crash or an ambiguous failure last tick). */
export async function recoverIntents(ctx: OrderCtx): Promise<RecoveryStats> {
  enforce(ctx, "write");
  const now = ctx.clock.now();
  const cutoff = new Date(now.getTime() - INTENT_RECOVERY_AGE_MS);
  const stats: RecoveryStats = { examined: 0, adopted: 0, resubmitted: 0, abandoned: 0, still_pending: 0, errors: 0 };
  const rows = await ctx.db
    .select({ order: orders, trade: trades, signal: signals })
    .from(orders)
    .innerJoin(trades, eq(orders.tradeId, trades.id))
    .leftJoin(signals, eq(orders.signalId, signals.id))
    .where(and(eq(orders.status, "intent"), lt(orders.createdAt, cutoff)))
    .orderBy(asc(orders.createdAt))
    .limit(25);

  for (const { order, trade, signal } of rows) {
    stats.examined += 1;
    const side: Side = order.side === "sell" ? "sell" : "buy";
    const job: SubmitJob = {
      orderRowId: order.id,
      tradeId: trade.id,
      signalId: order.signalId,
      side,
      gateResults: (trade.gateResults as Record<string, unknown> | null) ?? {},
      request: {
        clientOrderId: order.clientOrderId,
        symbol: trade.symbol,
        side,
        type: side === "buy" ? "limit" : "market",
        qty: order.qty ?? 0,
        ...(side === "buy" && order.limitPrice ? { limitPrice: price2(order.limitPrice) } : {}),
        timeInForce: "day",
      },
    };
    try {
      const found = await ctx.broker.getOrderByClientId(order.clientOrderId);
      if (found) {
        await finishAccepted(ctx, job, found);
        stats.adopted += 1;
        continue;
      }
      const clock = await ctx.broker.getClock();
      const valid =
        job.request.qty >= 1 &&
        clock.isOpen &&
        (side === "buy"
          ? ctx.sw.entriesEnabled && trade.status === "pending_entry" && !!signal?.expiresAt && signal.expiresAt.getTime() > now.getTime()
          : trade.status === "pending_exit");
      if (valid) {
        const r = await submitAndRecord(ctx, job);
        if (r.status === "intent_pending") stats.still_pending += 1;
        else stats.resubmitted += 1;
      } else {
        await finishRejected(ctx, job, "intent_abandoned");
        stats.abandoned += 1;
      }
    } catch {
      stats.errors += 1;
    }
  }
  return stats;
}
