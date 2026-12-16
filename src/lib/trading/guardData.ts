import { desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { dailySnapshots, ruleVersions, trades } from "@/db/tables";
import type { Session } from "@/lib/calendar/sessions";
import { sectorOf } from "@/lib/research/sectors";
import type { BrokerPort } from "./broker";
import { easternDate } from "./exits";
import { decideStreakAction, losingStreak, STREAK_MIN_SCORE_BUMP, type ClosedTradeLite, type GuardInput, type SectorExposure } from "./guards";
import type { Snapshot } from "./risk";
import { RuleConfigSchema } from "./rules";

// Database and market-data side of the cooldowns and breakers (spec 12.3). The decisions are in guards.ts (pure).

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert">;

export interface GuardHistory {
  closed: ClosedTradeLite[];
  prevCloseEquity: string | null;
  threeSessionsAgoEquity: string | null;
}

export async function loadClosedTrades(db: Pick<Db, "select">, limit = 40): Promise<ClosedTradeLite[]> {
  const rows = await db
    .select({
      id: trades.id,
      symbol: trades.symbol,
      source: trades.source,
      scoreComponents: trades.scoreComponents,
      exitReason: trades.exitReason,
      pnl: trades.realizedPnl,
      exitAt: trades.exitAt,
    })
    .from(trades)
    .where(eq(trades.status, "closed"))
    .orderBy(desc(trades.exitAt))
    .limit(limit);
  return rows
    .filter((r) => r.exitAt !== null)
    .map((r) => ({
      id: r.id,
      symbol: r.symbol,
      source: r.source,
      catalyst: ((r.scoreComponents as { catalyst_type?: string } | null)?.catalyst_type ?? null) || null,
      exitReason: r.exitReason,
      pnl: r.pnl,
      exitDate: easternDate(r.exitAt as Date),
      exitAt: r.exitAt,
    }));
}

export async function loadGuardHistory(db: Pick<Db, "select">, today: string): Promise<GuardHistory> {
  const closed = await loadClosedTrades(db);
  const snaps = await db
    .select({ date: dailySnapshots.date, equityClose: dailySnapshots.equityClose })
    .from(dailySnapshots)
    .where(lt(dailySnapshots.date, today))
    .orderBy(desc(dailySnapshots.date))
    .limit(3);
  return { closed, prevCloseEquity: snaps[0]?.equityClose ?? null, threeSessionsAgoEquity: snaps[2]?.equityClose ?? null };
}

export async function loadTradedNewsItems(db: Pick<Db, "select">, newsItemId: string, symbol: string): Promise<string[]> {
  const rows = await db.select({ id: trades.newsItemId }).from(trades).where(sql`${trades.newsItemId} = ${newsItemId} and ${trades.symbol} = ${symbol.toUpperCase()}`).limit(1);
  return rows.map((r) => r.id);
}

/** Positions plus working buys, by sector. A working buy counts as exposure (value = remaining shares x limit). */
export function sectorExposures(snap: Pick<Snapshot, "positions" | "openOrders">): SectorExposure[] {
  const out: SectorExposure[] = snap.positions.map((p) => ({ symbol: p.symbol.toUpperCase(), sector: sectorOf(p.symbol), marketValue: p.marketValue }));
  const held = new Set(out.map((e) => e.symbol));
  for (const o of snap.openOrders) {
    if (o.side !== "buy") continue;
    const sym = o.symbol.toUpperCase();
    const rem = Math.max(Number(o.qty) - Number(o.filledQty || "0"), 0);
    const val = o.limitPrice ? rem * Number(o.limitPrice) : 0;
    if (held.has(sym)) {
      const e = out.find((x) => x.symbol === sym);
      if (e) e.marketValue = String(Number(e.marketValue) + val);
    } else {
      held.add(sym);
      out.push({ symbol: sym, sector: sectorOf(sym), marketValue: String(val) });
    }
  }
  return out;
}

/** Intraday change of SPY and VIXY against the previous close. Null when a price is unavailable. */
export async function loadRegime(broker: Pick<BrokerPort, "getPrice">): Promise<{ spyChange: number | null; vixyChange: number | null }> {
  const change = async (sym: string): Promise<number | null> => {
    try {
      const p = await broker.getPrice(sym);
      const price = Number(p?.price);
      const prev = Number(p?.prevClose);
      return p && Number.isFinite(price) && Number.isFinite(prev) && prev > 0 ? price / prev - 1 : null;
    } catch {
      return null;
    }
  };
  const [spyChange, vixyChange] = await Promise.all([change("SPY"), change("VIXY")]);
  return { spyChange, vixyChange };
}

export type GuardInputBase = Pick<GuardInput, "sessions" | "today" | "closed" | "prevCloseEquity" | "threeSessionsAgoEquity" | "spyChange" | "vixyChange">;

export const AUTO_STREAK_BUMP = "system:losing_streak";
export const AUTO_STREAK_RESET = "system:streak_reset";

export interface StreakResult {
  action: "bump" | "reset" | null;
  versionId: string | null;
  streak: number;
}

/**
 * Losing-streak rule: 3 stop-outs in a row raise min_score by 0.05 from the next session, through a NEW append-only
 * rule version (never an update). A later win undoes it the same way. Idempotent: a bump is never stacked.
 */
export async function applyStreakRule(db: Db, args: { now: Date; sessions: readonly Session[] }): Promise<StreakResult> {
  const closed = await loadClosedTrades(db);
  const streak = losingStreak(closed);
  const [lastAuto] = await db
    .select({ createdBy: ruleVersions.createdBy, createdAt: ruleVersions.createdAt })
    .from(ruleVersions)
    .where(inArray(ruleVersions.createdBy, [AUTO_STREAK_BUMP, AUTO_STREAK_RESET]))
    .orderBy(desc(ruleVersions.version))
    .limit(1);
  const action = decideStreakAction({ closedNewestFirst: closed, bumpActive: lastAuto?.createdBy === AUTO_STREAK_BUMP, bumpAt: lastAuto?.createdAt ?? null });
  if (!action) return { action: null, versionId: null, streak };

  const [latest] = await db.select().from(ruleVersions).orderBy(desc(ruleVersions.version)).limit(1);
  if (!latest) return { action: null, versionId: null, streak };
  const cfg = RuleConfigSchema.parse(latest.config);
  const from = cfg.min_score;
  const to = action === "bump" ? Math.min(1, Math.round((from + STREAK_MIN_SCORE_BUMP) * 100) / 100) : Math.max(0.5, Math.round((from - STREAK_MIN_SCORE_BUMP) * 100) / 100);
  if (to === from) return { action: null, versionId: null, streak };
  const nextOpen = args.sessions.find((s) => s.openUtc.getTime() > args.now.getTime());
  const [row] = await db
    .insert(ruleVersions)
    .values({
      parentId: latest.id,
      config: { ...cfg, min_score: to },
      diff: { min_score: { from, to }, reason: action === "bump" ? "losing_streak" : "streak_won", streak },
      effectiveFrom: action === "bump" ? (nextOpen?.openUtc ?? args.now) : args.now,
      createdBy: action === "bump" ? AUTO_STREAK_BUMP : AUTO_STREAK_RESET,
    })
    .returning({ id: ruleVersions.id });
  return { action, versionId: row.id, streak };
}
