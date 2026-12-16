import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { account, SESSIONS, trade } from "@/lib/dash/fixtures";
import { positionViews } from "@/lib/dash/metrics";
import type { TraceView, TradeListRow } from "@/lib/public/trades";
import { PositionsTable, TradeBlotter } from "./Blotters";
import { TradeListTable } from "./TradeListTable";
import { TradeTraceView } from "./TradeTraceView";

const QUOTE = "raises full-year revenue guidance to a record";
function view(over: Partial<TraceView> = {}): TraceView {
  return {
    trade: {
      symbol: "ZZTEST",
      statusKey: "closed",
      statusLabel: "Closed",
      qty: "10.000000",
      entryAt: new Date("2026-12-14T15:10:00Z"),
      avgEntry: "50.000000",
      exitByDate: "2026-12-17",
      plannedExitDate: "2026-12-16",
      exitAt: new Date("2026-12-16T15:10:00Z"),
      avgExit: "52.000000",
      exitReason: "time",
      realizedPnl: "20.000000",
      realizedPnlPct: "0.040000",
      breach: false,
      rationale: "Guidance raised above consensus.",
      dayK: null,
      dayN: null,
    },
    news: {
      headline: "ZZTEST raises outlook",
      summary: `The company ${QUOTE} on Tuesday.`,
      source: "benzinga",
      author: "A. Writer",
      publishedAt: new Date("2026-12-14T14:00:00Z"),
      url: "https://example.test/a",
      snapshot: `Long text. ${QUOTE}. More text.`,
      snapshotTruncated: true,
    },
    judgement: { decision: "BUY", conviction: "0.900", catalystType: "guidance", evidenceQuote: QUOTE, reason: "Raised guidance is a clear positive.", model: "gemini-3.5-flash-lite", promptVersion: "v1" },
    signal: { conviction: "0.900", trustMultiplier: "1.000000", score: "0.900000", threshold: "0.650000", extras: [{ key: "catalyst_type", value: "guidance" }] },
    gates: [
      { name: "cap", passed: true, value: "0.05", limit: "0.10", note: "" },
      { name: "cash_room", passed: false, value: "-1", limit: "0", note: "no room" },
    ],
    rule: { version: 3, effectiveFrom: new Date("2026-12-10T00:00:00Z"), config: [{ key: "min_score", value: "0.65" }] },
    orders: [
      {
        orderRef: "anc-evt1-buy",
        side: "buy",
        type: "limit",
        tif: "day",
        qty: 10,
        limitPrice: "50.100000",
        status: "filled",
        filledQty: "10.000000",
        filledAvgPrice: "50.000000",
        submittedAt: new Date("2026-12-14T15:09:00Z"),
        fills: [{ time: new Date("2026-12-14T15:10:00Z"), qty: "10.000000", price: "50.000000" }],
      },
    ],
    riskProfile: [],
    stopHistory: [],
    ...over,
  };
}
const render = (v: TraceView) => renderToStaticMarkup(createElement(TradeTraceView, { view: v }));
const textOnly = (html: string) => html.replace(/ href="[^"]*"/g, "").replace(/<[^>]+>/g, " ");

describe("TradeTraceView", () => {
  it("renders every step with the headline, quote, score, gates, rule, order and fill", () => {
    const html = render(view());
    for (const s of ["data-trade-trace", 'data-trade-status="closed"', "ZZTEST raises outlook", QUOTE, "Raised guidance is a clear positive.", "0.900", "cash room", "✗ Fail", "Version", "anc-evt1-buy", "$50.00", "Excerpt cut to the first 3,000 characters", "time exit"]) {
      expect(html).toContain(s);
    }
    expect(html).toContain("<mark");
    expect(html).toContain("Result");
    expect(html).toContain('rel="noopener noreferrer"');
  });
  it("shows explicit empties for absent risk profile, gates and judgement", () => {
    const html = render(view({ gates: [], judgement: null, signal: null, rule: null, orders: [] }));
    expect(html).toContain("No gate results recorded for this trade");
    expect(html).toContain("No judgement is linked");
    expect(html).toContain("No order has been placed");
    expect(html).toContain("Stop history: —");
    expect(html).toContain("risk profile recorded for this trade: —");
  });
  it("escapes a script-bearing headline and drops a javascript: link", () => {
    const html = render(view({ news: { ...view().news, headline: "<img src=x onerror=alert(1)>", url: null } }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain("no usable link stored");
  });
  it("has no form, button or input and leaks no id, email or secret pattern", () => {
    const html = render(view());
    expect(html).not.toMatch(/<form|<button|<input/);
    const t = textOnly(html);
    for (const re of [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/, /Bearer/, /postgres:\/\//, /sk-[A-Za-z0-9]/, /AIza/]) expect(t).not.toMatch(re);
  });
  it("open trades show day k of 3 and a not-sold note", () => {
    const html = render(view({ trade: { ...view().trade, statusKey: "open", statusLabel: "Open", dayK: 2, dayN: 3, realizedPnl: null, avgExit: null, exitAt: null } }));
    expect(html).toContain("Day 2 of 3");
    expect(html).toContain("Not sold yet");
  });
});

describe("blotters", () => {
  it("positions table shows stop-to-target bar, day chip and an empty state", () => {
    const pv = positionViews([trade()], account(), SESSIONS, "2026-12-16");
    const html = renderToStaticMarkup(createElement(PositionsTable, { rows: pv }));
    expect(html).toContain("data-position=\"ZZTEST\"");
    expect(html).toContain("Day 3 of 3");
    expect(html).toContain("47.00");
    expect(renderToStaticMarkup(createElement(PositionsTable, { rows: [] }))).toContain("No open positions");
  });
  it("trade blotter rows expand and link to the permalink; the javascript: url yields no anchor", () => {
    const rows = [trade({ id: "11111111-1111-4111-8111-111111111111", status: "closed", realizedPnl: "5.00", exitReason: "stop", url: "javascript:alert(1)" })];
    const html = renderToStaticMarkup(createElement(TradeBlotter, { rows }));
    expect(html).toContain("<details");
    expect(html).toContain("/trades/11111111-1111-4111-8111-111111111111");
    expect(html).not.toMatch(/href="javascript:/);
    expect(renderToStaticMarkup(createElement(TradeBlotter, { rows: [] }))).toContain("No trades yet.");
  });
  it("trade list marks a missing link and shows a Trace link", () => {
    const row: TradeListRow = {
      tradeId: "11111111-1111-4111-8111-111111111111",
      symbol: "ZZTEST",
      status: "open",
      statusLabel: "Open",
      headline: "H",
      catalyst: null,
      source: null,
      entryAt: null,
      qty: null,
      avgEntry: null,
      exitByDate: null,
      exitReason: null,
      realizedPnl: null,
      realizedPnlPct: null,
      hasLink: false,
    };
    const html = renderToStaticMarkup(createElement(TradeListTable, { rows: [row], links: new Map() }));
    expect(html).toContain("✗ missing");
    expect(html).toContain("Trace");
  });
});
