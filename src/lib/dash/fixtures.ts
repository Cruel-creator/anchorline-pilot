import { FIXTURE_Q4_2026 } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import type { AccountSnapshot } from "@/lib/public/account";
import type { TradeRec } from "./book";

// Offline fixtures shared by the dashboard unit and render tests. Never imported by application code.
export const SESSIONS = FIXTURE_Q4_2026.map(toSession);

export function trade(over: Partial<TradeRec> = {}): TradeRec {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    symbol: "ZZTEST",
    status: "open",
    headline: "ZZTEST raises full-year outlook",
    url: "https://example.test/a",
    source: "benzinga",
    catalyst: "guidance",
    conviction: "0.900",
    rationale: "Guidance was raised above consensus.",
    qty: "10",
    qtyOpen: 10,
    avgEntry: "50.000000",
    entryAt: new Date("2026-12-14T15:10:00Z"),
    avgExit: null,
    exitAt: null,
    exitReason: null,
    realizedPnl: null,
    realizedPnlPct: null,
    breach: false,
    plannedExitDate: "2026-12-16",
    exitByDate: "2026-12-16",
    createdAt: new Date("2026-12-14T15:00:00Z"),
    newsItemId: "22222222-2222-4222-8222-222222222222",
    sector: "Technology",
    stop: "47.00",
    target: "56.00",
    trail: null,
    ...over,
  };
}

export function account(over: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    equity: "100000",
    cash: "99500",
    positions: [{ symbol: "ZZTEST", qty: "10", marketValue: "520" }],
    asOf: new Date("2026-12-16T15:00:00Z"),
    ...over,
  };
}
