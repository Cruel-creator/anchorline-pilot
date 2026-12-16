import { readFileSync } from "node:fs";
import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import {
  ENTRY_CHECK_NAMES,
  HARD_LIMITS,
  entryClientOrderId,
  evaluateEntry,
  evaluateExit,
  exitClientOrderId,
  limitPriceFromAsk,
  sizeEntry,
  type Snapshot,
  type SnapshotOrder,
} from "./risk";
import { DEFAULT_RULES, type RuleConfig } from "./rules";
import { decideSwitch } from "./switch";

const OPEN = new Date("2026-12-16T14:30:00Z");
const CLOSE = new Date("2026-12-16T21:00:00Z");
const NOW = new Date("2026-12-16T15:30:00Z");

function snap(over: Partial<Snapshot> = {}, account: Partial<Snapshot["account"]> = {}): Snapshot {
  return {
    now: NOW,
    market: { isOpen: true, openUtc: OPEN, closeUtc: CLOSE },
    account: { equity: "100000", cash: "100000", status: "ACTIVE", tradingBlocked: false, maxMarginMultiplier: "1", noShorting: true, ...account },
    positions: [],
    openOrders: [],
    quote: { bid: "49.95", ask: "50.00" },
    asset: { tradable: true, status: "active" },
    openTradeSymbols: [],
    openPositionCount: 0,
    ...over,
  };
}

const intent = (over: Partial<{ symbol: string; score: string; signalAgeMinutes: number }> = {}) => ({
  symbol: "ZZTEST",
  score: "0.9",
  signalAgeMinutes: 20,
  ...over,
});
const rules = (over: Partial<RuleConfig> = {}): RuleConfig => ({ ...DEFAULT_RULES, ...over });
const order = (o: Partial<SnapshotOrder> & { symbol: string; side: "buy" | "sell" }): SnapshotOrder => ({
  id: "o1",
  qty: "10",
  filledQty: "0",
  limitPrice: "50.00",
  ...o,
});

describe("entry gate: approval and sizing", () => {
  it("hard limits are the constants the brief states", () => {
    expect(HARD_LIMITS).toEqual({ MAX_POSITION_PCT: "0.10", TARGET_CEILING_PCT: "0.09", MIN_CASH: "0", MAX_HOLD_SESSIONS: 3 });
    expect(Object.isFrozen(HARD_LIMITS)).toBe(true);
  });

  it("approves a clean snapshot within 9% of equity at ask x 1.005 rounded up", () => {
    const d = evaluateEntry(intent(), snap(), rules());
    expect(d.approved).toBe(true);
    expect(d.qty).toBeGreaterThanOrEqual(1);
    expect(d.limitPrice).toBe("50.25");
    expect(new Decimal(d.notional!).lte(9000)).toBe(true);
    expect(d.checks.map((c) => c.name)).toEqual([...ENTRY_CHECK_NAMES]);
    expect(d.checks.every((c) => c.pass)).toBe(true);
    expect(d.firstFailure).toBeNull();
    expect(d.terminalStatus).toBeNull();
    expect(d.sizing?.ask).toBe("50");
  });

  it("rounds the limit up to the cent", () => {
    expect(limitPriceFromAsk("33.33", 50).toFixed(2)).toBe("33.50");
    expect(limitPriceFromAsk("50.00", 50).toFixed(2)).toBe("50.25");
    expect(limitPriceFromAsk("100.00", 5).toFixed(2)).toBe("100.05");
  });

  it("sizes base at min_score, target at score 1, linearly between", () => {
    expect(sizeEntry("0.65", DEFAULT_RULES).toFixed(6)).toBe("0.030000");
    expect(sizeEntry("1", DEFAULT_RULES).toFixed(6)).toBe("0.090000");
    expect(sizeEntry("0.825", DEFAULT_RULES).toFixed(6)).toBe("0.060000");
    expect(sizeEntry("2", DEFAULT_RULES).toFixed(6)).toBe("0.090000");
  });

  it("a rule target above the 9% ceiling cannot be reached even if passed in", () => {
    const wide = { min_score: 0.65, base_position_pct: 0.03, target_position_pct: 0.2 };
    expect(sizeEntry("1", wide).toFixed(6)).toBe("0.090000");
    const d = evaluateEntry(intent({ score: "1" }), snap(), rules({ target_position_pct: 0.2 }));
    expect(new Decimal(d.notional!).lte(9000)).toBe(true);
  });

  it("long only: the gate has no side and exit ids use sell only", () => {
    const d = evaluateEntry(intent(), snap(), rules());
    expect(Object.keys(d)).not.toContain("side");
    expect(exitClientOrderId(1, "AAPL", "time", 1)).toContain("-sell-");
    expect(entryClientOrderId(1, "AAPL")).toContain("-buy");
  });
});

describe("entry gate: each failing condition", () => {
  type Case = {
    name: string;
    snapshot: Snapshot;
    intent?: ReturnType<typeof intent>;
    rules?: RuleConfig;
    first: string;
    retryable: boolean;
    terminal: "rejected" | "expired" | null;
  };
  const cases: Case[] = [
    { name: "cash below zero", snapshot: snap({}, { cash: "-1" }), first: "cash_nonnegative", retryable: false, terminal: "rejected" },
    { name: "margin multiplier not 1", snapshot: snap({}, { maxMarginMultiplier: "2" }), first: "safety_config", retryable: false, terminal: "rejected" },
    { name: "margin multiplier unknown", snapshot: snap({}, { maxMarginMultiplier: undefined }), first: "safety_config", retryable: false, terminal: "rejected" },
    { name: "shorting enabled", snapshot: snap({}, { noShorting: false }), first: "safety_config", retryable: false, terminal: "rejected" },
    { name: "account not ACTIVE", snapshot: snap({}, { status: "ACCOUNT_UPDATED" }), first: "account_ok", retryable: false, terminal: "rejected" },
    { name: "trading blocked", snapshot: snap({}, { tradingBlocked: true }), first: "account_ok", retryable: false, terminal: "rejected" },
    { name: "equity zero", snapshot: snap({}, { equity: "0" }), first: "account_ok", retryable: false, terminal: "rejected" },
    { name: "unparsable equity", snapshot: snap({}, { equity: "abc" }), first: "account_ok", retryable: false, terminal: "rejected" },
    { name: "market closed", snapshot: snap({ market: { isOpen: false, openUtc: OPEN, closeUtc: CLOSE } }), first: "market_open", retryable: true, terminal: null },
    { name: "inside the entry delay", snapshot: snap({ now: new Date("2026-12-16T14:35:00Z") }), first: "entry_window", retryable: true, terminal: null },
    { name: "inside the last 30 minutes", snapshot: snap({ now: new Date("2026-12-16T20:45:00Z") }), first: "entry_window", retryable: true, terminal: null },
    { name: "stale signal", snapshot: snap(), intent: intent({ signalAgeMinutes: 2000 }), first: "signal_fresh", retryable: false, terminal: "expired" },
    { name: "score below min", snapshot: snap(), intent: intent({ score: "0.5" }), first: "score_ok", retryable: false, terminal: "rejected" },
    { name: "asset not tradable", snapshot: snap({ asset: { tradable: false, status: "active" } }), first: "asset_tradable", retryable: false, terminal: "rejected" },
    { name: "asset inactive", snapshot: snap({ asset: { tradable: true, status: "inactive" } }), first: "asset_tradable", retryable: false, terminal: "rejected" },
    { name: "asset missing", snapshot: snap({ asset: null }), first: "asset_tradable", retryable: false, terminal: "rejected" },
    { name: "null quote", snapshot: snap({ quote: null }), first: "quote_ok", retryable: true, terminal: null },
    { name: "crossed quote", snapshot: snap({ quote: { bid: "51.00", ask: "50.00" } }), first: "quote_ok", retryable: false, terminal: "rejected" },
    { name: "zero bid", snapshot: snap({ quote: { bid: "0", ask: "50.00" } }), first: "quote_ok", retryable: false, terminal: "rejected" },
    { name: "spread over the limit", snapshot: snap({ quote: { bid: "49.00", ask: "50.00" } }), first: "quote_ok", retryable: false, terminal: "rejected" },
    { name: "price below the floor", snapshot: snap({ quote: { bid: "3.99", ask: "4.00" } }), first: "price_floor", retryable: false, terminal: "rejected" },
  ];
  it.each(cases)("$name rejects", (c) => {
    const d = evaluateEntry(c.intent ?? intent(), c.snapshot, c.rules ?? rules());
    expect(d.approved).toBe(false);
    expect(d.qty).toBe(0);
    expect(d.notional).toBeNull();
    expect(d.firstFailure).toBe(c.first);
    expect(d.retryable).toBe(c.retryable);
    expect(d.terminalStatus).toBe(c.terminal);
    expect(d.checks).toHaveLength(ENTRY_CHECK_NAMES.length);
  });

  it("a terminal failure outranks a retryable one", () => {
    const d = evaluateEntry(intent(), snap({ market: { isOpen: false, openUtc: OPEN, closeUtc: CLOSE }, asset: { tradable: false, status: "active" } }), rules());
    expect(d.retryable).toBe(false);
    expect(d.terminalStatus).toBe("rejected");
  });

  it("stale outranks other terminal failures as expired", () => {
    const d = evaluateEntry(intent({ signalAgeMinutes: 5000, score: "0.1" }), snap(), rules());
    expect(d.terminalStatus).toBe("expired");
  });
});

describe("entry gate: symbol, positions, cap and cash", () => {
  it.each([
    ["an open trade on the symbol", { openTradeSymbols: ["ZZTEST"] }],
    ["a held position", { positions: [{ symbol: "ZZTEST", qty: "5", marketValue: "250" }] }],
    ["a working order", { openOrders: [order({ symbol: "ZZTEST", side: "buy" })] }],
  ] as const)("%s rejects with symbol_free", (_n, over) => {
    const d = evaluateEntry(intent(), snap(over as unknown as Partial<Snapshot>), rules());
    expect(d.approved).toBe(false);
    expect(d.checks.find((c) => c.name === "symbol_free")?.pass).toBe(false);
    expect(d.terminalStatus).toBe("rejected");
  });

  it("max_open_positions reached rejects", () => {
    const d = evaluateEntry(intent(), snap({ openPositionCount: 10 }), rules());
    expect(d.firstFailure).toBe("max_positions");
    expect(d.terminalStatus).toBe("rejected");
  });

  it("cap: held 8% plus a working buy of 1% leaves under 1% of room, qty shrinks to fit", () => {
    const d = evaluateEntry(
      intent(),
      snap({
        positions: [{ symbol: "ZZTEST", qty: "160", marketValue: "8000" }],
        openOrders: [order({ symbol: "ZZTEST", side: "buy", qty: "20", limitPrice: "50.00" })],
      }),
      rules(),
    );
    expect(d.sizing?.capRoom).toBe("1000");
    expect(d.checks.find((c) => c.name === "cap")?.pass).toBe(true); // 19 shares at 50.25 fit the room
    expect(d.approved).toBe(false); // symbol_free still rejects
    expect(d.qty).toBe(0);
  });

  it("cap: no room rejects with qty 0 and size_ok failing", () => {
    const d = evaluateEntry(intent({ symbol: "ZZTEST" }), snap({ positions: [{ symbol: "ZZTEST", qty: "200", marketValue: "10000" }] }), rules());
    expect(d.approved).toBe(false);
    expect(d.qty).toBe(0);
    expect(d.sizing?.capRoom).toBe("0");
    expect(d.checks.find((c) => c.name === "size_ok")?.pass).toBe(false);
  });

  it("cash room: open buys of other symbols reduce the room and the cash buffer is respected", () => {
    const d = evaluateEntry(
      intent(),
      snap({ openOrders: [order({ symbol: "AAA", side: "buy", qty: "100", limitPrice: "50.00" })], openPositionCount: 1 }, { cash: "10000" }),
      rules(),
    );
    expect(d.sizing?.cashRoom).toBe("4500"); // 10000 - 5000 - 500 buffer
    expect(d.approved).toBe(true);
    expect(d.qty).toBe(89);
    expect(new Decimal(d.notional!).lte(4500)).toBe(true);
  });

  it("cash room below one share rejects", () => {
    const d = evaluateEntry(intent(), snap({}, { cash: "540" }), rules());
    expect(d.approved).toBe(false);
    expect(d.qty).toBe(0);
    expect(d.firstFailure).toBe("size_ok");
    expect(d.terminalStatus).toBe("rejected");
  });

  it("a partially filled working buy reserves only the remaining quantity", () => {
    const d = evaluateEntry(
      intent(),
      snap({ openOrders: [order({ symbol: "AAA", side: "buy", qty: "100", filledQty: "60", limitPrice: "50.00" })], openPositionCount: 1 }),
      rules(),
    );
    expect(d.sizing?.cashRoom).toBe(new Decimal(100000).minus(2000).minus(500).toFixed());
  });

  it("a working buy with a null limit price reserves equity x 10%", () => {
    const d = evaluateEntry(intent(), snap({ openOrders: [order({ symbol: "AAA", side: "buy", limitPrice: null })], openPositionCount: 1 }), rules());
    expect(d.sizing?.cashRoom).toBe("89500"); // 100000 - 10000 - 500
  });

  it("buying power is not an input anywhere in the gate source", () => {
    const code = readFileSync(new URL("./risk.ts", import.meta.url), "utf8")
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    expect(/buying_?power/i.test(code)).toBe(false);
  });
});

describe("exit gate", () => {
  const held = (qty = "10"): Partial<Snapshot> => ({ positions: [{ symbol: "ZZTEST", qty, marketValue: "500" }] });
  it("approves a sell for the full held qty with no working orders", () => {
    const d = evaluateExit({ symbol: "ZZTEST", qty: 10 }, snap(held()));
    expect(d.approved).toBe(true);
    expect(d.qty).toBe(10);
  });
  it.each([
    ["qty above held minus working sells", { ...held(), openOrders: [order({ symbol: "ZZTEST", side: "sell", qty: "4" })] }, 10, "no_oversell"],
    ["a working order on the symbol", { ...held(), openOrders: [order({ symbol: "ZZTEST", side: "buy", qty: "1" })] }, 5, "no_working_orders_on_symbol"],
    ["no position", {}, 5, "position_held"],
    ["qty zero", held(), 0, "qty_valid"],
    ["qty not an integer", held(), 2.5, "qty_valid"],
    ["qty above held", held("3"), 5, "no_oversell"],
    ["a closed market", { ...held(), market: { isOpen: false, openUtc: OPEN, closeUtc: CLOSE } }, 5, "market_open"],
  ] as const)("rejects %s", (_n, over, qty, first) => {
    const d = evaluateExit({ symbol: "ZZTEST", qty }, snap(over as unknown as Partial<Snapshot>));
    expect(d.approved).toBe(false);
    expect(d.qty).toBe(0);
    expect(d.firstFailure).toBe(first);
  });
});

describe("client order ids", () => {
  it("builds entry and exit ids", () => {
    expect(entryClientOrderId(123456789, "aapl")).toBe("anc-123456789-AAPL-buy");
    expect(exitClientOrderId(123456789, "AAPL", "deadline", 2)).toBe("anc-123456789-AAPL-sell-deadline-2");
  });
  it("throws on a bad symbol, a bad reason, a bad attempt or more than 48 characters", () => {
    expect(() => entryClientOrderId(1, "TOOLONG")).toThrow();
    expect(() => entryClientOrderId(1, "A1")).toThrow();
    expect(() => entryClientOrderId("12x", "AAPL")).toThrow();
    expect(() => exitClientOrderId(1, "AAPL", "whenever", 1)).toThrow();
    expect(() => exitClientOrderId(1, "AAPL", "time", 0)).toThrow();
    expect(() => exitClientOrderId("9".repeat(40), "AAPL", "overdue", 1)).toThrow();
  });
  it("every id the real ranges can produce fits in 48 characters", () => {
    expect(exitClientOrderId("9999999999999", "ABCDE", "overdue", 99).length).toBeLessThanOrEqual(48);
  });
});

describe("trading switch", () => {
  it("ORDERS_DISABLED freezes only on the exact string true", () => {
    expect(decideSwitch({ envDisabled: "true", flagValue: { enabled: true } }).frozen).toBe(true);
    for (const v of ["false", "1", "", undefined, "TRUE", "yes"]) {
      expect(decideSwitch({ envDisabled: v, flagValue: null }).frozen).toBe(false);
    }
  });
  it("entries need an object flag with enabled true", () => {
    expect(decideSwitch({ envDisabled: undefined, flagValue: { enabled: true } }).entriesEnabled).toBe(true);
    for (const v of [null, undefined, "true", true, 1, [], { enabled: "true" }, { enabled: false }, {}, "garbage"]) {
      const s = decideSwitch({ envDisabled: undefined, flagValue: v });
      expect(s.entriesEnabled).toBe(false);
      expect(s.writesAllowed).toBe(true);
      expect(s.mode).toBe("shadow");
    }
  });
  it("frozen overrides an enabled flag and blocks every write", () => {
    const s = decideSwitch({ envDisabled: "true", flagValue: { enabled: true } });
    expect(s).toMatchObject({ frozen: true, entriesEnabled: false, writesAllowed: false, mode: "frozen" });
  });
});

// ---------------------------------------------------------------------------------------------------
// Property test: seeded, 20,000 random snapshots. Invariants are recomputed independently with Decimal
// from the decision's own qty and limit, never read from the decision's check values.
// ---------------------------------------------------------------------------------------------------
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("property: the gate can never breach the 10% cap or cash below zero", () => {
  const SEED = 20261216;
  const CASES = 20000;
  it(`holds over ${CASES} seeded random cases (seed ${SEED})`, () => {
    const rnd = mulberry32(SEED);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
    const between = (lo: number, hi: number) => lo + rnd() * (hi - lo);
    const symbols = ["AAA", "BBB", "CCC", "ZZTEST"] as const;
    let approvals = 0;

    for (let i = 0; i < CASES; i += 1) {
      const equity = rnd() < 0.03 ? between(-1000, 100) : between(5_000, 2_000_000);
      const cash = rnd() < 0.05 ? between(-500, 0) : between(0, Math.max(equity, 1) * 1.3);
      const base = between(0.01, 0.09);
      const target = between(base, 0.5); // schema caps at 0.09; the gate must hold even if a bigger one slips in
      const r: RuleConfig = {
        ...DEFAULT_RULES,
        min_score: between(0.5, 0.8),
        base_position_pct: base,
        target_position_pct: target,
        max_open_positions: 1 + Math.floor(rnd() * 20),
        cash_buffer_usd: between(0, 10_000),
        limit_buffer_bps: 5 + Math.floor(rnd() * 196),
        max_spread_bps: 5 + Math.floor(rnd() * 296),
        min_price_usd: between(1, 30),
      };
      const positions = symbols
        .filter((sym) => rnd() < (sym === "ZZTEST" ? 0.06 : 0.2))
        .map((s) => ({ symbol: s, qty: String(1 + Math.floor(rnd() * 500)), marketValue: between(100, equity > 0 ? equity * 0.2 : 1000).toFixed(2) }));
      const openOrders: SnapshotOrder[] = Array.from({ length: Math.floor(rnd() * 4) }, (_, k) => {
        const qty = 1 + Math.floor(rnd() * 400);
        return {
          id: `o${k}`,
          symbol: pick(symbols),
          side: rnd() < 0.85 ? ("buy" as const) : ("sell" as const),
          qty: String(qty),
          filledQty: String(Math.floor(rnd() * qty)),
          limitPrice: rnd() < 0.2 ? null : between(1, 400).toFixed(2),
        };
      });
      const ask = between(0.5, 500);
      const quote = rnd() < 0.1 ? null : { bid: (ask * between(0.985, 1.0)).toFixed(2), ask: ask.toFixed(2) };
      const open = new Date("2026-12-16T14:30:00Z");
      const close = new Date("2026-12-16T21:00:00Z");
      const now = new Date(open.getTime() + between(-20, 400) * 60_000);
      const s: Snapshot = {
        now,
        market: { isOpen: rnd() < 0.85, openUtc: open, closeUtc: close },
        account: {
          equity: equity.toFixed(2),
          cash: cash.toFixed(2),
          status: rnd() < 0.97 ? "ACTIVE" : "ONBOARDING",
          tradingBlocked: rnd() < 0.02,
          maxMarginMultiplier: rnd() < 0.97 ? "1" : "2",
          noShorting: rnd() < 0.97,
        },
        positions,
        openOrders,
        quote,
        asset: rnd() < 0.95 ? { tradable: true, status: "active" } : { tradable: false, status: "active" },
        openTradeSymbols: rnd() < 0.05 ? ["ZZTEST"] : [],
        openPositionCount: Math.floor(rnd() * 9),
      };
      const plain = { symbol: "ZZTEST", score: between(0.3, 1.1).toFixed(3), signalAgeMinutes: between(0, 1300) };
      // Risk-based sizing (spec 12.2): random stop distance (sometimes unusable) and quality multiplier.
      const stopDistance = rnd() < 0.08 ? null : (ask * between(0.005, 0.12)).toFixed(4);
      const qualityMultiplier = between(0.5, 1).toFixed(3);
      const it = rnd() < 0.8 ? { ...plain, risk: { stopDistance, qualityMultiplier } } : plain;
      const label = `seed=${SEED} case=${i}`;
      const d = evaluateEntry(it, s, r);
      const baseline = evaluateEntry(plain, s, r);
      // The new logic can only shrink an order, never grow one or approve what the old gate refused.
      expect(d.qty, `${label} shrink`).toBeLessThanOrEqual(baseline.qty);
      if (d.approved) expect(baseline.approved, `${label} baseline`).toBe(true);
      if ("risk" in it && stopDistance === null) expect(d.approved, `${label} no stop`).toBe(false);

      if (!d.approved) {
        expect(d.qty, label).toBe(0);
        continue;
      }
      approvals += 1;

      // Independent recomputation from the decision's own qty and limit.
      const E = new Decimal(s.account.equity);
      const C = new Decimal(s.account.cash);
      const qty = new Decimal(d.qty);
      const limit = new Decimal(d.limitPrice!);
      expect(Number.isInteger(d.qty) && d.qty >= 1, label).toBe(true);
      expect(limit.gte(new Decimal(s.quote!.ask)), label).toBe(true);
      const buyNotional = (o: SnapshotOrder) => {
        if (o.limitPrice === null) return E.mul("0.10");
        return Decimal.max(new Decimal(o.qty).minus(o.filledQty), 0).mul(o.limitPrice);
      };
      const held = s.positions.filter((p) => p.symbol === "ZZTEST").reduce((a, p) => a.plus(p.marketValue), new Decimal(0));
      const buysOnSymbol = s.openOrders.filter((o) => o.side === "buy" && o.symbol === "ZZTEST").reduce((a, o) => a.plus(buyNotional(o)), new Decimal(0));
      const buysAll = s.openOrders.filter((o) => o.side === "buy").reduce((a, o) => a.plus(buyNotional(o)), new Decimal(0));
      expect(held.plus(buysOnSymbol).plus(qty.mul(limit)).lte(E.mul("0.10")), `${label} cap`).toBe(true);
      expect(C.minus(buysAll).minus(r.cash_buffer_usd).minus(qty.mul(limit)).gte(0), `${label} cash`).toBe(true);
      expect(qty.mul(limit).lte(E.mul("0.09")), `${label} target`).toBe(true);
      expect(C.gte(0) && E.gt(0) && s.market.isOpen, `${label} preconditions`).toBe(true);
      expect(new Decimal(d.notional!).eq(qty.mul(limit)), `${label} notional`).toBe(true);
      if ("risk" in it) {
        const riskQty = E.mul("0.005").div(stopDistance!).mul(Decimal.min(Decimal.max(qualityMultiplier, "0.5"), 1));
        expect(qty.lte(riskQty), `${label} risk budget`).toBe(true);
      }
    }
    expect(approvals, "the generator must exercise approvals").toBeGreaterThan(500);
  }, 120_000);

  it("cash below zero, equity at or below zero and a closed market never approve", () => {
    const rnd = mulberry32(7);
    for (let i = 0; i < 2000; i += 1) {
      const which = i % 3;
      const base = snap({}, {});
      const s: Snapshot =
        which === 0
          ? { ...base, account: { ...base.account, cash: (-rnd() * 1000 - 0.01).toFixed(2) } }
          : which === 1
            ? { ...base, account: { ...base.account, equity: (-rnd() * 1000).toFixed(2) } }
            : { ...base, market: { ...base.market, isOpen: false } };
      expect(evaluateEntry(intent({ score: (0.65 + rnd() * 0.35).toFixed(3) }), s, rules()).approved, `i=${i}`).toBe(false);
    }
  });
});

describe("risk-based sizing and extra checks", () => {
  it("shrinks the order to equity x 0.5% / stop distance x quality", () => {
    // equity 100000, risk budget 500, stop distance 2.5 -> 200 shares; quality 0.5 -> 100 shares.
    const full = evaluateEntry({ ...intent({ score: "0.9" }), risk: { stopDistance: "2.5", qualityMultiplier: "1" } }, snap({}, {}), rules());
    const weak = evaluateEntry({ ...intent({ score: "0.9" }), risk: { stopDistance: "2.5", qualityMultiplier: "0.5" } }, snap({}, {}), rules());
    const plain = evaluateEntry(intent({ score: "0.9" }), snap({}, {}), rules());
    expect(weak.qty).toBeLessThanOrEqual(100);
    expect(full.qty).toBeLessThanOrEqual(200);
    expect(weak.qty).toBeLessThanOrEqual(full.qty);
    expect(full.qty).toBeLessThanOrEqual(plain.qty);
    expect(full.sizing?.riskQty).toBe(200);
  });
  it("blocks when no stop can be computed and says it can be retried", () => {
    const d = evaluateEntry({ ...intent({ score: "0.9" }), risk: { stopDistance: null, qualityMultiplier: "1" } }, snap({}, {}), rules());
    expect(d.approved).toBe(false);
    expect(d.qty).toBe(0);
    expect(d.retryable).toBe(true);
    expect(d.checks.find((c) => c.name === "stop_computed")?.pass).toBe(false);
  });
  it("any failing extra check blocks; transient ones stay retryable, others are rejected", () => {
    const base = { ...intent({ score: "0.9" }), risk: { stopDistance: "2.5", qualityMultiplier: "1" } };
    const t = evaluateEntry({ ...base, extra: [{ name: "regime", pass: false, value: "x", limit: "y", note: "regime_pause", transient: true }] }, snap({}, {}), rules());
    expect(t.approved).toBe(false);
    expect(t.retryable).toBe(true);
    const h = evaluateEntry({ ...base, extra: [{ name: "earnings", pass: false, value: "x", limit: "y", note: "earnings_soon" }] }, snap({}, {}), rules());
    expect(h.retryable).toBe(false);
    expect(h.terminalStatus).toBe("rejected");
    const ok = evaluateEntry({ ...base, extra: [{ name: "cooldown", pass: true, value: null, limit: null }] }, snap({}, {}), rules());
    expect(ok.approved).toBe(true);
  });
});
