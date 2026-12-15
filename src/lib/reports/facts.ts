import { TZDate } from "@date-fns/tz";
import Decimal from "decimal.js";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { getDb } from "@/db/client";
import { judgements, newsItems, ruleVersions, signals, trades } from "@/db/tables";
import { EXCHANGE_TZ, type Session } from "@/lib/calendar/sessions";
import { MAX_HOLD_SESSIONS } from "@/lib/calendar/exitBy";
import type { AccountReader, AccountSnapshot } from "@/lib/public/account";
import { etDateOf, safeHttpUrl } from "@/lib/public/format";

// Report facts (RPT-02, D-01, D-12, D-13, D-14). Everything a report says comes from this validated pack,
// built from database rows and one read-only Alpaca account read. Money is Decimal on strings (D-05).
// A failed account read never blocks the report: the pack says degraded account instead (D-14).

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const STARTING_NAV = "100000";
export const HOLD_DAYS_TOTAL = MAX_HOLD_SESSIONS;
export const LINE_CAP = { bought: 25, sold: 25, earlier: 10 } as const;
export const RATIONALE_MAX_CHARS = 400;
const ACCOUNT_READ_TIMEOUT_MS = 15_000;

export type ReportDb = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "execute">;

// ---- Schema -----------------------------------------------------------------------------------------------

const str = z.string();
const strN = z.string().nullable();

export const TradeLineSchema = z.object({
  tradeId: str,
  symbol: str,
  status: str,
  headline: strN,
  newsUrl: strN,
  source: strN,
  rationale: str,
  conviction: strN,
  qty: strN,
  entryPrice: strN,
  entryAt: strN,
  exitPrice: strN,
  exitAt: strN,
  exitReason: strN,
  pnl: strN,
  pnlPct: strN,
  breach: z.boolean(),
});

export const OpenLineSchema = TradeLineSchema.extend({
  dayK: z.number().int().nonnegative(),
  dayN: z.number().int().positive(),
  plannedExitDate: strN,
  exitByDate: strN,
  marketValue: strN,
  unrealizedPnl: strN,
  unrealizedPct: strN,
});

export const ReportFactsSchema = z.object({
  schemaVersion: z.literal(1),
  sessionDate: str,
  previousSessionDate: strN,
  windowStart: str,
  windowEnd: str,
  generatedAt: str,
  buildMode: z.enum(["scheduled", "script"]),
  degraded: z.array(str),
  account: z
    .object({
      equity: str,
      cash: str,
      startingNav: str,
      pnlVsStart: str,
      returnPct: str,
      openPositions: z.number().int().nonnegative(),
      asOf: str,
    })
    .nullable(),
  bought: z.array(TradeLineSchema),
  sold: z.array(TradeLineSchema),
  open: z.array(OpenLineSchema),
  earlier: z.array(TradeLineSchema),
  closedTotals: z.object({
    completedTrades: z.number().int().nonnegative(),
    wins: z.number().int().nonnegative(),
    realizedPnlTotal: str,
  }),
  ruleChanges: z.array(
    z.object({
      version: z.number().int(),
      effectiveFrom: str,
      createdBy: str,
      changedKeys: z.array(str),
    }),
  ),
  activity: z.object({
    articlesStored: z.number().int().nonnegative(),
    judgements: z.number().int().nonnegative(),
    buyJudgements: z.number().int().nonnegative(),
    signalsQueued: z.number().int().nonnegative(),
  }),
  truncated: z.object({
    bought: z.number().int().nonnegative(),
    sold: z.number().int().nonnegative(),
    earlier: z.number().int().nonnegative(),
  }),
});

export type TradeLine = z.infer<typeof TradeLineSchema>;
export type OpenLine = z.infer<typeof OpenLineSchema>;
export type ReportFacts = z.infer<typeof ReportFactsSchema>;
export type RuleChangeLine = ReportFacts["ruleChanges"][number];

// ---- Pure helpers -----------------------------------------------------------------------------------------

/** Sessions from the entry date through onDate inclusive (ISO string comparison); 0 when onDate precedes entryDate. */
export function dayOfHold(sessions: readonly Session[], entryDate: string, onDate: string): number {
  if (onDate < entryDate) return 0;
  return sessions.filter((s) => s.date >= entryDate && s.date <= onDate).length;
}

/** The previous session's open; with no earlier session in the list, midnight ET at the start of sessionDate. */
export function windowStartFor(sessions: readonly Session[], sessionDate: string): Date {
  const prev = previousSession(sessions, sessionDate);
  if (prev) return prev.openUtc;
  const [y, m, d] = sessionDate.split("-").map(Number);
  return new Date(new TZDate(y, m - 1, d, 0, 0, 0, EXCHANGE_TZ).getTime());
}

function previousSession(sessions: readonly Session[], sessionDate: string): Session | undefined {
  let prev: Session | undefined;
  for (const s of sessions) if (s.date < sessionDate && (!prev || s.date > prev.date)) prev = s;
  return prev;
}

/** Cuts text to max characters, the last one an ellipsis. */
export function cutText(text: string, max: number = RATIONALE_MAX_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function capLines<T>(lines: readonly T[], cap: number): { kept: T[]; omitted: number } {
  return { kept: lines.slice(0, cap), omitted: Math.max(0, lines.length - cap) };
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const dec = (v: string | null | undefined, dp: number): string | null => {
  if (v === null || v === undefined || v === "") return null;
  const d = new D(v);
  return d.isFinite() ? d.toFixed(dp) : null;
};

/** The joined row shape both the page and the report read: a trade, its news item and its signal. */
export interface TradeRow {
  id: string;
  symbol: string;
  status: string;
  headline: string | null;
  url: string | null;
  source: string | null;
  rationale: string;
  conviction: string | null;
  qty: string | number | null;
  avgEntry: string | null;
  entryAt: Date | null;
  avgExit: string | null;
  exitAt: Date | null;
  exitReason: string | null;
  realizedPnl: string | null;
  realizedPnlPct: string | null;
  breach: boolean;
  qtyOpen: number;
  plannedExitDate: string | null;
  exitByDate: string | null;
}

export function mapTradeLine(r: TradeRow): TradeLine {
  const qtyD = r.qty === null || r.qty === undefined ? null : new D(r.qty);
  return {
    tradeId: r.id,
    symbol: r.symbol,
    status: r.status,
    headline: r.headline,
    newsUrl: safeHttpUrl(r.url),
    source: r.source,
    rationale: cutText(r.rationale),
    conviction: r.conviction === null ? null : (dec(r.conviction, 3) ?? r.conviction),
    qty: qtyD && qtyD.isFinite() && qtyD.gt(0) ? qtyD.toFixed() : null,
    entryPrice: dec(r.avgEntry, 2),
    entryAt: iso(r.entryAt),
    exitPrice: dec(r.avgExit, 2),
    exitAt: iso(r.exitAt),
    exitReason: r.exitReason,
    pnl: dec(r.realizedPnl, 2),
    pnlPct: dec(r.realizedPnlPct, 6),
    breach: r.breach,
  };
}

export interface OpenMapCtx {
  sessions: readonly Session[];
  sessionDate: string;
  /** The broker position for the trade's symbol, when the account read worked and holds it. */
  position: { qty: string; marketValue: string } | null;
}

export function mapOpenLine(r: TradeRow, ctx: OpenMapCtx): OpenLine {
  const qty = r.qtyOpen > 0 ? new D(r.qtyOpen) : r.qty !== null && r.qty !== undefined ? new D(r.qty) : new D(0);
  const base = mapTradeLine({ ...r, qty: qty.gt(0) ? qty.toFixed() : null });
  let marketValue: string | null = null;
  let unrealizedPnl: string | null = null;
  let unrealizedPct: string | null = null;
  const pos = ctx.position;
  if (pos && qty.gt(0)) {
    const posQty = new D(pos.qty);
    const posMv = new D(pos.marketValue);
    if (posQty.isFinite() && posQty.gt(0) && posMv.isFinite()) {
      // The whole position when it is this trade alone, otherwise this trade's share of it.
      const mv = posQty.eq(qty) ? posMv : posMv.mul(qty).div(posQty);
      marketValue = mv.toFixed(2);
      if (r.avgEntry !== null && new D(r.avgEntry).isFinite()) {
        const cost = qty.mul(new D(r.avgEntry));
        const pnl = mv.minus(cost);
        unrealizedPnl = pnl.toFixed(2);
        unrealizedPct = cost.gt(0) ? pnl.div(cost).toFixed(6) : null;
      }
    }
  }
  const entryDate = r.entryAt ? etDateOf(r.entryAt) : ctx.sessionDate;
  return {
    ...base,
    dayK: dayOfHold(ctx.sessions, entryDate, ctx.sessionDate),
    dayN: HOLD_DAYS_TOTAL,
    plannedExitDate: r.plannedExitDate,
    exitByDate: r.exitByDate,
    marketValue,
    unrealizedPnl,
    unrealizedPct,
  };
}

export interface RuleVersionRow {
  version: number;
  effectiveFrom: Date;
  createdBy: string;
  sourceEmailId: string | null;
  diff: unknown;
}

/** Only rule versions that came from an email; changedKeys only when the diff is an object. No address is ever kept. */
export function mapRuleChanges(rows: readonly RuleVersionRow[]): RuleChangeLine[] {
  return rows
    .filter((r) => r.sourceEmailId !== null && r.sourceEmailId !== "")
    .map((r) => {
      const keys =
        r.diff !== null && typeof r.diff === "object" && !Array.isArray(r.diff)
          ? Object.keys(r.diff as Record<string, unknown>)
              .sort()
              .slice(0, 20)
              .map((k) => k.slice(0, 60))
          : [];
      return {
        version: r.version,
        effectiveFrom: r.effectiveFrom.toISOString(),
        createdBy: r.createdBy.includes("@") ? "email rule change" : r.createdBy.slice(0, 60),
        changedKeys: keys,
      };
    });
}

// ---- Database reads ---------------------------------------------------------------------------------------

export interface FactsDeps {
  db: ReportDb;
  reader: AccountReader;
  sessions: readonly Session[];
  now: Date;
}

export interface FactsOpts {
  sessionDate: string;
  buildMode: "scheduled" | "script";
  includeTestRows?: boolean;
}

const BOUGHT_STATUSES = ["open", "pending_exit", "closed"];
const OPEN_STATUSES = ["open", "pending_exit"];

// Entry quantity: the filled quantity of the buy orders (qty_open is zero once the trade is closed).
const entryQtySql = sql<string | null>`(select nullif(sum(o.filled_qty), 0)::text from orders o where o.trade_id = ${trades.id} and o.side = 'buy')`;

function tradeSelect(db: ReportDb) {
  return db
    .select({
      id: trades.id,
      symbol: trades.symbol,
      status: trades.status,
      headline: sql<string | null>`coalesce(${trades.headline}, ${newsItems.headline})`,
      url: sql<string | null>`coalesce(${trades.url}, ${newsItems.url})`,
      source: sql<string | null>`coalesce(${trades.source}, ${newsItems.source})`,
      rationale: trades.rationale,
      conviction: signals.conviction,
      qty: entryQtySql,
      avgEntry: trades.avgEntry,
      entryAt: trades.entryAt,
      avgExit: trades.avgExit,
      exitAt: trades.exitAt,
      exitReason: trades.exitReason,
      realizedPnl: trades.realizedPnl,
      realizedPnlPct: trades.realizedPnlPct,
      breach: trades.breach,
      qtyOpen: trades.qtyOpen,
      plannedExitDate: trades.plannedExitDate,
      exitByDate: trades.exitByDate,
    })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .leftJoin(signals, eq(signals.id, trades.signalId));
}

const liveNews = (include: boolean) => (include ? undefined : gt(newsItems.alpacaNewsId, 0));

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("ACCOUNT_READ_TIMEOUT")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Pure account maths over a snapshot (D-13): pnl against the 100,000 start and the return as a fraction, in Decimal. */
export function accountFacts(snapshot: AccountSnapshot): NonNullable<ReportFacts["account"]> {
  const equity = new D(snapshot.equity);
  const pnl = equity.minus(STARTING_NAV);
  return {
    equity: snapshot.equity,
    cash: snapshot.cash,
    startingNav: STARTING_NAV,
    pnlVsStart: pnl.toFixed(2),
    returnPct: pnl.div(STARTING_NAV).toFixed(6),
    openPositions: snapshot.positions.length,
    asOf: snapshot.asOf.toISOString(),
  };
}

/** Reads the account through the port; any failure gives a null account and a degraded marker, never a throw (D-14). */
export async function readAccountFacts(
  reader: AccountReader,
): Promise<{ snapshot: AccountSnapshot | null; account: ReportFacts["account"]; degraded: string[] }> {
  try {
    const snapshot = await withTimeout(reader.getAccountSnapshot(), ACCOUNT_READ_TIMEOUT_MS);
    if (!new D(snapshot.equity).isFinite() || !new D(snapshot.cash).isFinite()) throw new Error("ACCOUNT_INVALID");
    return { snapshot, account: accountFacts(snapshot), degraded: [] };
  } catch {
    return { snapshot: null, account: null, degraded: ["account"] };
  }
}

export async function buildReportFacts(deps: FactsDeps, opts: FactsOpts): Promise<ReportFacts> {
  const { db, reader, sessions, now } = deps;
  const include = opts.includeTestRows === true;
  const sessionDate = opts.sessionDate;

  const windowStart = windowStartFor(sessions, sessionDate);
  const prev = previousSession(sessions, sessionDate);
  const today = sessions.find((s) => s.date === sessionDate);
  // For a date already in the past the window ends at that session's close, so a manual build is not polluted
  // by later activity. A scheduled build runs before the open, where this is simply now.
  const asOf = today && today.closeUtc.getTime() < now.getTime() ? today.closeUtc : now;
  const degraded: string[] = [];

  const { snapshot, account, degraded: accountDegraded } = await readAccountFacts(reader);
  degraded.push(...accountDegraded);

  const inWindow = (col: AnyPgColumn) => and(gte(col, windowStart), lte(col, asOf));

  const boughtRows = await tradeSelect(db)
    .where(and(inArray(trades.status, BOUGHT_STATUSES), inWindow(trades.entryAt), liveNews(include)))
    .orderBy(asc(trades.entryAt));
  const soldRows = await tradeSelect(db)
    .where(and(eq(trades.status, "closed"), inWindow(trades.exitAt), liveNews(include)))
    .orderBy(asc(trades.exitAt));
  const openRows = await tradeSelect(db)
    .where(and(inArray(trades.status, OPEN_STATUSES), lte(trades.entryAt, asOf), liveNews(include)))
    .orderBy(asc(trades.entryAt));
  const earlierWhere = and(eq(trades.status, "closed"), lt(trades.exitAt, windowStart), liveNews(include));
  const earlierRows = await tradeSelect(db).where(earlierWhere).orderBy(desc(trades.exitAt)).limit(LINE_CAP.earlier);
  const [earlierCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .where(earlierWhere);

  const [totals] = await db
    .select({
      n: sql<number>`count(*)::int`,
      wins: sql<number>`(count(*) filter (where ${trades.realizedPnl} > 0))::int`,
      total: sql<string>`coalesce(sum(${trades.realizedPnl}), 0)::text`,
    })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .where(and(eq(trades.status, "closed"), lte(trades.exitAt, asOf), liveNews(include)));

  const ruleRows = await db
    .select({
      version: ruleVersions.version,
      effectiveFrom: ruleVersions.effectiveFrom,
      createdBy: ruleVersions.createdBy,
      sourceEmailId: ruleVersions.sourceEmailId,
      diff: ruleVersions.diff,
    })
    .from(ruleVersions)
    .where(and(isNotNull(ruleVersions.sourceEmailId), gte(ruleVersions.effectiveFrom, windowStart), lte(ruleVersions.effectiveFrom, asOf)))
    .orderBy(asc(ruleVersions.version));

  const [articles] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(newsItems)
    .where(and(gte(newsItems.fetchedAt, windowStart), lte(newsItems.fetchedAt, asOf), liveNews(include)));
  const [judged] = await db
    .select({
      n: sql<number>`count(*)::int`,
      buy: sql<number>`(count(*) filter (where ${judgements.decision} = 'BUY'))::int`,
    })
    .from(judgements)
    .innerJoin(newsItems, eq(newsItems.id, judgements.newsItemId))
    .where(and(eq(judgements.valid, true), gte(judgements.createdAt, windowStart), lte(judgements.createdAt, asOf), liveNews(include)));
  const [queued] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(signals)
    .innerJoin(newsItems, eq(newsItems.id, signals.newsItemId))
    .where(and(gte(signals.createdAt, windowStart), lte(signals.createdAt, asOf), liveNews(include)));

  const bought = capLines(boughtRows.map(mapTradeLine), LINE_CAP.bought);
  const sold = capLines(soldRows.map(mapTradeLine), LINE_CAP.sold);
  const positionFor = (symbol: string) => snapshot?.positions.find((p) => p.symbol === symbol) ?? null;
  const open = openRows.map((r) => mapOpenLine(r, { sessions, sessionDate, position: positionFor(r.symbol) }));

  return ReportFactsSchema.parse({
    schemaVersion: 1,
    sessionDate,
    previousSessionDate: prev?.date ?? null,
    windowStart: windowStart.toISOString(),
    windowEnd: asOf.toISOString(),
    generatedAt: now.toISOString(),
    buildMode: opts.buildMode,
    degraded,
    account,
    bought: bought.kept,
    sold: sold.kept,
    open,
    earlier: earlierRows.map(mapTradeLine),
    closedTotals: {
      completedTrades: totals?.n ?? 0,
      wins: totals?.wins ?? 0,
      realizedPnlTotal: new D(totals?.total ?? "0").toFixed(2),
    },
    ruleChanges: mapRuleChanges(ruleRows),
    activity: {
      articlesStored: articles?.n ?? 0,
      judgements: judged?.n ?? 0,
      buyJudgements: judged?.buy ?? 0,
      signalsQueued: queued?.n ?? 0,
    },
    truncated: {
      bought: bought.omitted,
      sold: sold.omitted,
      earlier: Math.max(0, (earlierCount?.n ?? 0) - earlierRows.length),
    },
  });
}
