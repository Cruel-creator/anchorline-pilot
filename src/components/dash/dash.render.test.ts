import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { exitsTimeline } from "@/lib/dash/exits";
import { account, SESSIONS, trade } from "@/lib/dash/fixtures";
import { positionViews } from "@/lib/dash/metrics";
import { computeScoreboard } from "@/lib/public/scoreboard";
import { BarChart, HBars, LineChart, MiniBar } from "./charts";
import { ComplianceScoreboard } from "./ComplianceScoreboard";
import { ExitsTimeline } from "./ExitsTimeline";
import { Kpi, PageShell, Pnl } from "./ui";

const TODAY = "2026-12-16";
const board = (acct = account() as ReturnType<typeof account> | null) =>
  computeScoreboard({ account: acct, openTrades: [], closedBreachCount: 0, tradesMissingLink: 0, completedCount: 3, sessions: SESSIONS, todayEt: TODAY });

const LEAK = [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/, /Bearer/, /postgres:\/\//, /sk-[A-Za-z0-9]/, /AIza/];
const textOnly = (html: string) => html.replace(/ href="[^"]*"/g, "").replace(/<[^>]+>/g, " ");

describe("ComplianceScoreboard", () => {
  it("renders all five rows with word, symbol and limit", () => {
    const html = renderToStaticMarkup(createElement(ComplianceScoreboard, { board: board() }));
    for (const k of ["position_cap", "cash", "hold_age", "missing_links", "completed"]) expect(html).toContain(`data-score-row="${k}"`);
    expect(html).toContain("data-scoreboard");
    expect(html).toContain("All safety rules hold");
    expect(html).toContain("3 of 20");
    expect(html).toContain("In progress");
  });
  it("shows Unknown, never Pass, without an account", () => {
    const html = renderToStaticMarkup(createElement(ComplianceScoreboard, { board: board(null) }));
    expect(html).toContain('data-scoreboard-overall="unknown"');
    expect(html).toContain("Unknown");
    expect(html).toContain("Account data unavailable");
    expect(html).not.toMatch(/data-score-row="cash" data-status="pass"/);
  });
});

describe("shared components", () => {
  it("exits timeline: overdue chips are marked and empty state explains itself", () => {
    const pv = positionViews([trade({ symbol: "OLD", exitByDate: "2026-12-14", plannedExitDate: "2026-12-14" }), trade({ id: "2", symbol: "NEW" })], account(), SESSIONS, TODAY);
    const html = renderToStaticMarkup(createElement(ExitsTimeline, { timeline: exitsTimeline(pv, SESSIONS, TODAY), hasPositions: true }));
    expect(html).toContain('data-overdue="true"');
    expect(html).toContain("Overdue");
    expect(html).toContain("OLD");
    expect(html).toContain("Session 1");
    const empty = renderToStaticMarkup(createElement(ExitsTimeline, { timeline: exitsTimeline([], SESSIONS, TODAY), hasPositions: false }));
    expect(empty).toContain("No open positions");
  });
  it("P&L uses sign and colour; zero and null are neutral", () => {
    expect(renderToStaticMarkup(createElement(Pnl, { v: "12.30" }))).toContain("text-pos");
    expect(renderToStaticMarkup(createElement(Pnl, { v: "-12.30" }))).toContain("text-neg");
    expect(renderToStaticMarkup(createElement(Pnl, { v: null }))).toContain("—");
  });
  it("page shell stamps freshness in ET and IST and has no form or button", () => {
    const html = renderToStaticMarkup(createElement(PageShell, { title: "T", asOf: new Date("2026-12-16T15:00:00Z"), now: new Date("2026-12-16T15:02:00Z") }, createElement(Kpi, { label: "NAV", value: "$1", tip: "Net asset value." })));
    expect(html).toContain("data-freshness");
    expect(html).toContain("10:00 ET / 20:30 IST");
    expect(html).toContain("2 min ago");
    expect(html).toContain('role="tooltip"');
    expect(html).not.toMatch(/<form|<button|<input/);
  });
  it("charts carry aria labels, handle empty data and escape labels", () => {
    expect(renderToStaticMarkup(createElement(LineChart, { points: [{ date: "a~start", value: 100000 }, { date: "2026-12-16", value: 100500 }], baseline: 100000, label: "Equity" }))).toContain('aria-label="Equity"');
    expect(renderToStaticMarkup(createElement(LineChart, { points: [], label: "x" }))).toContain("Not enough history");
    expect(renderToStaticMarkup(createElement(BarChart, { bars: [], label: "x" }))).toContain("Nothing to chart");
    const bars = renderToStaticMarkup(createElement(BarChart, { bars: [{ label: "2026-12-15", value: 5 }, { label: "2026-12-16", value: -3 }], label: "P&L", signed: true }));
    expect(bars).toContain("var(--pos)");
    expect(bars).toContain("var(--neg)");
    expect(renderToStaticMarkup(createElement(HBars, { rows: [{ label: "<img src=x onerror=alert(1)>", value: 1 }], label: "x", fmt: String }))).not.toContain("<img");
    expect(renderToStaticMarkup(createElement(MiniBar, { pos: null, stop: null, target: null, last: null }))).toContain("—");
  });
  it("leaks no uuid, email, bearer or key pattern", () => {
    const pv = positionViews([trade({ symbol: "ZZTEST" })], account(), SESSIONS, TODAY);
    const html = renderToStaticMarkup(
      createElement("div", null, createElement(ComplianceScoreboard, { board: board() }), createElement(ExitsTimeline, { timeline: exitsTimeline(pv, SESSIONS, TODAY), hasPositions: true })),
    );
    for (const re of LEAK) expect(textOnly(html)).not.toMatch(re);
  });
});

describe("hero chart and range chips", () => {
  const pts = [{ date: "2026-12-10~start", value: 100000 }, { date: "2026-12-11", value: 100400 }, { date: "2026-12-15", value: 99800 }];
  it("draws an end-point label, a dashed baseline and a no-SPY note, with no form or button", async () => {
    const { HeroChart, RangeChips } = await import("./Hero");
    const html = renderToStaticMarkup(createElement("div", null, createElement(HeroChart, { points: pts, baseline: 100000, label: "Equity" }), createElement(RangeChips, { base: "/owner", range: "1m" })));
    expect(html).toContain("data-hero-chart");
    expect(html).toContain("$99,800");
    expect(html).toContain("stroke-dasharray");
    expect(html).toContain('href="/owner?range=1w"');
    expect(html).toContain('aria-current="true"');
    expect(html).not.toMatch(/<form|<button|<input/);
    expect(renderToStaticMarkup(createElement(HeroChart, { points: [], baseline: 1, label: "x" }))).toContain("Not enough history");
  });
});
