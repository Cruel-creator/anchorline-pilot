import { describe, expect, it } from "vitest";
import { earningsBlocks, looksLikeEarningsPreview, newsHeuristicEarnings } from "./earnings";

const now = new Date("2026-12-16T15:00:00Z");
const n = (headline: string, hoursAgo = 2) => ({ headline, summary: null, publishedAt: new Date(now.getTime() - hoursAgo * 3_600_000) });

describe("earnings heuristic", () => {
  it("separates previews from results", () => {
    expect(looksLikeEarningsPreview("ACME to report earnings tomorrow after the bell")).toBe(true);
    expect(looksLikeEarningsPreview("Earnings preview: what to expect from ACME")).toBe(true);
    expect(looksLikeEarningsPreview("ACME beats estimates, raises guidance")).toBe(false);
  });
  it("flags a preview in the last 5 days and ignores old or unrelated headlines", async () => {
    expect((await newsHeuristicEarnings.check({ symbol: "ACME", now, news: [n("ACME to report earnings Thursday")] })).soon).toBe(true);
    expect((await newsHeuristicEarnings.check({ symbol: "ACME", now, news: [n("ACME to report earnings Thursday", 200)] })).soon).toBe(false);
    expect((await newsHeuristicEarnings.check({ symbol: "ACME", now, news: [n("ACME opens new plant")] })).soon).toBe(false);
  });
  it("lets an earnings-result catalyst through but blocks other catalysts", () => {
    const soon = { status: "ok" as const, soon: true, source: "news_heuristic", evidence: "x" };
    expect(earningsBlocks(soon, "guidance", "ACME raises outlook")).toBe(true);
    expect(earningsBlocks(soon, "earnings", "ACME beats Q3 estimates")).toBe(false);
    expect(earningsBlocks({ ...soon, status: "unavailable" }, "guidance", "x")).toBe(false);
  });
});
