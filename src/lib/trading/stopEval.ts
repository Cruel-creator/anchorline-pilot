import { and, eq, inArray, ne } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { stopHistory, trades } from "@/db/tables";
import { isOpenAt, type Session } from "@/lib/calendar/sessions";
import type { Clock } from "@/lib/clock";
import { assessmentsSince } from "@/lib/research/newsAssess";
import { safeErrorText } from "@/lib/redact";
import type { BrokerPort } from "./broker";
import { easternDate } from "./exits";
import { isNewsReversal, stepStop, type StopExitReason, type TrailState } from "./stops";

// Stop evaluation (spec 12.2), once per trade tick, before the exit sweep. For every open trade that has a stop:
// read the latest trade price (read-only), ratchet breakeven and trailing, record every change in stop_history,
// and decide whether a price exit (stop, trail, target, gap) or a news-reversal exit is due. It sells nothing: the
// triggers go to the sweep, which sends the order through orders.ts like any other exit.

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update">;

export interface StopEvalDeps {
  db: Db;
  broker: Pick<BrokerPort, "getPrice">;
  sessions: readonly Session[];
  clock: Clock;
  /** Tests only (D-24): restrict to these trades; read negative-id news for reversal checks. */
  tradeIds?: string[];
  negativeIds?: boolean;
}

export interface StopEvalStats {
  evaluated: number;
  no_price: number;
  stop_moves: number;
  triggers: Record<string, number>;
  alerts: string[];
}

export interface StopEvalResult {
  triggers: Map<string, StopExitReason>;
  stats: StopEvalStats;
}

export async function evaluateStops(deps: StopEvalDeps): Promise<StopEvalResult> {
  const { db, broker, sessions, clock } = deps;
  const now = clock.now();
  const stats: StopEvalStats = { evaluated: 0, no_price: 0, stop_moves: 0, triggers: {}, alerts: [] };
  const triggers = new Map<string, StopExitReason>();
  const conds = [eq(trades.status, "open")];
  if (deps.tradeIds) conds.push(inArray(trades.id, deps.tradeIds));
  const open = await db
    .select()
    .from(trades)
    .where(and(...conds));
  const inSession = isOpenAt(sessions, now);

  for (const t of open) {
    if (!t.stopPrice || !t.atr || !t.avgEntry || !t.initialStop || !t.targetPrice) continue;
    stats.evaluated += 1;
    try {
      // News reversal does not need a price, and works even when the price feed is down.
      let reversal = false;
      if (t.entryAt) {
        const rows = await assessmentsSince(db, t.symbol, t.entryAt, { negativeIds: deps.negativeIds === true });
        reversal = rows.some((r) => r.newsItemId !== t.newsItemId && isNewsReversal({ direction: r.direction, conviction: r.conviction }));
      }

      let trigger: StopExitReason | null = null;
      if (inSession) {
        const p = await broker.getPrice(t.symbol);
        if (!p) {
          stats.no_price += 1;
        } else {
          const entryDate = t.entryAt ? easternDate(t.entryAt) : null;
          const today = easternDate(now);
          const step = stepStop(
            {
              entry: t.avgEntry,
              atr: t.atr,
              initialStop: t.initialStop,
              stop: t.stopPrice,
              target: t.targetPrice,
              highest: t.highestPrice,
              trailState: (t.trailState as TrailState) ?? null,
            },
            p.price,
            p.dayOpen && p.dayDate === today ? { open: p.dayOpen, isAfterEntryDay: entryDate !== null && today > entryDate } : null,
          );
          if (step) {
            const moved = step.changes.length > 0 || step.highest !== (t.highestPrice ?? "") || step.trailState !== t.trailState;
            if (moved) {
              await db
                .update(trades)
                .set({ stopPrice: step.stop, highestPrice: step.highest, trailState: step.trailState })
                .where(and(eq(trades.id, t.id), ne(trades.status, "closed")));
            }
            for (const c of step.changes) {
              await db.insert(stopHistory).values({ tradeId: t.id, kind: c.kind, oldStop: c.from, newStop: c.to, price: p.price, atr: t.atr });
              stats.stop_moves += 1;
            }
            trigger = step.trigger;
          }
        }
      }
      // Exits only run while the market is open, so a reversal waits for the next session tick.
      if (!trigger && reversal && inSession) trigger = "news_reversal";
      if (trigger) {
        triggers.set(t.id, trigger);
        stats.triggers[trigger] = (stats.triggers[trigger] ?? 0) + 1;
      }
    } catch (err) {
      stats.alerts.push(`stop_eval_error:${t.symbol}:${safeErrorText(err).slice(0, 80)}`);
    }
  }
  return { triggers, stats };
}
