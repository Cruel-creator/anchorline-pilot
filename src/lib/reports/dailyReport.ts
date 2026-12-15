import { getDb } from "@/db/client";
import { getAlpaca } from "@/lib/alpaca/client";
import { ensureCalendarYears, loadSessions } from "@/lib/calendar/repository";
import type { Session } from "@/lib/calendar/sessions";
import { createBrokerAccountReader, type AccountReader } from "@/lib/public/account";
import { etDateOf } from "@/lib/public/format";
import { publicUrl } from "@/lib/publicUrl";
import { createAlpacaBroker } from "@/lib/trading/broker";
import type { ReportDb } from "./facts";
import { ensureReport } from "./store";

// daily-report handler core (RPT-02, D-07). Both schedules (08:30 and the 09:00 catch-up) reach this one function.
// It builds and stores the report once per session date. Delivery is plan 03-03; nothing is sent from here.

export interface DailyReportCtx {
  now: Date;
  deadline?: AbortSignal;
}

export interface DailyReportOverrides {
  db?: ReportDb;
  reader?: AccountReader;
  sessions?: Session[];
  baseUrl?: string;
  includeTestRows?: boolean;
}

const DAY_MS = 86_400_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Sessions from 21 days before to 1 day after the date. Fetches Alpaca's calendar only when a year is not cached. */
export async function loadReportSessions(db: ReportDb, sessionDate: string): Promise<Session[]> {
  const mid = new Date(`${sessionDate}T12:00:00Z`);
  const from = ymd(new Date(mid.getTime() - 21 * DAY_MS));
  const to = ymd(new Date(mid.getTime() + DAY_MS));
  try {
    return await loadSessions(db, from, to);
  } catch (err) {
    if (!(err instanceof Error) || err.message !== "CALENDAR_NOT_LOADED") throw err;
    const years: number[] = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y += 1) years.push(y);
    await ensureCalendarYears(getDb(), getAlpaca(), years);
    return loadSessions(db, from, to);
  }
}

/** A read-only account reader that builds its broker on first use, so a missing or bad credential degrades the report. */
export function createDefaultReader(): AccountReader {
  return {
    getAccountSnapshot: () => createBrokerAccountReader(createAlpacaBroker({ writesAllowed: false })).getAccountSnapshot(),
  };
}

export async function runDailyReport(ctx: DailyReportCtx, overrides: DailyReportOverrides = {}): Promise<Record<string, unknown>> {
  const db = overrides.db ?? (getDb() as unknown as ReportDb);
  const sessionDate = etDateOf(ctx.now);
  const sessions = overrides.sessions ?? (await loadReportSessions(db, sessionDate));
  if (!sessions.some((s) => s.date === sessionDate)) return { report: "not_a_session", sessionDate };

  const baseUrl = overrides.baseUrl ?? publicUrl("/").replace(/\/+$/, "");
  const reader = overrides.reader ?? createDefaultReader();
  const { outcome, row } = await ensureReport(
    { db, reader, sessions, now: ctx.now, baseUrl },
    { sessionDate, buildMode: "scheduled", includeTestRows: overrides.includeTestRows },
  );
  const facts = (row.factPack ?? null) as { degraded?: string[]; bought?: unknown[]; sold?: unknown[]; open?: unknown[] } | null;
  return {
    report: "ok",
    sessionDate,
    outcome,
    status: row.status,
    degraded: facts?.degraded ?? [],
    bought: facts?.bought?.length ?? 0,
    sold: facts?.sold?.length ?? 0,
    open: facts?.open?.length ?? 0,
  };
}
