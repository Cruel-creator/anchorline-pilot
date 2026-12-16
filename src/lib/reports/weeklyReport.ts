import { getDb } from "@/db/client";
import type { ReportMailer } from "@/lib/mail/mailer";
import { createReportMailer } from "@/lib/mail/select";
import type { AccountReader } from "@/lib/public/account";
import { etDateOf } from "@/lib/public/format";
import { publicUrl } from "@/lib/publicUrl";
import type { Session } from "@/lib/calendar/sessions";
import { createAlpacaBenchmark, type BenchmarkReader } from "./benchmark";
import { createDefaultReader, loadReportSessions } from "./dailyReport";
import { createPgDeliveryStore, deliverReport, type ComposedEmail, type DeliveryRow, type DeliveryStore } from "./deliver";
import type { ReportDb } from "./facts";
import { WeeklyFactsSchema, buildWeeklyFacts, weekEndFor } from "./weekly";
import { renderWeeklyEmail } from "./weeklyEmail";
import { WEEKLY_ROW_KIND, ensureWeekly, weeklyRowDate } from "./weeklyStore";

// weekly-summary handler core (spec 12.6). Friday 16:45 ET: build and store the week's facts once, then deliver
// through the same exactly-once state machine as the pre-open report. The week ends on the last session on or
// before today within the current Monday to Sunday week, so a holiday Friday still produces a summary.

export interface WeeklyOverrides {
  db?: ReportDb;
  reader?: AccountReader;
  benchmark?: BenchmarkReader;
  sessions?: Session[];
  baseUrl?: string;
  mailer?: ReportMailer;
  store?: DeliveryStore;
  includeTestRows?: boolean;
  retryAmbiguous?: boolean;
}

export function createWeeklyCompose(baseUrl: string) {
  return async (row: DeliveryRow): Promise<ComposedEmail> => {
    const facts = WeeklyFactsSchema.parse(row.factPack);
    const e = renderWeeklyEmail(facts, { baseUrl });
    return { ...e, writer: "template" };
  };
}

export async function runWeeklySummary(ctx: { now: Date }, o: WeeklyOverrides = {}): Promise<Record<string, unknown>> {
  const db = o.db ?? (getDb() as unknown as ReportDb);
  const today = etDateOf(ctx.now);
  const sessions = o.sessions ?? (await loadReportSessions(db, today));
  const end = weekEndFor(sessions, today);
  if (!end) return { weekly: "no_session", today };
  if (end.date === today && ctx.now.getTime() < end.closeUtc.getTime()) return { weekly: "not_closed", weekEnd: end.date };

  const baseUrl = o.baseUrl ?? publicUrl("/").replace(/\/+$/, "");
  const { outcome, row } = await ensureWeekly(db, ctx.now, end.date, async () => {
    const facts = await buildWeeklyFacts(
      { db, reader: o.reader ?? createDefaultReader(), benchmark: o.benchmark ?? createAlpacaBenchmark(), sessions, now: ctx.now },
      { weekEnd: end.date, includeTestRows: o.includeTestRows },
    );
    const e = renderWeeklyEmail(facts, { baseUrl });
    return { factPack: facts, text: e.text, html: e.html };
  });

  const mailer = o.mailer ?? createReportMailer();
  const delivered = await deliverReport(
    { store: o.store ?? createPgDeliveryStore(db), mailer, now: ctx.now, compose: createWeeklyCompose(baseUrl) },
    { reportDate: weeklyRowDate(end.date), kind: WEEKLY_ROW_KIND, openUtc: null, retryAmbiguous: o.retryAmbiguous },
  );
  const stats = {
    weekly: "ok",
    weekEnd: end.date,
    outcome,
    status: delivered.status,
    delivery: delivered.delivery,
    attempts: delivered.attempts,
    mailConfigured: mailer.check().ok,
    stored: row.status,
  };
  if (delivered.delivery === "failed") throw new Error(`DELIVERY_FAILED: attempt ${delivered.attempts} of the weekly email failed`);
  return stats;
}
