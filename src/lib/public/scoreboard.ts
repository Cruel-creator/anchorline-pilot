import { HOLD_DAYS_TOTAL, dayOfHold } from "@/lib/reports/facts";
import type { Session } from "@/lib/calendar/sessions";
import { D, dec } from "@/lib/dash/num";
import type { AccountSnapshot } from "@/lib/public/account";
import { HARD_LIMITS } from "@/lib/trading/risk";

// Compliance scoreboard maths (DASH-06, D-18). Pure and Decimal-only. Missing data is "unknown" and never a pass.

export const COMPLETED_TARGET = 20;

export type ScoreStatus = "pass" | "fail" | "unknown" | "progress";
export type ScoreKey = "position_cap" | "cash" | "hold_age" | "missing_links" | "completed";

export interface ScoreboardRow {
  key: ScoreKey;
  label: string;
  status: ScoreStatus;
  value: string;
  limit: string;
  detail: string;
  /** 0 to 1 bar fill for rows that show one. */
  fill: number | null;
  /** Plain-words explainer shown as a tooltip. */
  help: string;
}

export interface ScoreboardInput {
  account: AccountSnapshot | null;
  openTrades: { entryDate: string; exitByDate: string | null; breach: boolean }[];
  closedBreachCount: number;
  tradesMissingLink: number;
  completedCount: number;
  sessions: readonly Session[] | null;
  todayEt: string;
}

export interface Scoreboard {
  rows: ScoreboardRow[];
  overall: "pass" | "fail" | "unknown";
  asOf: Date | null;
}

const UNAVAILABLE = "account data unavailable";
const capPct = () => new D(HARD_LIMITS.MAX_POSITION_PCT).times(100);

function positionRow(account: AccountSnapshot | null): ScoreboardRow {
  const base = {
    key: "position_cap" as const,
    label: "Largest position",
    limit: `${capPct().toFixed(0)}%`,
    help: "The biggest single stock as a share of the whole portfolio. The hard cap is 10%, so no one bet can wreck the portfolio.",
  };
  const equity = dec(account?.equity);
  if (!account || !equity || equity.lte(0)) return { ...base, status: "unknown", value: "—", detail: UNAVAILABLE, fill: null };
  if (account.positions.length === 0) return { ...base, status: "pass", value: "No open positions", detail: "Nothing is held.", fill: 0 };
  let best: { symbol: string; mv: ReturnType<typeof dec> } | null = null;
  for (const p of account.positions) {
    const mv = dec(p.marketValue);
    if (!mv) return { ...base, status: "unknown", value: "—", detail: UNAVAILABLE, fill: null };
    if (!best || mv.abs().gt(best.mv!.abs())) best = { symbol: p.symbol, mv };
  }
  const pct = best!.mv!.abs().div(equity).times(100);
  const ok = pct.lte(capPct());
  return {
    ...base,
    status: ok ? "pass" : "fail",
    value: `${pct.toFixed(2)}%`,
    detail: `${best!.symbol} is the largest holding.`,
    fill: Math.min(1, pct.div(capPct()).toNumber()),
  };
}

function cashRow(account: AccountSnapshot | null): ScoreboardRow {
  const base = {
    key: "cash" as const,
    label: "Cash",
    limit: "at least $0",
    help: "Cash can never go below zero. The bot does not borrow (no margin) and does not short.",
  };
  const cash = dec(account?.cash);
  if (!account || !cash) return { ...base, status: "unknown", value: "—", detail: UNAVAILABLE, fill: null };
  const ok = cash.gte(new D(HARD_LIMITS.MIN_CASH));
  return { ...base, status: ok ? "pass" : "fail", value: ok ? "Not negative" : "Negative", detail: ok ? "No borrowing." : "Cash is below zero.", fill: null };
}

function holdRow(input: ScoreboardInput): ScoreboardRow {
  const base = {
    key: "hold_age" as const,
    label: "Oldest position",
    limit: `${HOLD_DAYS_TOTAL} sessions`,
    help: "Every position must be sold within three trading days of buying it.",
  };
  const breaches = input.closedBreachCount;
  const tail = breaches > 0 ? ` ${breaches} closed trade${breaches === 1 ? "" : "s"} had a late-exit flag.` : "";
  if (input.openTrades.length === 0) return { ...base, status: "pass", value: "No open positions", detail: `Nothing is held.${tail}`, fill: 0 };
  if (!input.sessions || input.sessions.length === 0) return { ...base, status: "unknown", value: "—", detail: "trading calendar unavailable", fill: null };
  let oldest = 0;
  let failing = false;
  for (const t of input.openTrades) {
    const k = dayOfHold(input.sessions, t.entryDate, input.todayEt);
    oldest = Math.max(oldest, k);
    if (k > HOLD_DAYS_TOTAL || t.breach || (t.exitByDate !== null && t.exitByDate < input.todayEt)) failing = true;
  }
  return {
    ...base,
    status: failing ? "fail" : "pass",
    value: `Day ${oldest} of ${HOLD_DAYS_TOTAL}`,
    detail: `${input.openTrades.length} open.${tail}`,
    fill: Math.min(1, oldest / HOLD_DAYS_TOTAL),
  };
}

export function computeScoreboard(input: ScoreboardInput): Scoreboard {
  const links = input.tradesMissingLink;
  const completed = input.completedCount;
  const rows: ScoreboardRow[] = [
    positionRow(input.account),
    cashRow(input.account),
    holdRow(input),
    {
      key: "missing_links",
      label: "Trades without a news link",
      status: links === 0 ? "pass" : "fail",
      value: String(links),
      limit: "must be 0",
      detail: links === 0 ? "Every trade traces to a linked news item." : "A trade has no source link.",
      fill: null,
      help: "Every trade must point to the news article that justified it. This count must stay at zero.",
    },
    {
      key: "completed",
      label: "Completed trades",
      status: completed >= COMPLETED_TARGET ? "pass" : "progress",
      value: `${completed} of ${COMPLETED_TARGET}`,
      limit: `${COMPLETED_TARGET} needed`,
      detail: completed >= COMPLETED_TARGET ? "Target reached." : `${COMPLETED_TARGET - completed} to go.`,
      fill: Math.min(1, completed / COMPLETED_TARGET),
      help: "The pilot needs at least 20 completed (bought and sold) trades.",
    },
  ];
  const overall = rows.some((r) => r.status === "fail") ? "fail" : rows.some((r) => r.status === "unknown") ? "unknown" : "pass";
  return { rows, overall, asOf: input.account?.asOf ?? null };
}
