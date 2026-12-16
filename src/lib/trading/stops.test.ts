import { describe, expect, it } from "vitest";
import { computeInitialStop, isNewsReversal, stepStop, type StopState } from "./stops";

describe("computeInitialStop", () => {
  it("uses k=1.5 x ATR inside the clamp and a 2:1 target", () => {
    const s = computeInitialStop({ entry: "100", atr: "3", quality: "0.9" })!;
    expect(s.k).toBe("1.5");
    expect(s.stopPrice).toBe("95.50");
    expect(s.targetPrice).toBe("109.00");
    expect(s.clamped).toBeNull();
  });
  it("uses k=1.2 when quality is below 0.5", () => {
    const s = computeInitialStop({ entry: "100", atr: "3", quality: "0.4" })!;
    expect(s.k).toBe("1.2");
    expect(s.stopPrice).toBe("96.40");
  });
  it("clamps to 2% at least and 6% at most below entry", () => {
    expect(computeInitialStop({ entry: "100", atr: "0.5", quality: "1" })!.stopPrice).toBe("98.00");
    expect(computeInitialStop({ entry: "100", atr: "10", quality: "1" })!.stopPrice).toBe("94.00");
    expect(computeInitialStop({ entry: "100", atr: "10", quality: "1" })!.clamped).toBe("max");
  });
  it("returns null without a usable ATR or entry (no stop, no trade)", () => {
    expect(computeInitialStop({ entry: "100", atr: null, quality: "1" })).toBeNull();
    expect(computeInitialStop({ entry: "100", atr: "0", quality: "1" })).toBeNull();
    expect(computeInitialStop({ entry: "x", atr: "2", quality: "1" })).toBeNull();
  });
});

const state = (o: Partial<StopState> = {}): StopState => ({
  entry: "100",
  atr: "3",
  initialStop: "95.50",
  stop: "95.50",
  target: "109.00",
  highest: null,
  trailState: null,
  ...o,
});

describe("stepStop", () => {
  it("does nothing between the stop and the breakeven trigger", () => {
    const r = stepStop(state(), "101")!;
    expect(r.changes).toEqual([]);
    expect(r.stop).toBe("95.50");
    expect(r.trigger).toBeNull();
    expect(r.highest).toBe("101.000000");
  });
  it("moves to breakeven at +1 ATR, then trails 1 ATR below the highest", () => {
    const a = stepStop(state(), "103")!;
    expect(a.trailState).toBe("breakeven");
    expect(a.stop).toBe("100.00");
    expect(a.changes.map((c) => c.kind)).toEqual(["breakeven"]);
    const b = stepStop(state({ stop: a.stop, trailState: a.trailState, highest: a.highest }), "106")!;
    expect(b.stop).toBe("103.00");
    expect(b.trailState).toBe("trailing");
    expect(b.changes.map((c) => c.kind)).toEqual(["trail"]);
  });
  it("never lowers the stop when price falls back", () => {
    const r = stepStop(state({ stop: "103.00", trailState: "trailing", highest: "106" }), "104")!;
    expect(r.stop).toBe("103.00");
    expect(r.changes).toEqual([]);
    expect(r.trigger).toBeNull();
  });
  it("fires stop, trail, target and gap triggers", () => {
    expect(stepStop(state(), "95.50")!.trigger).toBe("stop");
    expect(stepStop(state({ stop: "103.00", trailState: "trailing", highest: "106" }), "102.9")!.trigger).toBe("trail");
    expect(stepStop(state(), "109")!.trigger).toBe("target");
    expect(stepStop(state(), "99", { open: "94", isAfterEntryDay: true })!.trigger).toBe("gap");
    expect(stepStop(state(), "99", { open: "94", isAfterEntryDay: false })!.trigger).toBeNull();
    expect(stepStop(state(), "99", { open: "96", isAfterEntryDay: true })!.trigger).toBeNull();
  });
  it("returns null for an unusable price", () => {
    expect(stepStop(state(), "NaN")).toBeNull();
  });
});

describe("isNewsReversal", () => {
  it("needs a negative direction and conviction of at least 0.6", () => {
    expect(isNewsReversal({ direction: "negative", conviction: 0.6 })).toBe(true);
    expect(isNewsReversal({ direction: "negative", conviction: "0.59" })).toBe(false);
    expect(isNewsReversal({ direction: "neutral", conviction: 0.9 })).toBe(false);
  });
});
