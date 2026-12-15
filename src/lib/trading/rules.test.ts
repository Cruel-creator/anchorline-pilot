import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, RuleConfigSchema, loadActiveRules } from "./rules";

describe("RuleConfigSchema", () => {
  it("accepts DEFAULT_RULES", () => {
    expect(RuleConfigSchema.safeParse(DEFAULT_RULES).success).toBe(true);
  });
  it("rejects target_position_pct 0.095 (above the 9% ceiling)", () => {
    expect(RuleConfigSchema.safeParse({ ...DEFAULT_RULES, target_position_pct: 0.095 }).success).toBe(false);
  });
  it("rejects hold_sessions 4 (exit within 3 sessions)", () => {
    expect(RuleConfigSchema.safeParse({ ...DEFAULT_RULES, hold_sessions: 4 }).success).toBe(false);
  });
  it("rejects an unknown key (hard rules are not configurable)", () => {
    expect(RuleConfigSchema.safeParse({ ...DEFAULT_RULES, allow_margin: true }).success).toBe(false);
    expect(RuleConfigSchema.safeParse({ ...DEFAULT_RULES, paper_only: false }).success).toBe(false);
  });
  it("rejects base above target", () => {
    expect(RuleConfigSchema.safeParse({ ...DEFAULT_RULES, base_position_pct: 0.09, target_position_pct: 0.05 }).success).toBe(false);
  });
  it("rejects out-of-bounds min_score and a missing key", () => {
    expect(RuleConfigSchema.safeParse({ ...DEFAULT_RULES, min_score: 0.4 }).success).toBe(false);
    const { min_score: _drop, ...rest } = DEFAULT_RULES;
    void _drop;
    expect(RuleConfigSchema.safeParse(rest).success).toBe(false);
  });
});

function fakeDb(rows: unknown[]) {
  const chain = { from: () => chain, where: () => chain, orderBy: () => chain, limit: async () => rows };
  return { select: () => chain } as unknown as Parameters<typeof loadActiveRules>[0];
}

describe("loadActiveRules", () => {
  it("throws RULES_UNAVAILABLE with no row", async () => {
    await expect(loadActiveRules(fakeDb([]), new Date())).rejects.toThrow("RULES_UNAVAILABLE");
  });
  it("returns id, version and parsed config", async () => {
    const r = await loadActiveRules(fakeDb([{ id: "r1", version: 1, config: DEFAULT_RULES }]), new Date());
    expect(r).toEqual({ id: "r1", version: 1, config: DEFAULT_RULES });
  });
  it("lets a Zod failure propagate for a bad stored config", async () => {
    await expect(loadActiveRules(fakeDb([{ id: "r1", version: 1, config: { min_score: 2 } }]), new Date())).rejects.toThrow();
  });
});
