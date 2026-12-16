import { ReportFactsSchema, accountFacts, type OpenLine, type ReportFacts, type TradeLine } from "@/lib/reports/facts";

// Fact-pack fixtures for the writer tests. Synthetic symbols only.

export const BASE = "https://pilot.example.test";

export const line = (n: number, over: Partial<TradeLine> = {}): TradeLine => ({
  tradeId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  symbol: `ZZ${String.fromCharCode(64 + n)}`,
  status: "open",
  headline: `ZZ${String.fromCharCode(64 + n)} raises full-year outlook`,
  newsUrl: `https://news.example.test/a${n}`,
  source: "Benzinga",
  rationale: "Guidance was raised for the full year and the stock had not moved yet.",
  conviction: "0.900",
  qty: "10",
  entryPrice: "50.00",
  entryAt: "2026-11-02T15:10:00.000Z",
  exitPrice: null,
  exitAt: null,
  exitReason: null,
  pnl: null,
  pnlPct: null,
  breach: false,
  ...over,
});

export const openLine = (n: number, over: Partial<OpenLine> = {}): OpenLine => ({
  ...line(n),
  dayK: 2,
  dayN: 3,
  plannedExitDate: "2026-11-04",
  exitByDate: "2026-11-05",
  marketValue: "520.00",
  unrealizedPnl: "20.00",
  unrealizedPct: "0.040000",
  ...over,
});

export function busyFacts(over: Partial<ReportFacts> = {}): ReportFacts {
  return ReportFactsSchema.parse({
    schemaVersion: 1,
    sessionDate: "2026-11-03",
    previousSessionDate: "2026-11-02",
    windowStart: "2026-11-02T14:30:00.000Z",
    windowEnd: "2026-11-03T13:30:00.000Z",
    generatedAt: "2026-11-03T13:30:00.000Z",
    buildMode: "scheduled",
    degraded: [],
    account: accountFacts({ equity: "100812.40", cash: "99000", positions: [], asOf: new Date("2026-11-03T13:30:00Z") }),
    bought: [line(1), line(2, { qty: "42", entryPrice: "131.20" })],
    sold: [
      line(3, {
        status: "closed",
        exitPrice: "52.00",
        exitAt: "2026-11-03T15:00:00.000Z",
        exitReason: "time",
        pnl: "20.00",
        pnlPct: "0.040000",
      }),
    ],
    open: [openLine(1)],
    earlier: [],
    closedTotals: { completedTrades: 1, wins: 1, realizedPnlTotal: "20.00" },
    ruleChanges: [],
    activity: { articlesStored: 120, judgements: 14, buyJudgements: 2, signalsQueued: 2 },
    truncated: { bought: 0, sold: 0, earlier: 0 },
    ...over,
  });
}

export function quietFacts(): ReportFacts {
  return busyFacts({
    bought: [],
    sold: [],
    open: [],
    closedTotals: { completedTrades: 0, wins: 0, realizedPnlTotal: "0.00" },
    activity: { articlesStored: 87, judgements: 9, buyJudgements: 0, signalsQueued: 0 },
  });
}
