import { inArray } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { trades } from "@/db/tables";
import { assessRecentNews, type AssessPort } from "./newsAssess";

// Thesis watch (spec 12.2): for every held symbol, read each new article published since the entry once and store
// its direction. The trade tick turns a clearly negative one (conviction >= 0.6) into a news_reversal exit.

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert">;

const MAX_CALLS_PER_TICK = 12;
const PER_SYMBOL = 4;

export interface HeldNewsStats {
  symbols: number;
  attempted: number;
  failed: number;
}

export async function assessHeldNews(db: Db, port: AssessPort, opts: { now: Date; negativeIds?: boolean; tradeIds?: string[] } = { now: new Date() }): Promise<HeldNewsStats> {
  const open = await db
    .select({ id: trades.id, symbol: trades.symbol, entryAt: trades.entryAt, newsItemId: trades.newsItemId })
    .from(trades)
    .where(inArray(trades.status, ["open", "pending_exit"]));
  const held = open.filter((t) => t.entryAt && (!opts.tradeIds || opts.tradeIds.includes(t.id)));
  const stats: HeldNewsStats = { symbols: 0, attempted: 0, failed: 0 };
  for (const t of held) {
    if (stats.attempted >= MAX_CALLS_PER_TICK) break;
    stats.symbols += 1;
    const r = await assessRecentNews(db, port, {
      symbol: t.symbol,
      since: t.entryAt as Date,
      limit: Math.min(PER_SYMBOL, MAX_CALLS_PER_TICK - stats.attempted),
      exclude: [t.newsItemId],
      negativeIds: opts.negativeIds === true,
    });
    stats.attempted += r.attempted;
    stats.failed += r.failed;
  }
  return stats;
}
