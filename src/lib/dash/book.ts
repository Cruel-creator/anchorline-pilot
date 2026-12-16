import { and, asc, desc, eq, gt, gte, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { dailySnapshots, equitySnapshots, families, judgements, llmUsage, newsItems, ruleVersions, signals, sourceTrust, trades } from "@/db/tables";
import { loadSessions } from "@/lib/calendar/repository";
import type { Session } from "@/lib/calendar/sessions";
import { safeHttpUrl } from "@/lib/public/format";
import { sectorOf } from "@/lib/research/sectors";

// Read-only loaders for the dashboards. Every function returns a plain, whitelisted object: no internal id other
// than the trade id used for permalinks, no raw jsonb, no email id, no Alpaca id. New nullable trade columns
// (stop, target, trail, risk profile) are read defensively through to_jsonb so a missing column is just "—".

export type DashDb = Pick<ReturnType<typeof getDb>, "select" | "execute">;

export interface TradeRec {
  id: string;
  symbol: string;
  status: string;
  headline: string | null;
  url: string | null;
  source: string | null;
  catalyst: string | null;
  conviction: string | null;
  rationale: string;
  qty: string | null;
  qtyOpen: number;
  avgEntry: string | null;
  entryAt: Date | null;
  avgExit: string | null;
  exitAt: Date | null;
  exitReason: string | null;
  realizedPnl: string | null;
  realizedPnlPct: string | null;
  breach: boolean;
  plannedExitDate: string | null;
  exitByDate: string | null;
  createdAt: Date;
  newsItemId: string;
  sector: string;
  stop: string | null;
  target: string | null;
  trail: string | null;
}

const liveNews = (include: boolean) => (include ? undefined : gt(newsItems.alpacaNewsId, 0));

const entryQtySql = sql<string | null>`(select nullif(sum(o.filled_qty), 0)::text from orders o where o.trade_id = ${trades.id} and o.side = 'buy')`;

/** Reads a scalar from a to_jsonb row by the first key that holds a usable value. */
export function pickScalar(row: Record<string, unknown> | undefined, keys: readonly string[]): string | null {
  if (!row) return null;
  for (const k of keys) {
    const v = row[k];
    if (typeof v === "string" && v.trim() !== "") return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

export const RISK_KEYS = {
  stop: ["stop_price", "stop_loss", "stop"],
  target: ["target_price", "take_profit", "target"],
  trail: ["trail_state", "trailing_state", "trail"],
  sector: ["sector"],
} as const;

async function extraColumns(db: DashDb): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  try {
    const res = (await db.execute(sql`select t.id::text as id, to_jsonb(t) as j from trades t order by t.created_at desc limit 500`)) as unknown as {
      rows: Array<{ id: string; j: Record<string, unknown> }>;
    };
    for (const r of res.rows) out.set(r.id, r.j);
  } catch {
    // Optional columns: absence is fine.
  }
  return out;
}

export async function loadTrades(db: DashDb, opts: { includeTestRows?: boolean; limit?: number } = {}): Promise<TradeRec[]> {
  const rows = await db
    .select({
      id: trades.id,
      symbol: trades.symbol,
      status: trades.status,
      headline: sql<string | null>`coalesce(${trades.headline}, ${newsItems.headline})`,
      url: sql<string | null>`coalesce(${trades.url}, ${newsItems.url})`,
      source: sql<string | null>`coalesce(${trades.source}, ${newsItems.source})`,
      catalyst: judgements.catalystType,
      conviction: signals.conviction,
      rationale: trades.rationale,
      qty: entryQtySql,
      qtyOpen: trades.qtyOpen,
      avgEntry: trades.avgEntry,
      entryAt: trades.entryAt,
      avgExit: trades.avgExit,
      exitAt: trades.exitAt,
      exitReason: trades.exitReason,
      realizedPnl: trades.realizedPnl,
      realizedPnlPct: trades.realizedPnlPct,
      breach: trades.breach,
      plannedExitDate: trades.plannedExitDate,
      exitByDate: trades.exitByDate,
      createdAt: trades.createdAt,
      newsItemId: trades.newsItemId,
    })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .leftJoin(signals, eq(signals.id, trades.signalId))
    .leftJoin(judgements, eq(judgements.id, signals.judgementId))
    .where(liveNews(opts.includeTestRows === true))
    .orderBy(desc(trades.createdAt))
    .limit(opts.limit ?? 500);
  const extras = await extraColumns(db);
  return rows.map((r) => {
    const x = extras.get(r.id);
    return {
      ...r,
      sector: pickScalar(x, RISK_KEYS.sector) ?? sectorOf(r.symbol),
      stop: pickScalar(x, RISK_KEYS.stop),
      target: pickScalar(x, RISK_KEYS.target),
      trail: pickScalar(x, RISK_KEYS.trail),
    };
  });
}

export interface EquityPoint {
  date: string;
  equity: string;
}

export interface DailyRec {
  date: string;
  equityClose: string | null;
  dayPnl: string | null;
  tradesOpened: number;
  tradesClosed: number;
  llmCostUsd: string | null;
  infraCostEstUsd: string | null;
  breaches: number;
}

export async function loadDaily(db: DashDb): Promise<DailyRec[]> {
  const rows = await db
    .select({
      date: dailySnapshots.date,
      equityClose: dailySnapshots.equityClose,
      dayPnl: dailySnapshots.dayPnl,
      tradesOpened: dailySnapshots.tradesOpened,
      tradesClosed: dailySnapshots.tradesClosed,
      llmCostUsd: dailySnapshots.llmCostUsd,
      infraCostEstUsd: dailySnapshots.infraCostEstUsd,
      breaches: dailySnapshots.breaches,
    })
    .from(dailySnapshots)
    .orderBy(asc(dailySnapshots.date))
    .limit(400);
  return rows;
}

/** Close-of-day equity history: daily snapshots first, then close-kind equity snapshots for dates not covered. */
export async function loadEquityHistory(db: DashDb, daily: readonly DailyRec[]): Promise<EquityPoint[]> {
  const byDate = new Map<string, string>();
  for (const d of daily) if (d.equityClose) byDate.set(d.date, d.equityClose);
  try {
    const rows = await db
      .select({ ts: equitySnapshots.ts, equity: equitySnapshots.equity })
      .from(equitySnapshots)
      .where(eq(equitySnapshots.kind, "close"))
      .orderBy(asc(equitySnapshots.ts))
      .limit(400);
    for (const r of rows) {
      const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(r.ts);
      if (!byDate.has(date)) byDate.set(date, r.equity);
    }
  } catch {
    // history is optional
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, equity]) => ({ date, equity }));
}

export interface UsageRec {
  ts: Date;
  callKind: string;
  model: string;
  costUsd: string | null;
  refType: string | null;
  /** Internal reference used only to attribute spend to a trade; never rendered. */
  refId: string | null;
  tokens: number;
}

export async function loadUsage(db: DashDb, sinceDays = 90): Promise<UsageRec[]> {
  const since = new Date(Date.now() - sinceDays * 86_400_000);
  const rows = await db
    .select({
      ts: llmUsage.ts,
      callKind: llmUsage.callKind,
      model: llmUsage.model,
      costUsd: llmUsage.costUsd,
      refType: llmUsage.refType,
      refId: llmUsage.refId,
      p: llmUsage.promptTokens,
      o: llmUsage.outputTokens,
      t: llmUsage.thinkingTokens,
    })
    .from(llmUsage)
    .where(gte(llmUsage.ts, since))
    .orderBy(desc(llmUsage.ts))
    .limit(8000);
  return rows.map((r) => ({ ts: r.ts, callKind: r.callKind, model: r.model, costUsd: r.costUsd, refType: r.refType, refId: r.refId, tokens: r.p + r.o + r.t }));
}

export interface RuleVersionView {
  version: number;
  effectiveFrom: Date;
  createdBy: string;
  fromEmail: boolean;
  changedKeys: string[];
}

export interface RulesPanel {
  current: { version: number; effectiveFrom: Date; config: Array<{ key: string; value: string }> } | null;
  history: RuleVersionView[];
}

function flat(prefix: string, v: unknown, out: Array<{ key: string; value: string }>) {
  if (out.length >= 40) return;
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) flat(prefix ? `${prefix}.${k}` : k, x, out);
  } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    out.push({ key: prefix, value: String(v).slice(0, 80) });
  }
}

export function flattenConfig(config: unknown): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = [];
  flat("", config, out);
  return out;
}

export async function loadRules(db: DashDb): Promise<RulesPanel> {
  const rows = await db
    .select({
      version: ruleVersions.version,
      effectiveFrom: ruleVersions.effectiveFrom,
      createdBy: ruleVersions.createdBy,
      sourceEmailId: ruleVersions.sourceEmailId,
      diff: ruleVersions.diff,
      config: ruleVersions.config,
    })
    .from(ruleVersions)
    .orderBy(desc(ruleVersions.version))
    .limit(12);
  const history = rows.map((r) => ({
    version: r.version,
    effectiveFrom: r.effectiveFrom,
    createdBy: r.createdBy === "system" ? "system" : "email request",
    fromEmail: r.sourceEmailId !== null,
    changedKeys:
      r.diff !== null && typeof r.diff === "object" && !Array.isArray(r.diff) ? Object.keys(r.diff as Record<string, unknown>).sort().slice(0, 12) : [],
  }));
  const cur = rows[0];
  return { current: cur ? { version: cur.version, effectiveFrom: cur.effectiveFrom, config: flattenConfig(cur.config) } : null, history };
}

export interface TrustRowView {
  dimension: string;
  key: string;
  weight: string;
  nTrades: number;
  wins: number;
  updatedAt: Date;
}

export async function loadTrust(db: DashDb): Promise<TrustRowView[]> {
  const rows = await db
    .select({ dimension: sourceTrust.dimension, key: sourceTrust.key, weight: sourceTrust.weight, nTrades: sourceTrust.nTrades, wins: sourceTrust.wins, updatedAt: sourceTrust.updatedAt })
    .from(sourceTrust)
    .orderBy(desc(sourceTrust.nTrades), desc(sourceTrust.updatedAt))
    .limit(30);
  return rows;
}

export interface DecisionView {
  headline: string;
  url: string | null;
  symbol: string | null;
  decision: string;
  conviction: string | null;
  catalyst: string | null;
  reason: string | null;
  at: Date;
}

export async function loadDecisions(db: DashDb, includeTestRows = false, limit = 10): Promise<DecisionView[]> {
  const rows = await db
    .select({
      headline: newsItems.headline,
      url: newsItems.url,
      symbol: judgements.ticker,
      decision: judgements.decision,
      conviction: judgements.conviction,
      catalyst: judgements.catalystType,
      reason: judgements.reason,
      at: judgements.createdAt,
    })
    .from(judgements)
    .innerJoin(newsItems, eq(newsItems.id, judgements.newsItemId))
    .where(and(eq(judgements.valid, true), liveNews(includeTestRows)))
    .orderBy(desc(judgements.createdAt))
    .limit(limit);
  return rows.map((r) => ({ ...r, url: safeHttpUrl(r.url) }));
}

export interface Funnel {
  articles: number;
  filtered: number;
  judged: number;
  buy: number;
  traded: number;
}

export async function loadFunnel(db: DashDb, since: Date, includeTestRows = false): Promise<Funnel> {
  const [a] = await db
    .select({
      articles: sql<number>`count(*)::int`,
      filtered: sql<number>`(count(*) filter (where ${newsItems.status} = 'filtered'))::int`,
    })
    .from(newsItems)
    .where(and(gte(newsItems.fetchedAt, since), liveNews(includeTestRows)));
  const [j] = await db
    .select({ judged: sql<number>`count(*)::int`, buy: sql<number>`(count(*) filter (where ${judgements.decision} = 'BUY'))::int` })
    .from(judgements)
    .innerJoin(newsItems, eq(newsItems.id, judgements.newsItemId))
    .where(and(eq(judgements.valid, true), gte(judgements.createdAt, since), liveNews(includeTestRows)));
  const [t] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(trades)
    .innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
    .where(and(gte(trades.createdAt, since), sql`${trades.status} <> 'failed_entry'`, liveNews(includeTestRows)));
  return { articles: a?.articles ?? 0, filtered: a?.filtered ?? 0, judged: j?.judged ?? 0, buy: j?.buy ?? 0, traded: t?.n ?? 0 };
}

export interface CooldownView {
  scope: string;
  reason: string | null;
  expiresAt: Date;
}

/** Active cooldowns, when the risk slice's table exists. Returns [] when it does not. */
export async function loadCooldowns(db: DashDb): Promise<CooldownView[]> {
  try {
    const res = (await db.execute(sql`select to_jsonb(c) as j from cooldowns c where c.expires_at > now() order by c.expires_at asc limit 20`)) as unknown as {
      rows: Array<{ j: Record<string, unknown> }>;
    };
    return res.rows
      .map((r) => ({
        scope: pickScalar(r.j, ["scope", "symbol", "kind", "name"]) ?? "all",
        reason: pickScalar(r.j, ["reason", "note"]),
        expiresAt: new Date(String(r.j.expires_at)),
      }))
      .filter((c) => !Number.isNaN(c.expiresAt.getTime()));
  } catch {
    return [];
  }
}

/** Sessions around today for day-k and exit maths; null when the calendar cache is missing. */
export async function loadSessionsSafely(db: DashDb, fromDate: string, toDate: string): Promise<Session[] | null> {
  try {
    const s = await loadSessions(db as Parameters<typeof loadSessions>[0], fromDate, toDate);
    return s.length > 0 ? s : null;
  } catch {
    return null;
  }
}

/** The representative family's share (numerator over denominator). No name or id is returned. Defaults to 1/14. */
export async function loadFamilyShare(db: DashDb): Promise<{ numerator: number; denominator: number; fromDb: boolean }> {
  try {
    const rows = await db
      .select({ n: families.shareNumerator, d: families.shareDenominator })
      .from(families)
      .orderBy(desc(families.isRepresentative), asc(families.slug))
      .limit(1);
    if (rows[0] && rows[0].n > 0 && rows[0].d > 0) return { numerator: rows[0].n, denominator: rows[0].d, fromDb: true };
  } catch {
    // table or rows absent: fall back to the brief's 1/14
  }
  return { numerator: 1, denominator: 14, fromDb: false };
}
