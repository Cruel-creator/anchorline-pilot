import { describe, expect, it } from "vitest";
import { FIXTURE_Q4_2026 } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import { etDateOf, formatEtIst, formatPct, formatSessionDate, formatSignedUsd, formatUsd, safeHttpUrl } from "@/lib/public/format";
import {
  ReportFactsSchema,
  accountFacts,
  capLines,
  cutText,
  dayOfHold,
  mapOpenLine,
  mapRuleChanges,
  mapTradeLine,
  readAccountFacts,
  windowStartFor,
  type OpenLine,
  type ReportFacts,
  type TradeLine,
  type TradeRow,
} from "./facts";
import { escapeHtml, exitReasonLabel, renderHtml, renderText, reportSubject, safeHref } from "./render";

const SESSIONS = FIXTURE_Q4_2026.map(toSession);
const BASE = "https://pilot.example.test";
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

function row(over: Partial<TradeRow> = {}): TradeRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    symbol: "ZZTEST",
    status: "open",
    headline: "ZZTEST raises full-year outlook",
    url: "https://example.test/a",
    source: "benzinga",
    rationale: "Guidance was raised for the full year.",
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
  };
}

function facts(over: Partial<ReportFacts> = {}): ReportFacts {
  return ReportFactsSchema.parse({
    schemaVersion: 1,
    sessionDate: "2026-11-03",
    previousSessionDate: "2026-11-02",
    windowStart: "2026-11-02T14:30:00.000Z",
    windowEnd: "2026-11-03T13:30:00.000Z",
    generatedAt: "2026-11-03T13:30:00.000Z",
    buildMode: "scheduled",
    degraded: [],
    account: accountFacts({ equity: "100412.50", cash: "99500", positions: [], asOf: new Date("2026-11-03T13:30:00Z") }),
    bought: [],
    sold: [],
    open: [],
    earlier: [],
    closedTotals: { completedTrades: 0, wins: 0, realizedPnlTotal: "0.00" },
    ruleChanges: [],
    activity: { articlesStored: 0, judgements: 0, buyJudgements: 0, signalsQueued: 0 },
    truncated: { bought: 0, sold: 0, earlier: 0 },
    ...over,
  });
}

const closedLine = (i: number, over: Partial<TradeLine> = {}): TradeLine => ({
  ...mapTradeLine(row({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, status: "closed", avgExit: "52.000000", exitAt: new Date("2026-11-03T15:00:00Z"), exitReason: "time", realizedPnl: "20.000000", realizedPnlPct: "0.040000", qtyOpen: 0, headline: `Headline ${i}` })),
  ...over,
});

describe("dayOfHold", () => {
  it.each([
    ["2026-12-22", "2026-12-24", 3], // 24 Dec is an early close, still a session
    ["2026-12-23", "2026-12-28", 3], // 25 Dec holiday and the weekend skipped
    ["2026-12-23", "2026-12-26", 2], // Saturday
    ["2026-12-31", "2027-01-05", 3],
    ["2026-11-05", "2026-11-03", 0], // onDate before entryDate
    ["2026-11-03", "2026-11-03", 1],
  ])("entry %s on %s is day %i", (entry, on, k) => {
    expect(dayOfHold(SESSIONS, entry, on)).toBe(k);
  });
});

describe("windowStartFor", () => {
  it("starts at the previous session's open after the DST change", () => {
    expect(windowStartFor(SESSIONS, "2026-11-03").toISOString()).toBe("2026-11-02T14:30:00.000Z");
  });
  it("uses the open of an early-close previous session", () => {
    expect(windowStartFor(SESSIONS, "2026-11-30").toISOString()).toBe("2026-11-27T14:30:00.000Z");
  });
  it("falls back to midnight ET when no earlier session is in the list", () => {
    expect(windowStartFor(SESSIONS.slice(0, 1), SESSIONS[0].date).toISOString()).toBe("2026-10-26T04:00:00.000Z");
  });
});

describe("account maths and degrade", () => {
  const snap = (equity: string) => ({ equity, cash: "1", positions: [], asOf: new Date("2026-11-03T13:30:00Z") });
  it("computes pnl and return in Decimal", () => {
    expect(accountFacts(snap("100412.50"))).toMatchObject({ pnlVsStart: "412.50", returnPct: "0.004125", startingNav: "100000" });
    expect(accountFacts(snap("99500"))).toMatchObject({ pnlVsStart: "-500.00", returnPct: "-0.005000" });
  });
  it("a throwing reader gives a null account and a degraded marker, and the text says so", async () => {
    const r = await readAccountFacts({ getAccountSnapshot: async () => { throw new Error("down"); } });
    expect(r).toMatchObject({ account: null, snapshot: null, degraded: ["account"] });
    const f = facts({ account: null, degraded: ["account"] });
    expect(renderText(f, { baseUrl: BASE })).toContain("Portfolio value was unavailable");
    expect(renderHtml(f, { baseUrl: BASE })).toContain("Portfolio value was unavailable");
  });
  it("rejects a non-numeric equity as degraded", async () => {
    const r = await readAccountFacts({ getAccountSnapshot: async () => ({ ...snap("abc") }) });
    expect(r.account).toBeNull();
  });
});

describe("open lines", () => {
  const ctx = (position: { qty: string; marketValue: string } | null) => ({ sessions: SESSIONS, sessionDate: "2026-11-03", position });
  it("derives day k of 3, market value and unrealised P&L in Decimal", () => {
    const l = mapOpenLine(row(), ctx({ qty: "10", marketValue: "520.00" }));
    expect(l).toMatchObject({ dayK: 2, dayN: 3, marketValue: "520.00", unrealizedPnl: "20.00", unrealizedPct: "0.040000", plannedExitDate: "2026-11-04" });
  });
  it("gives null market fields when the position is missing", () => {
    const l = mapOpenLine(row(), ctx(null));
    expect(l).toMatchObject({ marketValue: null, unrealizedPnl: null, unrealizedPct: null, dayK: 2 });
  });
  it("covers pending_exit as well as open", () => {
    expect(mapOpenLine(row({ status: "pending_exit" }), ctx(null)).status).toBe("pending_exit");
  });
  it("pro-rates a shared position", () => {
    const l = mapOpenLine(row({ qtyOpen: 5, qty: null }), ctx({ qty: "10", marketValue: "520.00" }));
    expect(l.marketValue).toBe("260.00");
    expect(l.unrealizedPnl).toBe("10.00");
  });
});

describe("caps and mapping", () => {
  it("keeps 25 of 30 and counts the rest", () => {
    const r = capLines(Array.from({ length: 30 }, (_, i) => i), 25);
    expect(r.kept).toHaveLength(25);
    expect(r.omitted).toBe(5);
  });
  it("cuts a 900-character rationale to 400 ending with an ellipsis", () => {
    const l = mapTradeLine(row({ rationale: "x".repeat(900) }));
    expect(l.rationale).toHaveLength(400);
    expect(l.rationale.endsWith("\u2026")).toBe(true);
    expect(cutText("short")).toBe("short");
  });
  it.each(["javascript:alert(1)", "", "   ", "data:text/html,x", "//evil.test/x"])("news url %j gives null", (u) => {
    expect(mapTradeLine(row({ url: u })).newsUrl).toBeNull();
  });
  it("keeps an https url and keeps money as strings", () => {
    const l = mapTradeLine(row({ status: "closed", avgExit: "52.5", exitAt: new Date("2026-11-03T15:00:00Z"), realizedPnl: "25.000000", realizedPnlPct: "0.050000" }));
    expect(l).toMatchObject({ newsUrl: "https://example.test/a", entryPrice: "50.00", exitPrice: "52.50", pnl: "25.00", pnlPct: "0.050000", qty: "10" });
    expect(typeof l.pnl).toBe("string");
  });
  it("maps a null quantity and null prices without throwing", () => {
    expect(mapTradeLine(row({ qty: null, avgEntry: null }))).toMatchObject({ qty: null, entryPrice: null });
  });
});

describe("rule changes", () => {
  const base = { version: 2, effectiveFrom: new Date("2026-11-03T01:00:00Z"), createdBy: "email", sourceEmailId: "e1" };
  it("keeps only versions from an email and never the seeded v1", () => {
    const out = mapRuleChanges([
      { ...base, version: 1, sourceEmailId: null, createdBy: "system", diff: null },
      { ...base, diff: { max_position_pct: { from: 10, to: 8 }, conviction_threshold: 1 } },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ version: 2, changedKeys: ["conviction_threshold", "max_position_pct"] });
  });
  it.each([[null], [[1, 2]], ["text"], [5]])("diff shape %j gives no keys", (diff) => {
    expect(mapRuleChanges([{ ...base, diff }])[0].changedKeys).toEqual([]);
  });
  it("never keeps an address in createdBy", () => {
    expect(mapRuleChanges([{ ...base, createdBy: "someone@example.test", diff: {} }])[0].createdBy).not.toMatch(EMAIL_RE);
  });
});

describe("renderers", () => {
  it("escapeHtml encodes the five significant characters", () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
  });
  it.each([
    ["https://example.test/a", "https://example.test/a"],
    ["  HTTP://Example.test/a  ", "HTTP://Example.test/a"],
    ["HtTpS://example.test", "HtTpS://example.test"],
  ])("safeHref accepts %j", (input, out) => {
    expect(safeHref(input)).toBe(out);
  });
  it.each(["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "mailto:a@b.test", "//evil.test", "/relative", "", "https://exa mple.test"])(
    "safeHref rejects %j",
    (input) => {
      expect(safeHref(input)).toBeNull();
    },
  );
  it("escapes a script headline in HTML and keeps it verbatim in text", () => {
    const f = facts({ bought: [mapTradeLine(row({ headline: "<script>alert(1)</script>" }))] });
    const html = renderHtml(f, { baseUrl: BASE });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(renderText(f, { baseUrl: BASE })).toContain("<script>alert(1)</script>");
  });
  it("escapes a quote that tries to break out of an href", () => {
    const f = facts({ bought: [{ ...mapTradeLine(row()), newsUrl: 'https://x.test/a"onmouseover="alert(1)' }] });
    const html = renderHtml(f, { baseUrl: BASE });
    expect(html).toContain("&quot;onmouseover=&quot;");
    expect(html).not.toContain('"onmouseover="');
  });
  it("shows headline, news link and trace link in both text and HTML", () => {
    const line = mapTradeLine(row());
    const f = facts({ bought: [line] });
    for (const out of [renderText(f, { baseUrl: BASE }), renderHtml(f, { baseUrl: BASE })]) {
      expect(out).toContain("ZZTEST raises full-year outlook");
      expect(out).toContain("https://example.test/a");
      expect(out).toContain(`${BASE}/trades/${line.tradeId}`);
      expect(out).toContain(`${BASE}/reports/2026-11-03`);
    }
  });
  it("omits a news link that is not http or https and says so", () => {
    const f = facts({ bought: [{ ...mapTradeLine(row()), newsUrl: "javascript:alert(1)" }] });
    const out = renderHtml(f, { baseUrl: BASE });
    expect(out).not.toContain("javascript:");
    expect(out).toContain("link unavailable");
  });
  it("says the quiet-day sentence when nothing was bought or sold", () => {
    expect(renderText(facts(), { baseUrl: BASE })).toContain("No trades were opened or closed since the previous session's open");
    expect(renderText(facts({ bought: [mapTradeLine(row())] }), { baseUrl: BASE })).not.toContain("No trades were opened or closed");
  });
  it("walks every section with an explicit empty state", () => {
    const t = renderText(facts(), { baseUrl: BASE });
    for (const h of ["Portfolio", "Bought since", "Sold since", "Open positions", "Earlier outcomes", "Rule changes", "Research activity"]) expect(t).toContain(h);
    expect(t).toContain("None since the last report.");
    expect(t).toContain("No open positions.");
  });
  it("shows the generated time in ET and IST and the day k of 3 line", () => {
    const f = facts({ open: [mapOpenLine(row(), { sessions: SESSIONS, sessionDate: "2026-11-03", position: null })] });
    const t = renderText(f, { baseUrl: BASE });
    expect(t).toContain("08:30 ET");
    expect(t).toContain("19:00 IST");
    expect(t).toContain("Day 2 of 3");
    expect(t).toContain("hard deadline 2026-11-04");
  });
  it("prints exit reasons as plain words and escapes unknown ones", () => {
    expect(exitReasonLabel("time", false)).toBe("time exit");
    expect(exitReasonLabel("deadline", false)).toBe("deadline exit");
    expect(exitReasonLabel("overdue", true)).toBe("overdue exit (breach)");
    const f = facts({ sold: [closedLine(1, { exitReason: "<b>weird</b>" })] });
    expect(renderHtml(f, { baseUrl: BASE })).toContain("&lt;b&gt;weird&lt;/b&gt;");
  });
  it("reportSubject carries the Delayed prefix only when delayed", () => {
    expect(reportSubject({ sessionDate: "2026-12-16" })).toBe("Anchorline pre-open report: Wed 16 Dec 2026");
    expect(reportSubject({ sessionDate: "2026-12-16" }, { delayed: true })).toBe("[Delayed] Anchorline pre-open report: Wed 16 Dec 2026");
    expect(renderHtml(facts(), { baseUrl: BASE, delayed: true })).toContain("Delayed:");
    expect(renderHtml(facts(), { baseUrl: BASE })).not.toContain("Delayed:");
  });
  it("banners a manual build", () => {
    expect(renderText(facts({ buildMode: "script" }), { baseUrl: BASE })).toContain("Built manually");
    expect(renderText(facts(), { baseUrl: BASE })).not.toContain("Built manually");
  });
  it("shows an 'and N more' line with a trades link when capped", () => {
    const t = renderText(facts({ truncated: { bought: 5, sold: 0, earlier: 0 } }), { baseUrl: BASE });
    expect(t).toContain("and 5 more");
    expect(t).toContain(`${BASE}/trades`);
  });
  it("keeps maximum-size facts under 90,000 HTML characters", () => {
    const long = "x".repeat(900);
    const url = `https://example.test/${"p".repeat(150)}`;
    const mk = (i: number) => ({ ...closedLine(i, { rationale: cutText(long), newsUrl: url, headline: "H".repeat(120) }) });
    const open: OpenLine[] = Array.from({ length: 20 }, (_, i) =>
      mapOpenLine(row({ id: `00000000-0000-4000-8000-9${String(i).padStart(11, "0")}`, rationale: long, url, headline: "H".repeat(120) }), { sessions: SESSIONS, sessionDate: "2026-11-03", position: { qty: "10", marketValue: "520" } }),
    );
    const f = facts({
      bought: Array.from({ length: 25 }, (_, i) => mk(100 + i)),
      sold: Array.from({ length: 25 }, (_, i) => mk(200 + i)),
      earlier: Array.from({ length: 10 }, (_, i) => mk(300 + i)),
      open,
    });
    expect(renderHtml(f, { baseUrl: BASE }).length).toBeLessThan(90_000);
  });
  it("never prints an email address in either rendering", () => {
    const f = facts({ bought: [mapTradeLine(row())], ruleChanges: mapRuleChanges([{ version: 2, effectiveFrom: new Date("2026-11-03T01:00:00Z"), createdBy: "someone@example.test", sourceEmailId: "e", diff: { a: 1 } }]) });
    expect(renderText(f, { baseUrl: BASE })).not.toMatch(EMAIL_RE);
    expect(renderHtml(f, { baseUrl: BASE })).not.toMatch(EMAIL_RE);
  });
  it("HTML uses no external resources", () => {
    const html = renderHtml(facts({ bought: [mapTradeLine(row())] }), { baseUrl: BASE });
    expect(html).not.toMatch(/<(img|script|link|iframe)\b/i);
    expect(html).not.toMatch(/src=/i);
  });
});

describe("fact pack schema", () => {
  it("strips unknown keys", () => {
    const f = ReportFactsSchema.parse({ ...facts(), secret: "x", account: { ...facts().account, token: "t" } });
    expect("secret" in f).toBe(false);
    expect(f.account && "token" in f.account).toBe(false);
  });
  it("rejects another schemaVersion", () => {
    expect(ReportFactsSchema.safeParse({ ...facts(), schemaVersion: 2 }).success).toBe(false);
  });
  it("keeps money as strings", () => {
    const f = facts();
    expect(typeof f.account?.equity).toBe("string");
    expect(typeof f.closedTotals.realizedPnlTotal).toBe("string");
    expect(ReportFactsSchema.safeParse({ ...facts(), closedTotals: { completedTrades: 0, wins: 0, realizedPnlTotal: 5 } }).success).toBe(false);
  });
});

describe("format helpers", () => {
  it("formats money with Decimal and separators", () => {
    expect(formatUsd("1234.5")).toBe("$1,234.50");
    expect(formatUsd("-12.3")).toBe("-$12.30");
    expect(formatUsd("1234567.005")).toBe("$1,234,567.01");
    expect(formatUsd("-0.001")).toBe("$0.00");
    expect(formatSignedUsd("12.3")).toBe("+$12.30");
    expect(formatSignedUsd("-12.3")).toBe("-$12.30");
    expect(formatSignedUsd("0")).toBe("$0.00");
  });
  it("formats a fraction as a signed percentage", () => {
    expect(formatPct("0.0123")).toBe("+1.23%");
    expect(formatPct("-0.005")).toBe("-0.50%");
    expect(formatPct("0")).toBe("0.00%");
  });
  it("formats ET and IST explicitly", () => {
    const f = formatEtIst(new Date("2026-12-16T13:30:00Z"));
    expect(f.et).toBe("Wed 16 Dec 2026, 08:30 ET");
    expect(f.ist).toBe("Wed 16 Dec 2026, 19:00 IST");
    expect(f.both).toBe(`${f.et} / ${f.ist}`);
  });
  it("takes the ET calendar date, not the process date", () => {
    expect(etDateOf(new Date("2026-12-16T03:30:00Z"))).toBe("2026-12-15");
    expect(etDateOf(new Date("2026-12-16T13:30:00Z"))).toBe("2026-12-16");
    expect(formatSessionDate("2026-12-16")).toBe("Wed 16 Dec 2026");
  });
  it("safeHttpUrl handles null", () => {
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
  });
});
