import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { inRollbackTx, type TestDb } from "../../../tests/tradingFixtures";
import { closeDb, createScriptDb } from "@/db/client";
import { reports } from "@/db/tables";
import { FIXTURE_Q4_2026 } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import { createFakeMailer } from "@/lib/mail/fakeMailer";
import type { ReportDb } from "./facts";
import { WeeklyFactsSchema } from "./weekly";
import { runWeeklySummary } from "./weeklyReport";
import { WEEKLY_ROW_KIND, listWeeklyWeekEnds, loadWeeklyRow } from "./weeklyStore";

// Real Neon, fake reader, benchmark and mailer; nothing is sent. Rolled back. Written in the mail slice without
// database credentials: run after merge with `npm run test:int -- weekly`.
const script = createScriptDb();
const SESSIONS = FIXTURE_Q4_2026.map(toSession);
const FRIDAY_AFTER_CLOSE = new Date("2026-11-06T21:45:00Z"); // 16:45 ET
const asDb = (tx: TestDb) => tx as unknown as ReportDb;
const reader = { getAccountSnapshot: async () => ({ equity: "100812.40", cash: "99000", positions: [], asOf: FRIDAY_AFTER_CLOSE }) };
const benchmark = { getReturn: async () => "0.002000" };

afterAll(async () => {
  await script.close();
  await closeDb();
});

describe("weekly summary on Neon (rolled back)", () => {
  it("builds once under the Saturday row date, records skipped_unconfigured, then sends exactly once when configured", async () => {
    await inRollbackTx(script, async (tx) => {
      const db = asDb(tx);
      const mailer = createFakeMailer({ configured: false });
      const o = { db, reader, benchmark, sessions: SESSIONS, baseUrl: "https://pilot.example.test", mailer };

      const a = await runWeeklySummary({ now: FRIDAY_AFTER_CLOSE }, o);
      expect(a).toMatchObject({ weekly: "ok", weekEnd: "2026-11-06", outcome: "built", delivery: "skipped_unconfigured" });
      const [row] = await tx.select().from(reports).where(and(eq(reports.reportDate, "2026-11-07"), eq(reports.kind, WEEKLY_ROW_KIND)));
      expect(row.status).toBe("skipped_unconfigured");
      expect(WeeklyFactsSchema.safeParse(row.factPack).success).toBe(true);
      expect((await loadWeeklyRow(db, "2026-11-06"))?.id).toBe(row.id);
      expect(await listWeeklyWeekEnds(db)).toContain("2026-11-06");

      mailer.setConfigured(true);
      const b = await runWeeklySummary({ now: FRIDAY_AFTER_CLOSE }, o);
      expect(b).toMatchObject({ outcome: "existing", delivery: "sent" });
      const c = await runWeeklySummary({ now: new Date(FRIDAY_AFTER_CLOSE.getTime() + 600_000) }, o);
      expect(c.delivery).toBe("already_sent");
      expect(mailer.sent).toHaveLength(1);
    });
  });

  it("does nothing before the Friday close", async () => {
    await inRollbackTx(script, async (tx) => {
      const out = await runWeeklySummary({ now: new Date("2026-11-06T19:00:00Z") }, { db: asDb(tx), reader, benchmark, sessions: SESSIONS, baseUrl: "https://pilot.example.test", mailer: createFakeMailer() });
      expect(out).toMatchObject({ weekly: "not_closed" });
    });
  });
});
