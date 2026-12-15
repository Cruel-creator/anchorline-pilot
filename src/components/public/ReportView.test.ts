import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FIXTURE_Q4_2026 } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import { ReportFactsSchema, accountFacts, mapOpenLine, mapTradeLine, type TradeRow } from "@/lib/reports/facts";
import { ReportSections } from "./ReportView";

const SESSIONS = FIXTURE_Q4_2026.map(toSession);
const row = (over: Partial<TradeRow> = {}): TradeRow => ({
  id: "11111111-1111-4111-8111-111111111111",
  symbol: "ZZTEST",
  status: "open",
  headline: "ZZTEST raises outlook",
  url: "https://example.test/a",
  source: "benzinga",
  rationale: "Guidance was raised.",
  conviction: "0.900",
  qty: "10",
  avgEntry: "50.000000",
  entryAt: new Date("2026-11-02T15:10:00Z"),
  avgExit: null,
  exitAt: null,
  exitReason: null,
  realizedPnl: null,
  realizedPnlPct: null,
  breach: false,
  qtyOpen: 10,
  plannedExitDate: "2026-11-04",
  exitByDate: "2026-11-04",
  ...over,
});

function html(over: Record<string, unknown> = {}) {
  const facts = ReportFactsSchema.parse({
    schemaVersion: 1,
    sessionDate: "2026-11-03",
    previousSessionDate: "2026-11-02",
    windowStart: "2026-11-02T14:30:00.000Z",
    windowEnd: "2026-11-03T13:30:00.000Z",
    generatedAt: "2026-11-03T13:30:00.000Z",
    buildMode: "scheduled",
    degraded: [],
    account: accountFacts({ equity: "100412.50", cash: "99500", positions: [], asOf: new Date("2026-11-03T13:30:00Z") }),
    bought: [mapTradeLine(row())],
    sold: [],
    open: [mapOpenLine(row(), { sessions: SESSIONS, sessionDate: "2026-11-03", position: { qty: "10", marketValue: "520" } })],
    earlier: [],
    closedTotals: { completedTrades: 0, wins: 0, realizedPnlTotal: "0.00" },
    ruleChanges: [],
    activity: { articlesStored: 3, judgements: 2, buyJudgements: 1, signalsQueued: 1 },
    truncated: { bought: 0, sold: 0, earlier: 0 },
    ...over,
  });
  return renderToStaticMarkup(createElement(ReportSections, { facts }));
}

describe("public report sections", () => {
  it("renders portfolio, day k of 3 and a relative trace link", () => {
    const out = html();
    expect(out).toContain("$100,412.50");
    expect(out).toContain("+$412.50");
    expect(out).toContain("Day 2 of 3");
    expect(out).toContain('href="/trades/11111111-1111-4111-8111-111111111111"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
  });
  it("never links a non-http news url and escapes markup", () => {
    const out = html({ bought: [{ ...mapTradeLine(row({ headline: "<img src=x onerror=1>" })), newsUrl: "javascript:alert(1)" }] });
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });
  it("says portfolio value was unavailable when degraded", () => {
    expect(html({ account: null, degraded: ["account"] })).toContain("Portfolio value was unavailable");
  });
  it("prints no email address and no bare database id in visible text", () => {
    const text = html().replace(/<[^>]*>/g, " ");
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });
});
