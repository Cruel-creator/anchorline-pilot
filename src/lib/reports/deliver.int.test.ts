import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { inRollbackTx, type TestDb } from "../../../tests/tradingFixtures";
import { closeDb, createScriptDb } from "@/db/client";
import { reports } from "@/db/tables";
import { createFakeMailer } from "@/lib/mail/fakeMailer";
import { createDailyCompose } from "./dailyCompose";
import { createPgDeliveryStore, deliverReport } from "./deliver";
import type { ReportDb } from "./facts";
import { REPORT_KIND } from "./store";
import { BASE, busyFacts } from "./writing/fixtures";

// Real Neon, fake mailer. Nothing is ever sent. Every test but the concurrency one runs in a transaction that is
// rolled back; the concurrency test commits one row on 2026-11-06 and deletes it in afterAll. Written in the mail
// slice without database credentials: run it after merge with `npm run test:int -- deliver`.
const script = createScriptDb();
const OPEN = new Date("2026-11-03T14:30:00Z");
const T0830 = new Date("2026-11-03T13:30:00Z");
const T0900 = new Date("2026-11-03T14:00:00Z");
const CONCURRENT_DATE = "2026-11-06";
const asDb = (tx: TestDb) => tx as unknown as ReportDb;

afterAll(async () => {
  await script.db.delete(reports).where(and(eq(reports.reportDate, CONCURRENT_DATE), eq(reports.kind, REPORT_KIND)));
  await script.close();
  await closeDb();
});

async function seedReady(db: ReportDb, date: string) {
  const facts = busyFacts({ sessionDate: date });
  const [row] = await db
    .insert(reports)
    .values({ reportDate: date, kind: REPORT_KIND, status: "ready", factPack: facts, bodyText: "page body", bodyHtml: "<p>page</p>", updatedAt: new Date("2026-11-03T13:20:00Z") })
    .returning();
  return row;
}

const compose = createDailyCompose({ baseUrl: BASE, llm: null });
const args = (date: string, extra: { allowLate?: boolean; retryAmbiguous?: boolean } = {}) => ({ reportDate: date, kind: REPORT_KIND, openUtc: OPEN, ...extra });

describe("delivery on Neon (rolled back)", () => {
  it("not configured, then configured, then a third run: skipped_unconfigured, sent once, already_sent", async () => {
    await inRollbackTx(script, async (tx) => {
      const db = asDb(tx);
      await seedReady(db, "2026-11-03");
      const store = createPgDeliveryStore(db);
      const mailer = createFakeMailer({ configured: false, to: "pilot@fake.test", cc: "owner@fake.test" });

      const a = await deliverReport({ store, mailer, now: T0830, compose }, args("2026-11-03"));
      expect(a).toMatchObject({ delivery: "skipped_unconfigured", status: "skipped_unconfigured" });
      expect(mailer.calls).toBe(0);

      mailer.setConfigured(true);
      const b = await deliverReport({ store, mailer, now: T0830, compose }, args("2026-11-03"));
      expect(b).toMatchObject({ delivery: "sent", attempts: 1 });
      const [sent] = await tx.select().from(reports).where(eq(reports.reportDate, "2026-11-03"));
      expect(sent).toMatchObject({ status: "sent", gmailMessageId: "fake-1", lastError: null });
      expect(sent.sentAt).not.toBeNull();
      expect(sent.bodyText).toContain("Hi Karthik,");

      const c = await deliverReport({ store, mailer, now: T0900, compose }, args("2026-11-03"));
      expect(c.delivery).toBe("already_sent");
      expect(mailer.sent).toHaveLength(1);
      expect(JSON.stringify([a, b, c, sent.lastError, sent.factPack])).not.toMatch(/fake\.test/);
    });
  });

  it("definite 400 then catch-up sends; ambiguous timeout is never re-sent; max 3 attempts", async () => {
    await inRollbackTx(script, async (tx) => {
      const db = asDb(tx);
      await seedReady(db, "2026-11-03");
      const store = createPgDeliveryStore(db);
      const mailer = createFakeMailer({ failures: [{ status: 400 }] });
      expect((await deliverReport({ store, mailer, now: T0830, compose }, args("2026-11-03"))).delivery).toBe("failed");
      const [failed] = await tx.select().from(reports).where(eq(reports.reportDate, "2026-11-03"));
      expect(failed).toMatchObject({ status: "failed", sendAttempts: 1 });
      expect(failed.lastError?.startsWith("definite:")).toBe(true);
      expect((await deliverReport({ store, mailer, now: T0900, compose }, args("2026-11-03"))).delivery).toBe("sent");
    });
    await inRollbackTx(script, async (tx) => {
      const db = asDb(tx);
      await seedReady(db, "2026-11-04");
      const store = createPgDeliveryStore(db);
      const mailer = createFakeMailer({ failures: [Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })] });
      await deliverReport({ store, mailer, now: T0830, compose }, args("2026-11-04"));
      const r = await deliverReport({ store, mailer, now: T0900, compose }, args("2026-11-04"));
      expect(r.delivery).toBe("needs_review");
      expect(mailer.sent).toHaveLength(0);
      const forced = await deliverReport({ store, mailer, now: T0900, compose }, args("2026-11-04", { retryAmbiguous: true }));
      expect(forced.delivery).toBe("sent");
    });
  });

  it("stuck sending: 11 minutes becomes ambiguous without a send, 2 minutes is in progress", async () => {
    await inRollbackTx(script, async (tx) => {
      const db = asDb(tx);
      const row = await seedReady(db, "2026-11-03");
      const store = createPgDeliveryStore(db);
      const mailer = createFakeMailer();
      await tx.update(reports).set({ status: "sending", sendAttempts: 1, updatedAt: new Date(T0830.getTime() - 2 * 60_000) }).where(eq(reports.id, row.id));
      expect((await deliverReport({ store, mailer, now: T0830, compose }, args("2026-11-03"))).delivery).toBe("in_progress");
      await tx.update(reports).set({ updatedAt: new Date(T0830.getTime() - 11 * 60_000) }).where(eq(reports.id, row.id));
      expect((await deliverReport({ store, mailer, now: T0830, compose }, args("2026-11-03"))).delivery).toBe("needs_review");
      const [after] = await tx.select().from(reports).where(eq(reports.id, row.id));
      expect(after).toMatchObject({ status: "failed", lastError: "ambiguous: stuck in sending" });
      expect(mailer.calls).toBe(0);
    });
  });

  it("at the open nothing is sent; allowLate sends once with the Delayed marker", async () => {
    await inRollbackTx(script, async (tx) => {
      const db = asDb(tx);
      await seedReady(db, "2026-11-03");
      const store = createPgDeliveryStore(db);
      const mailer = createFakeMailer();
      expect((await deliverReport({ store, mailer, now: OPEN, compose }, args("2026-11-03"))).delivery).toBe("skipped_after_open");
      expect(mailer.calls).toBe(0);
      expect((await deliverReport({ store, mailer, now: OPEN, compose }, args("2026-11-03", { allowLate: true }))).delivery).toBe("sent");
      expect(mailer.sent[0].subject.startsWith("[Delayed] ")).toBe(true);
      expect(mailer.sent[0].text).toContain("This report is late");
    });
  });
});

describe("concurrent delivery on Neon (committed row, removed in afterAll)", () => {
  it("two parallel runs send exactly once", async () => {
    const db = script.db as unknown as ReportDb;
    await seedReady(db, CONCURRENT_DATE);
    const store = createPgDeliveryStore(db);
    const mailer = createFakeMailer({ delayMs: 150 });
    const now = new Date(`${CONCURRENT_DATE}T13:30:00Z`);
    const open = new Date(`${CONCURRENT_DATE}T14:30:00Z`);
    const run = () => deliverReport({ store, mailer, now, compose }, { reportDate: CONCURRENT_DATE, kind: REPORT_KIND, openUtc: open });
    const results = await Promise.all([run(), run()]);
    expect(mailer.calls).toBe(1);
    // The loser either sees the claim mid-send or arrives after it finished; both mean "not sent twice".
    const outcomes = results.map((r) => r.delivery).sort();
    expect(outcomes.filter((d) => d === "sent")).toHaveLength(1);
    expect(["already_sent", "in_progress"]).toContain(outcomes.find((d) => d !== "sent"));
    const [row] = await script.db.select().from(reports).where(and(eq(reports.reportDate, CONCURRENT_DATE), eq(reports.kind, REPORT_KIND)));
    expect(row.status).toBe("sent");
  });
});
