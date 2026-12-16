import Decimal from "decimal.js";
import type { RuleConfig } from "./rules";

// The single risk gate (RISK-01, D-05). Pure: no I/O, no database, no broker. Money and ratios are
// Decimal; every input arrives as a string. Every check is evaluated and recorded, and every pass
// condition is a positive comparison, so an unparsable (NaN) input fails closed.
// Cash is read from `cash` only; the broker's margin-based figure is not an input anywhere.

export interface HardLimits {
  MAX_POSITION_PCT: string;
  TARGET_CEILING_PCT: string;
  MIN_CASH: string;
  MAX_HOLD_SESSIONS: number;
}

export const HARD_LIMITS: Readonly<HardLimits> = Object.freeze({
  MAX_POSITION_PCT: "0.10",
  TARGET_CEILING_PCT: "0.09",
  MIN_CASH: "0",
  MAX_HOLD_SESSIONS: 3,
});

export const ENTRY_CHECK_NAMES = [
  "account_ok",
  "safety_config",
  "cash_nonnegative",
  "market_open",
  "entry_window",
  "signal_fresh",
  "score_ok",
  "asset_tradable",
  "quote_ok",
  "price_floor",
  "symbol_free",
  "max_positions",
  "size_ok",
  "cap",
  "cash_room",
] as const;
export type EntryCheckName = (typeof ENTRY_CHECK_NAMES)[number];

export const EXIT_CHECK_NAMES = [
  "market_open",
  "position_held",
  "qty_valid",
  "no_oversell",
  "no_working_orders_on_symbol",
] as const;
export type ExitCheckName = (typeof EXIT_CHECK_NAMES)[number];

export interface SnapshotPosition {
  symbol: string;
  qty: string;
  marketValue: string;
}

export interface SnapshotOrder {
  id: string;
  symbol: string;
  side: "buy" | "sell";
  qty: string;
  filledQty: string;
  limitPrice: string | null;
}

export interface Snapshot {
  now: Date;
  market: { isOpen: boolean; openUtc: Date | null; closeUtc: Date | null };
  account: {
    equity: string;
    cash: string;
    status: string;
    tradingBlocked: boolean;
    maxMarginMultiplier: string | undefined;
    noShorting: boolean | undefined;
  };
  positions: SnapshotPosition[];
  openOrders: SnapshotOrder[];
  quote: { bid: string; ask: string } | null;
  asset: { tradable: boolean; status: string } | null;
  openTradeSymbols: string[];
  openPositionCount: number;
}

/** Risk-based sizing inputs (spec 12.2). Absent only in legacy callers; the entry drain always supplies them. */
export interface RiskSizing {
  /** Entry minus stop per share, Decimal string; null when no stop could be computed (no stop, no trade). */
  stopDistance: string | null;
  /** Quality multiplier, 0.5..1. */
  qualityMultiplier: string;
}

export const RISK_BUDGET_PCT = "0.005";

export interface EntryIntent {
  symbol: string;
  /** Decimal string. */
  score: string;
  signalAgeMinutes: number;
  risk?: RiskSizing;
  /** Extra checks (company profile blocks, cooldowns, breakers). Any failing one blocks the entry. */
  extra?: Check[];
}

export interface ExitIntent {
  symbol: string;
  qty: number;
}

export interface Check {
  name: string;
  pass: boolean;
  value: string | null;
  limit: string | null;
  note?: string;
  /** A failure that may clear on a later tick (a breaker, a data outage): the signal stays queued. */
  transient?: boolean;
  /** Structured evidence stored with the decision (for example the company risk profile). */
  detail?: unknown;
}

export interface Sizing {
  ask: string;
  limitPrice: string;
  sizePct: string;
  targetNotional: string;
  capRoom: string;
  cashRoom: string;
  /** Whole shares the risk budget allows (absent without risk inputs). */
  riskQty?: number;
  stopDistance?: string;
}

export interface Decision {
  approved: boolean;
  /** Always 0 unless approved. */
  qty: number;
  limitPrice: string | null;
  notional: string | null;
  checks: Check[];
  firstFailure: string | null;
  retryable: boolean;
  terminalStatus: "rejected" | "expired" | null;
  /** Present once a quote allowed sizing (feeds signals.ref_price and target_notional). */
  sizing: Sizing | null;
}

const NAN = (): Decimal => new Decimal(NaN);

function dec(v: string | number | Decimal | null | undefined): Decimal {
  if (v === null || v === undefined || v === "") return NAN();
  try {
    return new Decimal(v);
  } catch {
    return NAN();
  }
}

const str = (d: Decimal): string => (d.isFinite() ? d.toFixed() : "NaN");
const ZERO = new Decimal(0);

/** ask x (1 + bps/10000), rounded up to the cent. */
export function limitPriceFromAsk(ask: string, bps: number): Decimal {
  const a = dec(ask);
  return a.mul(new Decimal(1).plus(dec(bps).div(10000))).toDecimalPlaces(2, Decimal.ROUND_UP);
}

/** shares = (equity x 0.5%) / stop distance x quality multiplier, rounded down. 0 when anything is unusable. */
export function riskBudgetQty(equity: string, risk: RiskSizing): number {
  const e = dec(equity);
  const d = dec(risk.stopDistance);
  const m = dec(risk.qualityMultiplier);
  if (!e.isFinite() || e.lte(0) || !d.isFinite() || d.lte(0) || !m.isFinite() || m.lte(0)) return 0;
  const mult = Decimal.min(Decimal.max(m, new Decimal("0.5")), 1);
  const q = e.mul(RISK_BUDGET_PCT).div(d).mul(mult).floor();
  return q.isFinite() && q.gte(1) ? q.toNumber() : 0;
}

/** Size percent rises linearly from base at min_score to the target at score 1; never above the target or the ceiling. */
export function sizeEntry(
  score: string,
  rules: Pick<RuleConfig, "min_score" | "base_position_pct" | "target_position_pct">,
  hard: Readonly<HardLimits> = HARD_LIMITS,
): Decimal {
  const min = dec(rules.min_score);
  const ceiling = Decimal.min(dec(rules.target_position_pct), dec(hard.TARGET_CEILING_PCT));
  const base = Decimal.min(dec(rules.base_position_pct), ceiling);
  let s = dec(score);
  if (!s.isFinite() || !min.isFinite() || !ceiling.isFinite() || !base.isFinite()) return ZERO;
  if (s.lt(min)) s = min;
  if (s.gt(1)) s = new Decimal(1);
  const den = new Decimal(1).minus(min);
  const pct = den.lte(0) ? ceiling : base.plus(ceiling.minus(base).mul(s.minus(min)).div(den));
  return Decimal.min(pct, ceiling);
}

function heldValue(snap: Snapshot, symbol: string): Decimal {
  return snap.positions
    .filter((p) => p.symbol.toUpperCase() === symbol)
    .reduce((acc, p) => acc.plus(dec(p.marketValue)), ZERO);
}

/** Notional of one working buy: remaining qty x limit, or equity x MAX_POSITION_PCT when the price is unknown. */
function buyNotional(o: SnapshotOrder, equity: Decimal, hard: Readonly<HardLimits>): Decimal {
  const price = dec(o.limitPrice);
  const remaining = Decimal.max(dec(o.qty).minus(dec(o.filledQty || "0")), ZERO);
  if (!price.isFinite() || price.lte(0) || !remaining.isFinite()) return equity.mul(dec(hard.MAX_POSITION_PCT));
  return remaining.mul(price);
}

function openBuyNotional(snap: Snapshot, equity: Decimal, hard: Readonly<HardLimits>, symbol?: string): Decimal {
  return snap.openOrders
    .filter((o) => o.side === "buy" && (symbol === undefined || o.symbol.toUpperCase() === symbol))
    .reduce((acc, o) => acc.plus(buyNotional(o, equity, hard)), ZERO);
}

function minutesBetween(a: Date, b: Date): Decimal {
  return new Decimal(b.getTime() - a.getTime()).div(60000);
}

function finish(
  checks: Check[],
  qty: number,
  limitPrice: string | null,
  notional: string | null,
  sizing: Sizing | null,
): Decision {
  const failing = checks.filter((c) => !c.pass);
  const approved = failing.length === 0;
  const retryable = !approved && failing.every((c) => c.name === "market_open" || c.name === "entry_window" || c.note === "no_quote" || c.note === "no_stop" || c.transient === true);
  const terminalStatus: Decision["terminalStatus"] = approved || retryable ? null : failing.some((c) => c.name === "signal_fresh") ? "expired" : "rejected";
  return {
    approved,
    qty: approved ? qty : 0,
    limitPrice,
    notional: approved ? notional : null,
    checks,
    firstFailure: failing[0]?.name ?? null,
    retryable,
    terminalStatus,
    sizing,
  };
}

/** Evaluates every entry check and sizes the order. Long only: the intent has no side. */
export function evaluateEntry(
  intent: EntryIntent,
  snap: Snapshot,
  rules: RuleConfig,
  hard: Readonly<HardLimits> = HARD_LIMITS,
): Decision {
  const checks: Check[] = [];
  const add = (name: EntryCheckName, pass: boolean, value: string | null, limit: string | null, note?: string) => {
    checks.push({ name, pass: pass === true, value, limit, ...(note ? { note } : {}) });
  };
  const symbol = intent.symbol.toUpperCase();
  const equity = dec(snap.account.equity);
  const cash = dec(snap.account.cash);
  const maxPct = dec(hard.MAX_POSITION_PCT);
  const buffer = dec(rules.cash_buffer_usd);

  add(
    "account_ok",
    snap.account.status === "ACTIVE" && snap.account.tradingBlocked === false && equity.gt(0),
    `${snap.account.status}${snap.account.tradingBlocked ? " blocked" : ""}`,
    "ACTIVE and not blocked and equity>0",
  );
  add(
    "safety_config",
    snap.account.maxMarginMultiplier === "1" && snap.account.noShorting === true,
    `margin=${snap.account.maxMarginMultiplier ?? "unknown"} noShorting=${String(snap.account.noShorting)}`,
    "margin=1 noShorting=true",
  );
  add("cash_nonnegative", cash.gte(dec(hard.MIN_CASH)), str(cash), `>=${hard.MIN_CASH}`);
  add("market_open", snap.market.isOpen === true, String(snap.market.isOpen), "true");

  const { openUtc, closeUtc } = snap.market;
  const sinceOpen = openUtc ? minutesBetween(openUtc, snap.now) : NAN();
  const toClose = closeUtc ? minutesBetween(snap.now, closeUtc) : NAN();
  add(
    "entry_window",
    sinceOpen.gte(rules.entry_delay_minutes) && toClose.gte(rules.no_entry_last_minutes),
    `sinceOpen=${str(sinceOpen)} toClose=${str(toClose)}`,
    `sinceOpen>=${rules.entry_delay_minutes} toClose>=${rules.no_entry_last_minutes}`,
  );
  add(
    "signal_fresh",
    Number.isFinite(intent.signalAgeMinutes) && intent.signalAgeMinutes <= rules.signal_max_age_minutes,
    String(intent.signalAgeMinutes),
    `<=${rules.signal_max_age_minutes}`,
  );
  add("score_ok", dec(intent.score).gte(dec(rules.min_score)), intent.score, `>=${rules.min_score}`);
  add(
    "asset_tradable",
    snap.asset !== null && snap.asset.tradable === true && snap.asset.status === "active",
    snap.asset ? `${snap.asset.status} tradable=${String(snap.asset.tradable)}` : null,
    "active and tradable",
    snap.asset ? undefined : "no_asset",
  );

  const q = snap.quote;
  const bid = q ? dec(q.bid) : NAN();
  const ask = q ? dec(q.ask) : NAN();
  const spreadBps = q ? ask.minus(bid).div(ask.plus(bid).div(2)).mul(10000) : NAN();
  if (!q) {
    add("quote_ok", false, null, `bid>0 ask>=bid spread<=${rules.max_spread_bps}bps`, "no_quote");
    add("price_floor", false, null, `>=${rules.min_price_usd}`, "no_quote");
  } else {
    add(
      "quote_ok",
      bid.gt(0) && ask.gt(0) && ask.gte(bid) && spreadBps.lte(rules.max_spread_bps),
      `bid=${str(bid)} ask=${str(ask)} spreadBps=${str(spreadBps)}`,
      `bid>0 ask>=bid spread<=${rules.max_spread_bps}bps`,
    );
    add("price_floor", ask.gte(rules.min_price_usd), str(ask), `>=${rules.min_price_usd}`);
  }

  const free =
    !snap.openTradeSymbols.some((s) => s.toUpperCase() === symbol) &&
    !snap.positions.some((p) => p.symbol.toUpperCase() === symbol) &&
    !snap.openOrders.some((o) => o.symbol.toUpperCase() === symbol);
  add("symbol_free", free, free ? "free" : "held_or_working", "no open trade, position or order on the symbol");
  add(
    "max_positions",
    snap.openPositionCount < rules.max_open_positions,
    String(snap.openPositionCount),
    `<${rules.max_open_positions}`,
  );

  // Sizing at the limit price (worst-case fill).
  const priced = q !== null && ask.isFinite() && ask.gt(0);
  const limit = priced ? limitPriceFromAsk(q.ask, rules.limit_buffer_bps) : NAN();
  const sizePct = sizeEntry(intent.score, rules, hard);
  const targetNotional = equity.mul(sizePct);
  const held = heldValue(snap, symbol);
  const buySymbol = openBuyNotional(snap, equity, hard, symbol);
  const buyAll = openBuyNotional(snap, equity, hard);
  const capRoom = equity.mul(maxPct).minus(held).minus(buySymbol);
  const cashRoom = cash.minus(buyAll).minus(buffer);
  let qty = 0;
  if (priced && limit.gt(0)) {
    const budget = Decimal.min(targetNotional, capRoom, cashRoom);
    if (budget.gt(0)) {
      const shares = budget.div(limit).floor();
      qty = shares.isFinite() && shares.gte(1) ? shares.toNumber() : 0;
    }
  }
  // Risk-based sizing can only shrink the order: the target, the 10% cap and cash room were applied above.
  const riskQty = intent.risk ? riskBudgetQty(snap.account.equity, intent.risk) : null;
  if (riskQty !== null) qty = Math.min(qty, riskQty);
  const notional = priced ? limit.mul(qty) : NAN();

  if (!priced) {
    const note = q ? undefined : "no_quote";
    add("size_ok", false, "0", ">=1", note);
    add("cap", false, null, `<=${str(equity.mul(maxPct))}`, note);
    add("cash_room", false, null, ">=0", note);
  } else {
    add("size_ok", qty >= 1, String(qty), ">=1", intent.risk && intent.risk.stopDistance === null ? "no_stop" : undefined);
    // Re-derived from the final qty and limit, independently of the sizing step above.
    const capTotal = held.plus(buySymbol).plus(limit.mul(qty));
    add("cap", capTotal.lte(equity.mul(maxPct)), str(capTotal), `<=${str(equity.mul(maxPct))}`);
    const cashAfter = cash.minus(buyAll).minus(buffer).minus(limit.mul(qty));
    add("cash_room", cashAfter.gte(0), str(cashAfter), ">=0");
  }

  const sizing: Sizing | null = priced
    ? {
        ask: str(ask),
        limitPrice: str(limit),
        sizePct: str(sizePct),
        targetNotional: str(targetNotional),
        capRoom: str(capRoom),
        cashRoom: str(cashRoom),
        ...(riskQty !== null ? { riskQty, stopDistance: intent.risk?.stopDistance ?? "" } : {}),
      }
    : null;
  if (intent.risk) {
    const sd = dec(intent.risk.stopDistance);
    checks.push({
      name: "stop_computed",
      pass: sd.isFinite() && sd.gt(0),
      value: intent.risk.stopDistance,
      limit: "stop distance > 0 (no stop, no trade)",
      ...(intent.risk.stopDistance === null ? { note: "no_stop", transient: true } : {}),
    });
    checks.push({
      name: "risk_size",
      pass: riskQty !== null && riskQty >= 1,
      value: riskQty === null ? null : String(riskQty),
      limit: `>=1 (equity x ${RISK_BUDGET_PCT} / stop distance x quality ${intent.risk.qualityMultiplier})`,
      ...(intent.risk.stopDistance === null ? { note: "no_stop" } : {}),
    });
  }
  for (const c of intent.extra ?? []) checks.push({ ...c, pass: c.pass === true });
  return finish(checks, qty, priced ? str(limit) : null, priced ? str(notional) : null, sizing);
}

/** Evaluates a sell that closes (part of) a held long position. */
export function evaluateExit(intent: ExitIntent, snap: Snapshot, _hard: Readonly<HardLimits> = HARD_LIMITS): Decision {
  void _hard;
  const checks: Check[] = [];
  const add = (name: ExitCheckName, pass: boolean, value: string | null, limit: string | null) => {
    checks.push({ name, pass: pass === true, value, limit });
  };
  const symbol = intent.symbol.toUpperCase();
  const held = snap.positions
    .filter((p) => p.symbol.toUpperCase() === symbol)
    .reduce((acc, p) => acc.plus(dec(p.qty)), ZERO);
  const working = snap.openOrders.filter((o) => o.symbol.toUpperCase() === symbol);
  const workingSells = working
    .filter((o) => o.side === "sell")
    .reduce((acc, o) => acc.plus(Decimal.max(dec(o.qty).minus(dec(o.filledQty || "0")), ZERO)), ZERO);
  const qty = dec(intent.qty);

  add("market_open", snap.market.isOpen === true, String(snap.market.isOpen), "true");
  add("position_held", held.gte(1), str(held), ">=1");
  add("qty_valid", Number.isInteger(intent.qty) && qty.gte(1), String(intent.qty), "integer>=1");
  add("no_oversell", qty.lte(held.minus(workingSells)), `${str(qty)} of ${str(held.minus(workingSells))}`, "<=held-working sells");
  add("no_working_orders_on_symbol", working.length === 0, String(working.length), "0");

  const failing = checks.filter((c) => !c.pass);
  const approved = failing.length === 0;
  return {
    approved,
    qty: approved ? intent.qty : 0,
    limitPrice: null,
    notional: null,
    checks,
    firstFailure: failing[0]?.name ?? null,
    retryable: !approved && failing.every((c) => c.name === "market_open" || c.name === "no_working_orders_on_symbol"),
    terminalStatus: null,
    sizing: null,
  };
}

// 1 to 6 letters: real tickers are 1 to 5, and the isolated test symbol ZZTEST (D-24) has 6.
const SYMBOL_RE = /^[A-Za-z]{1,6}$/;
const MAX_CLIENT_ID = 48;
export const EXIT_REASONS = ["time", "deadline", "overdue", "stop", "target", "trail", "news_reversal", "gap"] as const;
export type ExitReason = (typeof EXIT_REASONS)[number];

function assertId(id: string, symbol: string): string {
  if (!SYMBOL_RE.test(symbol)) throw new Error("CLIENT_ORDER_ID: bad symbol");
  if (id.length > MAX_CLIENT_ID) throw new Error("CLIENT_ORDER_ID: longer than 48 characters");
  return id;
}

export function entryClientOrderId(newsId: number | string, symbol: string): string {
  if (!/^-?\d+$/.test(String(newsId))) throw new Error("CLIENT_ORDER_ID: bad news id");
  return assertId(`anc-${newsId}-${symbol.toUpperCase()}-buy`, symbol);
}

export function exitClientOrderId(newsId: number | string, symbol: string, reason: string, attempt: number): string {
  if (!/^-?\d+$/.test(String(newsId))) throw new Error("CLIENT_ORDER_ID: bad news id");
  if (!(EXIT_REASONS as readonly string[]).includes(reason)) throw new Error("CLIENT_ORDER_ID: bad exit reason");
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error("CLIENT_ORDER_ID: bad attempt");
  return assertId(`anc-${newsId}-${symbol.toUpperCase()}-sell-${reason}-${attempt}`, symbol);
}

/** Numbers stored with a decision so a later reader can see what the gate saw. Strings only. */
export function snapshotDigest(snap: Snapshot, symbol: string, hard: Readonly<HardLimits> = HARD_LIMITS) {
  const sym = symbol.toUpperCase();
  const equity = dec(snap.account.equity);
  return {
    equity: snap.account.equity,
    cash: snap.account.cash,
    held_value: str(heldValue(snap, sym)),
    open_buy_notional: str(openBuyNotional(snap, equity, hard)),
    open_buy_notional_symbol: str(openBuyNotional(snap, equity, hard, sym)),
    bid: snap.quote?.bid ?? null,
    ask: snap.quote?.ask ?? null,
    open_position_count: snap.openPositionCount,
    market_open: snap.market.isOpen,
  };
}
