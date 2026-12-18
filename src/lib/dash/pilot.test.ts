import { expect, it } from "vitest";
import { inPilot, periodChange } from "./pilot";

const closes = [{date:"2026-12-16", equity:"100900"}, {date:"2026-12-17", equity:"101300"}];
it("distinguishes daily return from pilot week", () => {
  expect(periodChange(closes, closes, "101574.64", "2026-12-18", "100000")).toBe("274.64");
  expect(periodChange([], null, "101574.64", "2026-12-14", "100000")).toBe("1574.64");
});
it("does not replace a missing close with stale data or start capital", () => {
  expect(periodChange(closes.slice(0,1), closes, "101574", "2026-12-18", 100000)).toBeNull();
  expect(periodChange(closes, null, "101574", "2026-12-18", 100000)).toBeNull();
  expect(periodChange(closes, closes, null, "2026-12-14", 100000)).toBeNull();
});
it("counts only round trips within the assessment dates", () => {
  expect(inPilot("2026-12-14","2026-12-18")).toBe(true);
  expect(inPilot("2026-12-17","2026-12-21")).toBe(false);
  expect(inPilot("2026-12-11","2026-12-14")).toBe(false);
  expect(inPilot("2026-12-18",null)).toBe(false);
});
