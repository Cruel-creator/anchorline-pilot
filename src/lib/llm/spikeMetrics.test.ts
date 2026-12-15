import { describe, expect, it } from "vitest";
import {
  GEMINI_SPIKE_THRESHOLDS,
  computeSpikeMetrics,
  detectThoughtAccounting,
  verdictFromMetrics,
  type SpikeLabel,
  type SpikeRow,
} from "./spikeMetrics";

function row(id: string, over: Partial<SpikeRow> = {}): SpikeRow {
  return {
    id,
    schemaValid: true,
    codeOk: true,
    decision: "SKIP",
    catalyst: "other",
    quoteOk: true,
    usage: { input: 500, output: 100, thought: 0, cached: 0, total: 600 },
    reported: { input: true, output: true, thought: true, total: true },
    costUsd: "0.000400000",
    ...over,
  };
}

const labelOf = (decision: "BUY" | "SKIP", catalyst_type = "other"): SpikeLabel => ({ decision, catalyst_type });

describe("computeSpikeMetrics", () => {
  it("counts valid rows, code-check passes, BUY rows and the BUY quote rate", () => {
    const rows = [
      row("1", { decision: "BUY", catalyst: "guidance", quoteOk: true }),
      row("2", { decision: "BUY", catalyst: "earnings", quoteOk: false, codeOk: false }),
      row("3"),
      row("4", { schemaValid: false, codeOk: null, decision: undefined, catalyst: undefined, quoteOk: undefined }),
    ];
    const m = computeSpikeMetrics(rows, {});
    expect(m.total).toBe(4);
    expect(m.valid).toBe(3);
    expect(m.codeChecksPassed).toBe(2);
    expect(m.buyRows).toBe(2);
    expect(m.buyQuoteOk).toBe(1);
    expect(m.buyQuoteRate).toBe(0.5);
  });

  it("reports a null BUY quote rate when there are no BUY rows", () => {
    expect(computeSpikeMetrics([row("1"), row("2")], {}).buyQuoteRate).toBeNull();
  });

  it("measures decision and catalyst agreement against labels on labelled valid rows only", () => {
    const rows = [
      row("1", { decision: "BUY", catalyst: "guidance" }),
      row("2", { decision: "SKIP", catalyst: "other" }),
      row("3", { decision: "BUY", catalyst: "earnings" }),
      row("4", { schemaValid: false, codeOk: null, decision: undefined, catalyst: undefined, quoteOk: undefined }),
      row("5"), // no label
    ];
    const labels = {
      "1": labelOf("BUY", "guidance"),
      "2": labelOf("SKIP", "macro"),
      "3": labelOf("SKIP", "earnings"),
      "4": labelOf("BUY", "other"),
    };
    const m = computeSpikeMetrics(rows, labels);
    expect(m.labelled).toBe(3); // rows 1, 2, 3 (row 4 is invalid)
    expect(m.decisionAgreement).toBe(2);
    expect(m.decisionAgreementRate).toBeCloseTo(2 / 3);
    expect(m.catalystAgreement).toBe(2);
  });

  it("computes mean and p95 tokens and the mean cost as a 9-decimal string", () => {
    const rows = Array.from({ length: 20 }, (_, i) =>
      row(String(i), {
        usage: { input: 100 * (i + 1), output: 10, thought: i, cached: 0, total: 100 * (i + 1) + 10 + i },
        costUsd: i % 2 === 0 ? "0.000100000" : "0.000200000",
      }),
    );
    const m = computeSpikeMetrics(rows, {});
    expect(m.tokens.input.mean).toBe(1050);
    expect(m.tokens.input.p95).toBe(1900); // nearest rank: ceil(0.95 * 20) = 19th value
    expect(m.tokens.thought.mean).toBe(9.5);
    expect(m.meanCostUsd).toBe("0.000150000");
  });

  it("counts rows where input, output and total were reported by the API", () => {
    const rows = [
      row("1"),
      row("2", { reported: { input: true, output: true, thought: false, total: true } }),
      row("3", { reported: { input: true, output: false, thought: false, total: true } }),
    ];
    const m = computeSpikeMetrics(rows, {});
    expect(m.tokenFieldsPresent).toBe(2);
    expect(m.thoughtReported).toBe(1);
  });
});

describe("verdictFromMetrics", () => {
  const fifty = (over: (i: number) => Partial<SpikeRow> = () => ({})) =>
    Array.from({ length: 50 }, (_, i) => row(String(i), over(i)));

  it("is go with 49 valid of 50, a BUY quote rate of at least 0.9 and all token fields", () => {
    const rows = fifty((i) => ({
      schemaValid: i !== 0,
      decision: i % 5 === 0 ? "BUY" : "SKIP",
      quoteOk: true,
    }));
    const v = verdictFromMetrics(computeSpikeMetrics(rows, {}), GEMINI_SPIKE_THRESHOLDS);
    expect(v).toEqual({ verdict: "go", reasons: [] });
  });

  it("is no-go with 48 valid of 50", () => {
    const rows = fifty((i) => ({ schemaValid: i > 1, decision: i % 5 === 0 ? "BUY" : "SKIP" }));
    const v = verdictFromMetrics(computeSpikeMetrics(rows, {}), GEMINI_SPIKE_THRESHOLDS);
    expect(v.verdict).toBe("no-go");
    expect(v.reasons).toContain("valid-below-threshold");
  });

  it("is no-go when fewer than 90% of BUY quotes are substrings", () => {
    const rows = fifty((i) => ({ decision: i < 10 ? "BUY" : "SKIP", quoteOk: i >= 2 })); // 8 of 10 = 0.8
    const v = verdictFromMetrics(computeSpikeMetrics(rows, {}), GEMINI_SPIKE_THRESHOLDS);
    expect(v.verdict).toBe("no-go");
    expect(v.reasons).toContain("buy-quote-rate-low");
  });

  it("is partial when everything passes but there are no BUY rows to test the quote rate on", () => {
    const v = verdictFromMetrics(computeSpikeMetrics(fifty(), {}), GEMINI_SPIKE_THRESHOLDS);
    expect(v.verdict).toBe("partial");
    expect(v.reasons).toEqual(["no-buy-rows"]);
  });

  it("is no-go when any call is missing token fields", () => {
    const rows = fifty((i) => ({
      decision: i % 5 === 0 ? "BUY" : "SKIP",
      reported: i === 3 ? { input: true, output: true, thought: true, total: false } : { input: true, output: true, thought: true, total: true },
    }));
    const v = verdictFromMetrics(computeSpikeMetrics(rows, {}), GEMINI_SPIKE_THRESHOLDS);
    expect(v.verdict).toBe("no-go");
    expect(v.reasons).toContain("token-fields-missing");
  });

  it("scales the valid threshold for a smaller sample and is no-go with no rows", () => {
    const ten = Array.from({ length: 10 }, (_, i) => row(String(i), { decision: i < 2 ? "BUY" : "SKIP" }));
    expect(verdictFromMetrics(computeSpikeMetrics(ten, {}), GEMINI_SPIKE_THRESHOLDS).verdict).toBe("go");
    ten[9] = row("9", { schemaValid: false, codeOk: null });
    expect(verdictFromMetrics(computeSpikeMetrics(ten, {}), GEMINI_SPIKE_THRESHOLDS).verdict).toBe("no-go");
    const none = verdictFromMetrics(computeSpikeMetrics([], {}), GEMINI_SPIKE_THRESHOLDS);
    expect(none).toEqual({ verdict: "no-go", reasons: ["no-rows"] });
  });
});

describe("detectThoughtAccounting", () => {
  const u = (input: number, output: number, thought: number, total: number) =>
    row("x", { usage: { input, output, thought, cached: 0, total } });

  it("is true (disjoint) when total equals input + output + thought", () => {
    expect(detectThoughtAccounting([u(10, 5, 3, 18), u(20, 6, 4, 30)])).toEqual({ thoughtsDisjoint: true });
  });

  it("is false (contained) when total equals input + output", () => {
    expect(detectThoughtAccounting([u(10, 8, 3, 18), u(20, 10, 4, 30)])).toEqual({ thoughtsDisjoint: false });
  });

  it("is null when no row has thought tokens, or the rows disagree", () => {
    expect(detectThoughtAccounting([u(10, 5, 0, 15)])).toEqual({ thoughtsDisjoint: null });
    expect(detectThoughtAccounting([u(10, 5, 3, 18), u(20, 6, 4, 26)])).toEqual({ thoughtsDisjoint: null });
  });
});
