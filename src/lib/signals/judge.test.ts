import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import type { StructuredResult } from "@/lib/llm/client";
import type { Judgement } from "@/lib/llm/judgement";
import { DEFAULT_RULES } from "@/lib/trading/rules";
import {
  buildSignalValues,
  classifyOutcome,
  evaluateJudgement,
  preJudgeGuard,
  runBatch,
  scoreBuy,
  trustFromWeights,
} from "./judge";

const NOW = new Date("2026-12-15T15:00:00Z");
const ARTICLE = {
  symbols: ["ZZTEST", "OTHER"],
  headline: "ZZTEST raises full-year guidance",
  summary: "The company lifted its outlook on strong demand.",
  content: "ZZTEST said it now expects revenue growth of 12 percent.",
};

function res(data: Partial<Judgement> | null, over: Partial<Pick<StructuredResult<Judgement>, "ok" | "invalidReason">> = {}) {
  const full: Judgement | undefined = data
    ? {
        decision: "BUY",
        ticker: "ZZTEST",
        conviction: 0.9,
        catalyst_type: "guidance",
        evidence_quote: "now expects revenue growth of 12 percent",
        reason: "Guidance was raised for the full year.",
        ...data,
      }
    : undefined;
  return { ok: data !== null, data: full, ...over };
}

describe("evaluateJudgement (fail closed, D-02)", () => {
  it("accepts a clean BUY", () => {
    expect(evaluateJudgement(res({}), ARTICLE)).toEqual({ valid: true, invalidReason: null, decision: "BUY" });
  });
  it("a call that is not ok is an invalid SKIP", () => {
    const ev = evaluateJudgement(res(null, { invalidReason: "json-parse" }), ARTICLE);
    expect(ev).toMatchObject({ valid: false, decision: "SKIP", invalidReason: "json-parse" });
  });
  it("a ticker outside the article symbols is an invalid SKIP", () => {
    const ev = evaluateJudgement(res({ ticker: "AAPL" }), ARTICLE);
    expect(ev).toMatchObject({ valid: false, decision: "SKIP" });
    expect(ev.invalidReason).toContain("ticker-not-in-symbols");
  });
  it("a paraphrased evidence quote is an invalid SKIP", () => {
    const ev = evaluateJudgement(res({ evidence_quote: "expects growth of about twelve percent" }), ARTICLE);
    expect(ev).toMatchObject({ valid: false, decision: "SKIP" });
    expect(ev.invalidReason).toContain("quote-not-in-article");
  });
  it("a reason shorter than 10 characters is an invalid SKIP", () => {
    const ev = evaluateJudgement(res({ reason: "ok" }), ARTICLE);
    expect(ev).toMatchObject({ valid: false, decision: "SKIP", invalidReason: "reason-too-short" });
  });
  it("an empty reason is an invalid SKIP", () => {
    expect(evaluateJudgement(res({ reason: "   " }), ARTICLE).valid).toBe(false);
  });
  it("a valid SKIP stays SKIP and valid", () => {
    expect(evaluateJudgement(res({ decision: "SKIP", conviction: 0.2 }), ARTICLE)).toEqual({
      valid: true,
      invalidReason: null,
      decision: "SKIP",
    });
  });
});

describe("trust and score", () => {
  it("is exactly 1 with no weights", () => {
    expect(trustFromWeights([]).eq(1)).toBe(true);
  });
  it("multiplies the weights and clamps to 0.7..1.2", () => {
    expect(trustFromWeights(["1.1", "1.05"]).toFixed(4)).toBe("1.1550");
    expect(trustFromWeights(["1.2", "1.2"]).toFixed(2)).toBe("1.20");
    expect(trustFromWeights(["0.5", "0.9"]).toFixed(2)).toBe("0.70");
  });
  it("scoreBuy is a Decimal: 0.8 x 1 = 0.8 and 0.1 x 3 style products carry no float error", () => {
    const { score } = scoreBuy(0.8, new Decimal(1));
    expect(Decimal.isDecimal(score)).toBe(true);
    expect(score.toString()).toBe("0.8");
    expect(scoreBuy(0.7, "1.1").score.toString()).toBe("0.77");
  });
});

describe("classifyOutcome", () => {
  const ok = { valid: true, invalidReason: null, decision: "BUY" as const };
  it("signals at or above min_score, not below", () => {
    expect(classifyOutcome(ok, new Decimal("0.65"), 0.65)).toBe("buy_signal");
    expect(classifyOutcome(ok, new Decimal("0.6499"), 0.65)).toBe("below_min_score");
  });
  it("invalid never signals and a valid SKIP is ai_skip", () => {
    expect(classifyOutcome({ valid: false, invalidReason: "x", decision: "SKIP" }, null, 0.65)).toBe("invalid");
    expect(classifyOutcome({ valid: true, invalidReason: null, decision: "SKIP" }, null, 0.65)).toBe("ai_skip");
  });
});

describe("buildSignalValues", () => {
  it("carries score components, threshold, rule version, expiry and the written reason", () => {
    const v = buildSignalValues({
      row: { id: "n1", publishedAt: new Date("2026-12-15T14:00:00Z") },
      judgement: { id: "j1", ticker: "zztest", reason: "Guidance raised.", evidenceQuote: "now expects growth" },
      conviction: "0.900",
      trust: new Decimal("1.1"),
      score: new Decimal("0.99"),
      rules: DEFAULT_RULES,
      ruleVersionId: "rv1",
      now: NOW,
    });
    expect(v).toMatchObject({
      newsItemId: "n1",
      judgementId: "j1",
      symbol: "ZZTEST",
      trustMultiplierUsed: "1.100000",
      score: "0.990000",
      thresholdUsed: "0.650000",
      status: "queued",
      ruleVersionId: "rv1",
    });
    expect(v.expiresAt).toEqual(new Date("2026-12-16T10:00:00Z"));
    expect(v.rationale).toContain("Guidance raised.");
    expect(v.rationale).toContain("now expects growth");
    expect(v.targetNotional).toBeUndefined();
    expect(v.refPrice).toBeUndefined();
  });
});

describe("preJudgeGuard (D-23)", () => {
  const row = { url: "https://x.test/a", symbols: ["ZZTEST"], publishedAt: new Date("2026-12-15T14:00:00Z") };
  it("passes a normal article", () => {
    expect(preJudgeGuard(row, DEFAULT_RULES, NOW)).toBeNull();
  });
  it("skips no url, too many symbols and stale", () => {
    expect(preJudgeGuard({ ...row, url: null }, DEFAULT_RULES, NOW)).toBe("no_url");
    expect(preJudgeGuard({ ...row, url: "  " }, DEFAULT_RULES, NOW)).toBe("no_url");
    expect(preJudgeGuard({ ...row, symbols: ["A", "B", "C", "D"] }, DEFAULT_RULES, NOW)).toBe("too_many_symbols");
    expect(preJudgeGuard({ ...row, publishedAt: new Date("2026-12-14T00:00:00Z") }, DEFAULT_RULES, NOW)).toBe("stale");
    expect(preJudgeGuard({ ...row, symbols: [] }, DEFAULT_RULES, NOW)).toBe("no_symbols");
  });
});

describe("runBatch (concurrency, deadline, breaker)", () => {
  it("runs with at most the given concurrency", async () => {
    let active = 0;
    let peak = 0;
    const r = await runBatch(
      Array.from({ length: 20 }, (_, i) => i),
      async (i) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((res) => setTimeout(res, 5));
        active--;
        return i;
      },
      { concurrency: 8, stop: () => false },
    );
    expect(peak).toBeLessThanOrEqual(8);
    expect(peak).toBeGreaterThan(1);
    expect(r.done).toHaveLength(20);
  });
  it("stops starting new calls once stop() is true", async () => {
    const ac = new AbortController();
    let started = 0;
    const r = await runBatch(
      Array.from({ length: 10 }, (_, i) => i),
      async () => {
        started++;
        if (started === 2) ac.abort();
        await new Promise((res) => setTimeout(res, 5));
      },
      { concurrency: 2, stop: () => ac.signal.aborted },
    );
    expect(started).toBeLessThan(10);
    expect(r.notStarted.length + r.done.length).toBe(10);
    expect(r.notStarted.length).toBeGreaterThan(0);
  });
  it("captures a thrown call per item without failing the batch", async () => {
    const r = await runBatch([1, 2, 3], async (n) => {
      if (n === 2) throw new Error("boom");
      return n;
    }, { concurrency: 3, stop: () => false });
    expect(r.done.filter((d) => d.error !== undefined)).toHaveLength(1);
    expect(r.done.filter((d) => d.error === undefined)).toHaveLength(2);
  });
});
