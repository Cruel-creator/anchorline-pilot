import { etDateOf } from "@/lib/public/format";
import { ZERO, dec, sumDec, type Dec } from "./num";
import { weekStart, isCompleted } from "./metrics";
import type { DailyRec, TradeRec, UsageRec } from "./book";

// Cost attribution (COST-01, 12.6). Method, in one line: a trade carries the LLM spend tied directly to its news
// item or to itself, plus an equal share of that day's other LLM spend (articles the bot skipped, reports and
// emails) and an equal share of that day's estimated infrastructure cost, split across the trades opened that day.

export const COST_METHOD =
  "Each trade carries the AI spend tied to its own news item, plus an equal share of that day's other AI spend and estimated infrastructure cost, split across the trades opened that day.";

export interface TradeCost {
  tradeId: string;
  symbol: string;
  headline: string | null;
  day: string;
  direct: string;
  sharedLlm: string;
  infra: string;
  total: string;
  pnl: string | null;
  /** Total cost over realised P&L as a fraction; null when the trade is open, a loss or flat. */
  costPctOfPnl: string | null;
}

export interface PeriodCost {
  key: string;
  llm: string;
  infra: string;
  total: string;
  tokens: number;
  tradesOpened: number;
}

export interface CostReport {
  perTrade: TradeCost[];
  perDay: PeriodCost[];
  perWeek: PeriodCost[];
  totalCost: string;
  completed: number;
  costPerCompleted: string | null;
  costPctOfTotalPnl: string | null;
  unattributed: string;
}

const dayOf = (d: Date) => etDateOf(d);

export function computeCosts(tradesIn: readonly TradeRec[], usage: readonly UsageRec[], daily: readonly DailyRec[]): CostReport {
  const tradeByNews = new Map(tradesIn.map((t) => [t.newsItemId, t]));
  const tradeById = new Map(tradesIn.map((t) => [t.id, t]));
  const tradeDay = (t: TradeRec) => dayOf(t.entryAt ?? t.createdAt);

  const direct = new Map<string, Dec>();
  const llmByDay = new Map<string, Dec>();
  const tokByDay = new Map<string, number>();
  for (const u of usage) {
    const cost = dec(u.costUsd) ?? ZERO;
    const day = dayOf(u.ts);
    llmByDay.set(day, (llmByDay.get(day) ?? ZERO).plus(cost));
    tokByDay.set(day, (tokByDay.get(day) ?? 0) + u.tokens);
    const t = u.refType === "news_item" && u.refId ? tradeByNews.get(u.refId) : u.refType === "trade" && u.refId ? tradeById.get(u.refId) : undefined;
    if (t) direct.set(t.id, (direct.get(t.id) ?? ZERO).plus(cost));
  }

  const infraByDay = new Map<string, Dec>();
  const openedByDay = new Map<string, number>();
  for (const d of daily) {
    const infra = dec(d.infraCostEstUsd);
    if (infra) infraByDay.set(d.date, infra);
  }
  const tracked = tradesIn.filter((t) => t.status !== "failed_entry" && t.status !== "pending_entry");
  for (const t of tracked) openedByDay.set(tradeDay(t), (openedByDay.get(tradeDay(t)) ?? 0) + 1);

  const directByDay = new Map<string, Dec>();
  for (const t of tracked) directByDay.set(tradeDay(t), (directByDay.get(tradeDay(t)) ?? ZERO).plus(direct.get(t.id) ?? ZERO));

  const perTrade: TradeCost[] = tracked
    .map((t) => {
      const day = tradeDay(t);
      const n = openedByDay.get(day) ?? 1;
      const d = direct.get(t.id) ?? ZERO;
      const overhead = (llmByDay.get(day) ?? ZERO).minus(directByDay.get(day) ?? ZERO);
      const shared = overhead.gt(0) ? overhead.div(n) : ZERO;
      const infra = (infraByDay.get(day) ?? ZERO).div(n);
      const total = d.plus(shared).plus(infra);
      const pnl = isCompleted(t) ? dec(t.realizedPnl) : null;
      return {
        tradeId: t.id,
        symbol: t.symbol,
        headline: t.headline,
        day,
        direct: d.toFixed(4),
        sharedLlm: shared.toFixed(4),
        infra: infra.toFixed(4),
        total: total.toFixed(4),
        pnl: pnl ? pnl.toFixed(2) : null,
        costPctOfPnl: pnl && pnl.gt(0) ? total.div(pnl).toFixed(6) : null,
      };
    })
    .sort((a, b) => b.day.localeCompare(a.day) || a.symbol.localeCompare(b.symbol));

  const days = new Set<string>([...llmByDay.keys(), ...infraByDay.keys()]);
  const perDay: PeriodCost[] = [...days]
    .sort()
    .map((day) => {
      const llm = llmByDay.get(day) ?? ZERO;
      const infra = infraByDay.get(day) ?? ZERO;
      return { key: day, llm: llm.toFixed(4), infra: infra.toFixed(4), total: llm.plus(infra).toFixed(4), tokens: tokByDay.get(day) ?? 0, tradesOpened: openedByDay.get(day) ?? 0 };
    });

  const weeks = new Map<string, PeriodCost>();
  for (const p of perDay) {
    const k = weekStart(p.key);
    const w = weeks.get(k) ?? { key: k, llm: "0", infra: "0", total: "0", tokens: 0, tradesOpened: 0 };
    weeks.set(k, {
      key: k,
      llm: sumDec([w.llm, p.llm]).toFixed(4),
      infra: sumDec([w.infra, p.infra]).toFixed(4),
      total: sumDec([w.total, p.total]).toFixed(4),
      tokens: w.tokens + p.tokens,
      tradesOpened: w.tradesOpened + p.tradesOpened,
    });
  }

  const totalCost = sumDec(perDay.map((p) => p.total));
  const done = tradesIn.filter(isCompleted);
  const totalPnl = sumDec(done.map((t) => t.realizedPnl));
  const attributed = sumDec(perTrade.map((t) => t.direct));
  const allLlm = sumDec(perDay.map((p) => p.llm));
  return {
    perTrade,
    perDay,
    perWeek: [...weeks.values()].sort((a, b) => a.key.localeCompare(b.key)),
    totalCost: totalCost.toFixed(4),
    completed: done.length,
    costPerCompleted: done.length ? totalCost.div(done.length).toFixed(4) : null,
    costPctOfTotalPnl: totalPnl.gt(0) ? totalCost.div(totalPnl).toFixed(6) : null,
    unattributed: allLlm.minus(attributed).toFixed(4),
  };
}

/** AI spend on one ET day, for the "today's cost" KPI. */
export function costOnDay(usage: readonly UsageRec[], day: string): string {
  return sumDec(usage.filter((u) => dayOf(u.ts) === day).map((u) => u.costUsd)).toFixed(4);
}
