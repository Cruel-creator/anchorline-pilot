import { describe, expect, it } from "vitest";
import { createFakeMailer } from "@/lib/mail/fakeMailer";
import { PreSendError } from "@/lib/mail/mailer";
import {
  MAX_SEND_ATTEMPTS,
  STUCK_SENDING_MS,
  decideDelivery,
  deliverReport,
  type ComposedEmail,
  type DecisionInput,
  type DeliveryRow,
} from "./deliver";
import { createMemoryStore } from "./deliverMemory";

const OPEN = new Date("2026-11-03T14:30:00Z");
const T0830 = new Date("2026-11-03T13:30:00Z");
const T0900 = new Date("2026-11-03T14:00:00Z");
const base: DecisionInput = {
  status: "ready",
  sendAttempts: 0,
  lastError: null,
  updatedAt: new Date("2026-11-03T13:29:00Z"),
  now: T0830,
  openUtc: OPEN,
  allowLate: false,
  retryAmbiguous: false,
  mailOk: true,
};
const d = (o: Partial<DecisionInput>) => decideDelivery({ ...base, ...o });
const minutesAgo = (n: number) => new Date(T0830.getTime() - n * 60_000);

describe("decideDelivery table", () => {
  it.each<[string, Partial<DecisionInput>, string]>([
    ["sent beats everything", { status: "sent", now: new Date(OPEN.getTime() + 1), mailOk: false, sendAttempts: 9 }, "already_sent"],
    ["building", { status: "building" }, "not_ready"],
    ["sending for 2 minutes", { status: "sending", updatedAt: minutesAgo(2) }, "in_progress"],
    ["sending for exactly the stuck limit", { status: "sending", updatedAt: new Date(T0830.getTime() - STUCK_SENDING_MS) }, "in_progress"],
    ["sending for 11 minutes", { status: "sending", updatedAt: minutesAgo(11) }, "stuck_sending"],
    ["failed ambiguous", { status: "failed", lastError: "ambiguous: timeout", sendAttempts: 1 }, "needs_review"],
    ["failed ambiguous with retryAmbiguous", { status: "failed", lastError: "ambiguous: timeout", sendAttempts: 1, retryAmbiguous: true }, "send"],
    ["failed definite, 1 attempt", { status: "failed", lastError: "definite: 400", sendAttempts: 1 }, "send"],
    ["failed definite, 2 attempts", { status: "failed", lastError: "definite: 400", sendAttempts: 2 }, "send"],
    ["failed definite, 3 attempts", { status: "failed", lastError: "definite: 400", sendAttempts: MAX_SEND_ATTEMPTS }, "exhausted"],
    ["ready after the open", { now: new Date(OPEN.getTime() + 60_000) }, "after_open"],
    ["ready exactly at the open", { now: OPEN }, "after_open"],
    ["ready after the open with allowLate", { now: new Date(OPEN.getTime() + 60_000), allowLate: true }, "send"],
    ["skipped_unconfigured, mail now ok", { status: "skipped_unconfigured" }, "send"],
    ["skipped_unconfigured, mail still not ok", { status: "skipped_unconfigured", mailOk: false }, "unconfigured"],
    ["skipped_unconfigured after open", { status: "skipped_unconfigured", now: new Date(OPEN.getTime() + 1) }, "after_open"],
    ["ready, mail not ok", { mailOk: false }, "unconfigured"],
    ["after_open beats unconfigured", { mailOk: false, now: new Date(OPEN.getTime() + 1) }, "after_open"],
    ["exhausted beats after_open", { sendAttempts: 3, now: new Date(OPEN.getTime() + 1) }, "exhausted"],
    ["no open (weekly) never after_open", { openUtc: null, now: new Date("2026-11-06T21:45:00Z") }, "send"],
    ["plain ready", {}, "send"],
  ])("%s", (_name, over, want) => {
    expect(d(over)).toBe(want);
  });
});

const compose = async (_row: DeliveryRow, ctx: { delayed: boolean }): Promise<ComposedEmail> => ({
  subject: `${ctx.delayed ? "[Delayed] " : ""}Subject`,
  text: ctx.delayed ? "Delayed body" : "Body",
  html: "<p>Body</p>",
  writer: "template",
});

function setup(mailerOpts: Parameters<typeof createFakeMailer>[0] = {}, seed: Partial<DeliveryRow> = {}) {
  const store = createMemoryStore();
  const row = store.seed({ reportDate: "2026-11-03", kind: "pre_open", ...seed });
  const mailer = createFakeMailer(mailerOpts);
  const run = (now: Date, extra: { allowLate?: boolean; retryAmbiguous?: boolean } = {}) =>
    deliverReport({ store, mailer, now, compose }, { reportDate: "2026-11-03", kind: "pre_open", openUtc: OPEN, ...extra });
  return { store, row, mailer, run };
}

describe("deliverReport state machine", () => {
  it("not configured: records skipped_unconfigured, sends nothing, returns normally", async () => {
    const { store, mailer, run, row } = setup({ configured: false });
    const r = await run(T0830);
    expect(r).toMatchObject({ delivery: "skipped_unconfigured", status: "skipped_unconfigured" });
    expect(mailer.calls).toBe(0);
    expect(store.rows[0].status).toBe("skipped_unconfigured");
    expect(store.rows[0].lastError).toContain("unconfigured:");
    expect(store.rows[0].id).toBe(row.id);
  });

  it("configured later: the next run sends once, then later runs change nothing", async () => {
    const { store, mailer, run } = setup({ configured: false });
    await run(T0830);
    mailer.setConfigured(true);
    expect((await run(T0900)).delivery).toBe("sent");
    expect(mailer.sent).toHaveLength(1);
    expect((await run(new Date(T0900.getTime() + 60_000))).delivery).toBe("already_sent");
    expect(mailer.sent).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({ status: "sent", sendAttempts: 1 });
    expect(store.messageIds.get(store.rows[0].id)).toBe("fake-1");
  });

  it("double fire at 08:30 and 09:00 sends exactly once", async () => {
    const { mailer, run } = setup();
    expect((await run(T0830)).delivery).toBe("sent");
    expect((await run(T0900)).delivery).toBe("already_sent");
    expect(mailer.sent).toHaveLength(1);
  });

  it("two concurrent runs send exactly once", async () => {
    const { mailer, store, run } = setup({ delayMs: 50 });
    const results = await Promise.all([run(T0830), run(T0830), run(T0830)]);
    expect(mailer.calls).toBe(1);
    expect(results.filter((r) => r.delivery === "sent")).toHaveLength(1);
    expect(results.filter((r) => r.delivery === "in_progress")).toHaveLength(2);
    expect(store.rows[0].status).toBe("sent");
  });

  it("a definite 400 gives failed, and the 09:00 catch-up sends (attempt 2)", async () => {
    const { mailer, store, run } = setup({ failures: [{ status: 400 }] });
    const first = await run(T0830);
    expect(first).toMatchObject({ delivery: "failed", attempts: 1 });
    expect(store.rows[0].lastError?.startsWith("definite:")).toBe(true);
    const second = await run(T0900);
    expect(second).toMatchObject({ delivery: "sent", attempts: 2 });
    expect(mailer.sent).toHaveLength(1);
  });

  it("three definite failures end in exhausted, and a fourth run sends nothing and does not fail", async () => {
    const { mailer, run } = setup({ failures: [{ status: 400 }, { status: 403 }, { status: 429 }] });
    for (let i = 0; i < 3; i += 1) expect((await run(new Date(T0830.getTime() + i * 60_000))).delivery).toBe("failed");
    const fourth = await run(new Date(T0830.getTime() + 5 * 60_000));
    expect(fourth.delivery).toBe("exhausted");
    expect(mailer.sent).toHaveLength(0);
    expect(mailer.calls).toBe(3);
  });

  it("an ambiguous timeout is never re-sent automatically, only with retryAmbiguous", async () => {
    const { mailer, store, run } = setup({ failures: [Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })] });
    expect((await run(T0830)).delivery).toBe("failed");
    expect(store.rows[0].lastError?.startsWith("ambiguous:")).toBe(true);
    expect((await run(T0900)).delivery).toBe("needs_review");
    expect(mailer.sent).toHaveLength(0);
    expect((await run(T0900, { retryAmbiguous: true })).delivery).toBe("sent");
    expect(mailer.sent).toHaveLength(1);
  });

  it("a 5xx is ambiguous too", async () => {
    const { run, store } = setup({ failures: [{ status: 503 }] });
    await run(T0830);
    expect(store.rows[0].lastError?.startsWith("ambiguous:")).toBe(true);
    expect((await run(T0900)).delivery).toBe("needs_review");
  });

  it("a row left in sending for 11 minutes becomes ambiguous without a send; 2 minutes is in progress", async () => {
    const stuck = setup({}, { status: "sending", updatedAt: minutesAgo(11), sendAttempts: 1 });
    expect((await stuck.run(T0830)).delivery).toBe("needs_review");
    expect(stuck.mailer.calls).toBe(0);
    expect(stuck.store.rows[0].lastError).toBe("ambiguous: stuck in sending");
    expect((await stuck.run(T0900)).delivery).toBe("needs_review");

    const live = setup({}, { status: "sending", updatedAt: minutesAgo(2), sendAttempts: 1 });
    expect((await live.run(T0830)).delivery).toBe("in_progress");
    expect(live.mailer.calls).toBe(0);
    expect(live.store.rows[0].status).toBe("sending");
  });

  it("a run at the open leaves the row ready and sends nothing; allowLate sends once with the Delayed marker", async () => {
    const { mailer, store, run } = setup();
    const late = new Date(OPEN.getTime());
    expect((await run(late)).delivery).toBe("skipped_after_open");
    expect(store.rows[0].status).toBe("ready");
    expect(mailer.calls).toBe(0);
    expect((await run(late, { allowLate: true })).delivery).toBe("sent");
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].subject.startsWith("[Delayed] ")).toBe(true);
    expect(mailer.sent[0].text).toBe("Delayed body");
  });

  it("a compose failure sends nothing and counts as a definite failed attempt", async () => {
    const store = createMemoryStore();
    store.seed({ reportDate: "2026-11-03", kind: "pre_open" });
    const mailer = createFakeMailer();
    const r = await deliverReport(
      {
        store,
        mailer,
        now: T0830,
        compose: async () => {
          throw new Error("bad fact pack for pilot@school.test");
        },
      },
      { reportDate: "2026-11-03", kind: "pre_open", openUtc: OPEN },
    );
    expect(r.delivery).toBe("failed");
    expect(mailer.calls).toBe(0);
    expect(store.rows[0].lastError?.startsWith("definite:")).toBe(true);
    expect(store.rows[0].lastError).not.toContain("school.test");
  });

  it("stored error text and results never hold an address", async () => {
    const { store, run } = setup({ failures: [Object.assign(new Error("Invalid To header pilot@school.test"), { status: 400 })] });
    const r = await run(T0830);
    expect(JSON.stringify(r)).not.toContain("@");
    expect(store.rows[0].lastError).not.toContain("@");
  });

  it("a pre-send failure is definite", async () => {
    const { store, run } = setup({ failures: [new PreSendError("MAIL_NOT_CONFIGURED")] });
    await run(T0830);
    expect(store.rows[0].lastError?.startsWith("definite:")).toBe(true);
  });

  it("a missing row or a still-building row is not_ready", async () => {
    const store = createMemoryStore();
    const mailer = createFakeMailer();
    const args = { reportDate: "2026-11-03", kind: "pre_open", openUtc: OPEN };
    expect((await deliverReport({ store, mailer, now: T0830, compose }, args)).delivery).toBe("not_ready");
    store.seed({ reportDate: "2026-11-03", kind: "pre_open", status: "building" });
    expect((await deliverReport({ store, mailer, now: T0830, compose }, args)).delivery).toBe("not_ready");
    expect(mailer.calls).toBe(0);
  });

  it("the weekly kind has no open and sends after any time", async () => {
    const store = createMemoryStore();
    store.seed({ reportDate: "2026-11-07", kind: "post_close_wrap" });
    const mailer = createFakeMailer();
    const r = await deliverReport({ store, mailer, now: new Date("2026-11-06T21:45:00Z"), compose }, { reportDate: "2026-11-07", kind: "post_close_wrap", openUtc: null });
    expect(r.delivery).toBe("sent");
  });
});
