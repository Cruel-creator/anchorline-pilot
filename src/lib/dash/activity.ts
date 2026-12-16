import { dec } from "./num";
import type { TradeRec } from "./book";
import { formatPct } from "@/lib/public/format";

// Owner "Recent activity" feed: the last few buys and sells, built from the trade records. Pure.

export interface ActivityEvent {
  at: Date;
  kind: "bought" | "sold";
  symbol: string;
  tradeId: string;
  /** "Bought EIGQ" or "Sold PANW +2.1%". */
  text: string;
  /** Signed result for a sale, used only to colour the percentage. */
  pnlPct: string | null;
}

export function recentActivity(trades: readonly TradeRec[], limit = 5): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  for (const t of trades) {
    if (t.entryAt) events.push({ at: t.entryAt, kind: "bought", symbol: t.symbol, tradeId: t.id, text: `Bought ${t.symbol}`, pnlPct: null });
    if (t.exitAt && t.status === "closed") {
      const pct = dec(t.realizedPnlPct) ? t.realizedPnlPct : null;
      events.push({ at: t.exitAt, kind: "sold", symbol: t.symbol, tradeId: t.id, text: `Sold ${t.symbol}${pct ? ` ${formatPct(pct)}` : ""}`, pnlPct: pct });
    }
  }
  return events.sort((a, b) => b.at.getTime() - a.at.getTime() || a.symbol.localeCompare(b.symbol)).slice(0, limit);
}
