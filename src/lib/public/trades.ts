import { asc, desc, eq, gt, and, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { fills, judgements, newsItems, orders, riskDecisions, ruleVersions, signals, trades } from "@/db/tables";
import type { Session } from "@/lib/calendar/sessions";
import { flattenConfig, pickScalar } from "@/lib/dash/book";
import { HOLD_DAYS_TOTAL, dayOfHold } from "@/lib/reports/facts";
import { etDateOf, safeHttpUrl } from "@/lib/public/format";

// Whitelisted view-models for the public trade pages (DASH-02, D-04, D-16, D-17). Every field is assigned explicitly,
// never spread from a row. Raw jsonb, Alpaca ids, usage ids, email data and internal uuids (other than the one the
// caller already holds) are never selected.

export type TradesDb = Pick<ReturnType<typeof getDb>, "select" | "execute">;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isTradeId = (s: string): boolean => s.length === 36 && UUID_RE.test(s);

export const TRACE_SNAPSHOT_CHARS = 3000;

const STATUS_LABELS: Record<string, string> = {
  pending_entry: "Order working",
  open: "Open",
  pending_exit: "Closing",
  closed: "Closed",
  failed_entry: "Not filled",
};
export const statusLabel = (status: string): string => STATUS_LABELS[status] ?? "Unknown";

export interface GateCheck {
  name: string;
  passed: boolean | null;
  value: string;
  limit: string;
  note: string;
}

const scalar = (v: unknown, max: number): string => {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" || typeof v === "boolean") return String(v).slice(0, max);
  return "";
};

/** Defensive: an array, or an object with a checks array; anything else yields []. */
export function parseGateChecks(value: unknown): GateCheck[] {
  const arr = Array.isArray(value) ? value : value && typeof value === "object" && Array.isArray((value as { checks?: unknown }).checks) ? (value as { checks: unknown[] }).checks : null;
  if (!arr) return [];
  const out: GateCheck[] = [];
  for (const e of arr) {
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    const o = e as Record<string, unknown>;
    const p = "pass" in o ? o.pass : o.passed;
    out.push({ name: scalar(o.name, 80), passed: typeof p === "boolean" ? p : null, value: scalar(o.value, 80), limit: scalar(o.limit, 80), note: scalar(o.note, 160) });
  }
  return out.slice(0, 40);
}

export interface TraceView {
  trade: {
    symbol: string;
    statusKey: string;
    statusLabel: string;
    qty: string | null;
    entryAt: Date | null;
    avgEntry: string | null;
    exitByDate: string | null;
    plannedExitDate: string | null;
    exitAt: Date | null;
    avgExit: string | null;
    exitReason: string | null;
    realizedPnl: string | null;
    realizedPnlPct: string | null;
    breach: boolean;
    rationale: string;
    dayK: number | null;
    dayN: number | null;
  };
  news: {
    headline: string;
    summary: string | null;
    source: string | null;
    author: string | null;
    publishedAt: Date;
    url: string | null;
    snapshot: string | null;
    snapshotTruncated: boolean;
  };
  judgement: {
    decision: string;
    conviction: string | null;
    catalystType: string | null;
    evidenceQuote: string | null;
    reason: string | null;
    model: string;
    promptVersion: string;
  } | null;
  signal: { conviction: string | null; trustMultiplier: string | null; score: string | null; threshold: string | null; extras: Array<{ key: string; value: string }> } | null;
  gates: GateCheck[];
  rule: { version: number; effectiveFrom: Date; config: Array<{ key: string; value: string }> } | null;
  orders: Array<{
    orderRef: string;
    side: string;
    type: string;
    tif: string;
    qty: number | null;
    limitPrice: string | null;
    status: string;
    filledQty: string | null;
    filledAvgPrice: string | null;
    submittedAt: Date | null;
    fills: Array<{ time: Date | null; qty: string; price: string }>;
  }>;
  riskProfile: Array<{ key: string; value: string }>;
  stopHistory: Array<{ at: string | null; from: string | null; to: string | null; reason: string | null }>;
}

function scalarEntries(o: unknown, skipId = true, cap = 30): Array<{ key: string; value: string }> {
  if (!o || typeof o !== "object" || Array.isArray(o)) return [];
  const out: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (skipId && /(^|_)id$/i.test(k)) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out.push({ key: k, value: String(v).slice(0, 80) });
    if (out.length >= cap) break;
  }
  return out;
}

export async function loadTradeTrace(
  deps: { db: TradesDb; sessions: readonly Session[] | null; now: Date },
  id: string,
  opts: { includeTestRows?: boolean } = {},
): Promise<TraceView | null> {
  const { db, sessions, now } = deps;
  const rows = await db
    .select({
      t: {
        symbol: trades.symbol,
        status: trades.status,
        qtyOpen: trades.qtyOpen,
        entryAt: trades.entryAt,
        avgEntry: trades.avgEntry,
        exitByDate: trades.exitByDate,
        plannedExitDate: trades.plannedExitDate,
        exitAt: trades.exitAt,
        avgExit: trades.avgExit,
        exitReason: trades.exitReason,
        realizedPnl: trades.realizedPnl,
        realizedPnlPct: trades.realizedPnlPct,
        breach: trades.breach,
        rationale: trades.rationale,
        scoreComponents: trades.scoreComponents,
        gateResults: trades.gateResults,
        ruleVersionId: trades.ruleVersionId,
        signalId: trades.signalId,
        headline: trades.headline,
        url: trades.url,
        source: trades.source,
      },
      n: {
        alpacaNewsId: newsItems.alpacaNewsId,
        headline: newsItems.headline,
        summary: newsItems.summary,
        source: newsItems.source,
        author: newsItems.author,
        publishedAt: newsItems.publishedAt,
        url: newsItems.url,
        snapshot: newsItems.contentSnapshot,
      },
      entryQty: sql<string | null>`(select nullif(sum(o.filled_qty), 0)::text from orders o where o.trade_id = ${trades.id} and o.side = 'buy')`,
    })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .where(eq(trades.id, id))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  if (!opts.includeTestRows && r.n.alpacaNewsId <= 0) return null;

  const sig = (
    await db
      .select({
        conviction: signals.conviction,
        trust: signals.trustMultiplierUsed,
        score: signals.score,
        threshold: signals.thresholdUsed,
        j: {
          decision: judgements.decision,
          conviction: judgements.conviction,
          catalystType: judgements.catalystType,
          evidenceQuote: judgements.evidenceQuote,
          reason: judgements.reason,
          model: judgements.model,
          promptVersion: judgements.promptVersion,
        },
      })
      .from(signals)
      .innerJoin(judgements, eq(judgements.id, signals.judgementId))
      .where(eq(signals.id, r.t.signalId))
      .limit(1)
  )[0];

  const rv = r.t.ruleVersionId
    ? (await db.select({ version: ruleVersions.version, effectiveFrom: ruleVersions.effectiveFrom, config: ruleVersions.config }).from(ruleVersions).where(eq(ruleVersions.id, r.t.ruleVersionId)).limit(1))[0]
    : undefined;

  const orderRows = await db
    .select({
      id: orders.id,
      ref: orders.clientOrderId,
      side: orders.side,
      type: orders.type,
      tif: orders.tif,
      qty: orders.qty,
      limitPrice: orders.limitPrice,
      status: orders.status,
      filledQty: orders.filledQty,
      filledAvgPrice: orders.filledAvgPrice,
      submittedAt: orders.submittedAt,
      riskDecisionId: orders.riskDecisionId,
    })
    .from(orders)
    .where(eq(orders.tradeId, id))
    .orderBy(asc(orders.createdAt))
    .limit(20);

  const orderViews: TraceView["orders"] = [];
  for (const o of orderRows) {
    const f = await db
      .select({ time: fills.transactionTime, qty: fills.qty, price: fills.price })
      .from(fills)
      .where(eq(fills.orderId, o.id))
      .orderBy(asc(fills.transactionTime))
      .limit(50);
    orderViews.push({
      orderRef: o.ref,
      side: o.side,
      type: o.type,
      tif: o.tif,
      qty: o.qty,
      limitPrice: o.limitPrice,
      status: o.status,
      filledQty: o.filledQty,
      filledAvgPrice: o.filledAvgPrice,
      submittedAt: o.submittedAt,
      fills: f.map((x) => ({ time: x.time, qty: x.qty, price: x.price })),
    });
  }

  let gates = parseGateChecks(r.t.gateResults);
  if (gates.length === 0) {
    const entry = orderRows.find((o) => o.side === "buy" && o.riskDecisionId);
    if (entry?.riskDecisionId) {
      const rd = (await db.select({ checks: riskDecisions.checks }).from(riskDecisions).where(eq(riskDecisions.id, entry.riskDecisionId)).limit(1))[0];
      gates = parseGateChecks(rd?.checks);
    }
  }

  // Optional columns and tables from the risk slice: absent means an empty list.
  let riskProfile: Array<{ key: string; value: string }> = [];
  try {
    const res = (await db.execute(sql`select to_jsonb(t) -> 'risk_profile' as rp from trades t where t.id = ${id}`)) as unknown as { rows: Array<{ rp: unknown }> };
    riskProfile = scalarEntries(res.rows[0]?.rp, true, 30);
  } catch {
    riskProfile = [];
  }
  let stopHistory: TraceView["stopHistory"] = [];
  try {
    const res = (await db.execute(sql`select to_jsonb(s) as j from stop_history s where s.trade_id = ${id} order by s.created_at asc limit 50`)) as unknown as {
      rows: Array<{ j: Record<string, unknown> }>;
    };
    stopHistory = res.rows.map((x) => ({
      at: pickScalar(x.j, ["created_at", "changed_at", "at", "ts"]),
      from: pickScalar(x.j, ["old_stop", "from_stop", "previous_stop", "stop_from"]),
      to: pickScalar(x.j, ["new_stop", "to_stop", "stop_price", "stop"]),
      reason: pickScalar(x.j, ["reason", "kind", "change"]),
    }));
  } catch {
    stopHistory = [];
  }

  const entryDate = r.t.entryAt ? etDateOf(r.t.entryAt) : null;
  const holding = r.t.status === "open" || r.t.status === "pending_exit";
  const dayK = holding && sessions && entryDate ? dayOfHold(sessions, entryDate, etDateOf(now)) : null;
  const snapRaw = r.n.snapshot;
  const qty = r.entryQty ?? (r.t.qtyOpen > 0 ? String(r.t.qtyOpen) : null);

  return {
    trade: {
      symbol: r.t.symbol,
      statusKey: r.t.status,
      statusLabel: statusLabel(r.t.status),
      qty,
      entryAt: r.t.entryAt,
      avgEntry: r.t.avgEntry,
      exitByDate: r.t.exitByDate,
      plannedExitDate: r.t.plannedExitDate,
      exitAt: r.t.exitAt,
      avgExit: r.t.avgExit,
      exitReason: r.t.exitReason,
      realizedPnl: r.t.realizedPnl,
      realizedPnlPct: r.t.realizedPnlPct,
      breach: r.t.breach,
      rationale: r.t.rationale,
      dayK,
      dayN: dayK === null ? null : HOLD_DAYS_TOTAL,
    },
    news: {
      headline: r.t.headline ?? r.n.headline,
      summary: r.n.summary,
      source: r.t.source ?? r.n.source,
      author: r.n.author,
      publishedAt: r.n.publishedAt,
      url: safeHttpUrl(r.t.url ?? r.n.url),
      snapshot: snapRaw ? snapRaw.slice(0, TRACE_SNAPSHOT_CHARS) : null,
      snapshotTruncated: !!snapRaw && snapRaw.length > TRACE_SNAPSHOT_CHARS,
    },
    judgement: sig
      ? {
          decision: sig.j.decision,
          conviction: sig.j.conviction,
          catalystType: sig.j.catalystType,
          evidenceQuote: sig.j.evidenceQuote,
          reason: sig.j.reason,
          model: sig.j.model,
          promptVersion: sig.j.promptVersion,
        }
      : null,
    signal: sig
      ? {
          conviction: sig.conviction,
          trustMultiplier: sig.trust,
          score: sig.score,
          threshold: sig.threshold,
          extras: scalarEntries(r.t.scoreComponents).filter((e) => !["conviction", "trust_multiplier", "score", "threshold", "model", "prompt_version"].includes(e.key)),
        }
      : null,
    gates,
    rule: rv ? { version: rv.version, effectiveFrom: rv.effectiveFrom, config: flattenConfig(rv.config) } : null,
    orders: orderViews,
    riskProfile,
    stopHistory,
  };
}

export interface TradeListRow {
  tradeId: string;
  symbol: string;
  statusKey: string;
  statusLabel: string;
  headline: string | null;
  catalyst: string | null;
  source: string | null;
  entryAt: Date | null;
  qty: string | null;
  avgEntry: string | null;
  exitByDate: string | null;
  exitReason: string | null;
  realizedPnl: string | null;
  realizedPnlPct: string | null;
  hasLink: boolean;
}

export async function loadTradeList(deps: { db: TradesDb }, opts: { limit?: number; includeTestRows?: boolean } = {}): Promise<TradeListRow[]> {
  const rows = await deps.db
    .select({
      id: trades.id,
      symbol: trades.symbol,
      status: trades.status,
      headline: sql<string | null>`coalesce(${trades.headline}, ${newsItems.headline})`,
      url: sql<string | null>`coalesce(${trades.url}, ${newsItems.url})`,
      source: sql<string | null>`coalesce(${trades.source}, ${newsItems.source})`,
      catalyst: judgements.catalystType,
      entryAt: trades.entryAt,
      qty: sql<string | null>`(select nullif(sum(o.filled_qty), 0)::text from orders o where o.trade_id = ${trades.id} and o.side = 'buy')`,
      avgEntry: trades.avgEntry,
      exitByDate: trades.exitByDate,
      exitReason: trades.exitReason,
      realizedPnl: trades.realizedPnl,
      realizedPnlPct: trades.realizedPnlPct,
    })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .leftJoin(signals, eq(signals.id, trades.signalId))
    .leftJoin(judgements, eq(judgements.id, signals.judgementId))
    .where(opts.includeTestRows ? undefined : and(gt(newsItems.alpacaNewsId, 0)))
    .orderBy(desc(trades.createdAt))
    .limit(Math.min(opts.limit ?? 200, 200));
  return rows.map((r) => ({
    tradeId: r.id,
    symbol: r.symbol,
    statusKey: r.status,
    statusLabel: statusLabel(r.status),
    headline: r.headline,
    catalyst: r.catalyst,
    source: r.source,
    entryAt: r.entryAt,
    qty: r.qty,
    avgEntry: r.avgEntry,
    exitByDate: r.exitByDate,
    exitReason: r.exitReason,
    realizedPnl: r.realizedPnl,
    realizedPnlPct: r.realizedPnlPct,
    hasLink: safeHttpUrl(r.url) !== null,
  }));
}
