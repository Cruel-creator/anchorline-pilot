import { and, eq, inArray, isNull, lt, notLike, or, sql } from "drizzle-orm";
import { reports } from "@/db/tables";
import { classifySendError, scrubAddresses, type OutboundEmail, type ReportMailer } from "@/lib/mail/mailer";
import { safeErrorText } from "@/lib/redact";
import type { ReportDb } from "./facts";

// Delivery state machine (RPT-01, D-07, D-09, D-10). One email per (report date, kind), enforced by compare-and-set
// updates on the reports row: ready -> sending -> sent, with skipped_unconfigured and failed as side states.
//  - a send that failed with a definite rejection is retried by a later run, at most MAX_SEND_ATTEMPTS in all;
//  - a timeout, network error or 5xx, and a row stuck in sending, are never re-sent automatically, because the
//    first email may already have gone out (they need an explicit retryAmbiguous);
//  - no send after the session opens unless the caller forces it, and then it carries a Delayed marker.

export const MAX_SEND_ATTEMPTS = 3;
export const STUCK_SENDING_MS = 600_000;
export const AMBIGUOUS_PREFIX = "ambiguous:";
export const DEFINITE_PREFIX = "definite:";

export interface DeliveryRow {
  id: string;
  reportDate: string;
  kind: string;
  status: string;
  sendAttempts: number;
  lastError: string | null;
  updatedAt: Date;
  factPack: unknown;
}

export interface DeliveryStore {
  load(reportDate: string, kind: string): Promise<DeliveryRow | null>;
  /** ready | skipped_unconfigured | failed (definite, or any when allowAmbiguous) -> sending, attempts + 1. True when this caller won. */
  claim(row: DeliveryRow, allowAmbiguous: boolean, now: Date): Promise<boolean>;
  markSent(id: string, messageId: string | null, now: Date): Promise<boolean>;
  markFailed(id: string, error: string, now: Date): Promise<boolean>;
  markUnconfigured(id: string, reason: string, now: Date): Promise<boolean>;
  /** sending, with the updated_at the caller saw -> failed with an ambiguous marker. */
  markStuck(row: DeliveryRow, now: Date): Promise<boolean>;
  saveBody(id: string, email: OutboundEmail, usageId: string | null): Promise<void>;
}

export type Decision =
  | "already_sent"
  | "in_progress"
  | "stuck_sending"
  | "needs_review"
  | "exhausted"
  | "after_open"
  | "unconfigured"
  | "not_ready"
  | "send";

export interface DecisionInput {
  status: string;
  sendAttempts: number;
  lastError: string | null;
  updatedAt: Date;
  now: Date;
  /** The session open; null for reports that have no open (the weekly summary). */
  openUtc: Date | null;
  allowLate: boolean;
  retryAmbiguous: boolean;
  mailOk: boolean;
}

/** Pure. Precedence: sent, sending, ambiguous failure, exhausted, after the open, unconfigured, send. */
export function decideDelivery(i: DecisionInput): Decision {
  if (i.status === "sent") return "already_sent";
  if (i.status === "building") return "not_ready";
  if (i.status === "sending") return i.now.getTime() - i.updatedAt.getTime() > STUCK_SENDING_MS ? "stuck_sending" : "in_progress";
  if (i.status === "failed" && (i.lastError ?? "").startsWith(AMBIGUOUS_PREFIX) && !i.retryAmbiguous) return "needs_review";
  if (i.sendAttempts >= MAX_SEND_ATTEMPTS) return "exhausted";
  if (i.openUtc !== null && i.now.getTime() >= i.openUtc.getTime() && !i.allowLate) return "after_open";
  if (!i.mailOk) return "unconfigured";
  return "send";
}

export type DeliveryResult =
  | "sent"
  | "skipped_unconfigured"
  | "skipped_after_open"
  | "already_sent"
  | "in_progress"
  | "needs_review"
  | "exhausted"
  | "not_ready"
  | "failed";

export interface ComposedEmail extends OutboundEmail {
  /** llm_usage row of the call that phrased it, when Gemini wrote any of it. */
  usageId?: string | null;
  writer?: "gemini" | "template";
}

export interface DeliverDeps {
  store: DeliveryStore;
  mailer: ReportMailer;
  now: Date;
  compose(row: DeliveryRow, ctx: { delayed: boolean }): Promise<ComposedEmail>;
}

export interface DeliverArgs {
  reportDate: string;
  kind: string;
  openUtc: Date | null;
  allowLate?: boolean;
  retryAmbiguous?: boolean;
}

export interface DeliverOutcome {
  delivery: DeliveryResult;
  status: string;
  attempts: number;
  writer?: "gemini" | "template";
}

const pending = (row: DeliveryRow): string => row.status;

export async function deliverReport(deps: DeliverDeps, args: DeliverArgs): Promise<DeliverOutcome> {
  const { store, mailer, now } = deps;
  const allowLate = args.allowLate === true;
  const retryAmbiguous = args.retryAmbiguous === true;
  const row = await store.load(args.reportDate, args.kind);
  if (!row) return { delivery: "not_ready", status: "missing", attempts: 0 };

  const check = mailer.check();
  const decision = decideDelivery({
    status: row.status,
    sendAttempts: row.sendAttempts,
    lastError: row.lastError,
    updatedAt: row.updatedAt,
    now,
    openUtc: args.openUtc,
    allowLate,
    retryAmbiguous,
    mailOk: check.ok,
  });
  const out = (delivery: DeliveryResult, status: string, attempts = row.sendAttempts): DeliverOutcome => ({ delivery, status, attempts });

  switch (decision) {
    case "already_sent":
      return out("already_sent", "sent");
    case "not_ready":
      return out("not_ready", pending(row));
    case "in_progress":
      return out("in_progress", "sending");
    case "needs_review":
      return out("needs_review", "failed");
    case "exhausted":
      return out("exhausted", row.status);
    case "after_open":
      return out("skipped_after_open", row.status);
    case "stuck_sending": {
      await store.markStuck(row, now);
      return out("needs_review", "failed");
    }
    case "unconfigured": {
      const reason = check.ok ? "mail not configured" : scrubAddresses(check.reason);
      if (row.status !== "skipped_unconfigured") await store.markUnconfigured(row.id, reason, now);
      return out("skipped_unconfigured", "skipped_unconfigured");
    }
    case "send":
      break;
  }

  const delayed = args.openUtc !== null && now.getTime() >= args.openUtc.getTime();
  let email: ComposedEmail;
  try {
    email = await deps.compose(row, { delayed });
  } catch (err) {
    // Nothing was sent, so this is a definite failure and a later run may try again.
    if (await store.claim(row, retryAmbiguous, now)) {
      await store.markFailed(row.id, `${DEFINITE_PREFIX} compose ${scrubAddresses(safeErrorText(err))}`, now);
    }
    return out("failed", "failed", row.sendAttempts + 1);
  }

  const won = await store.claim(row, retryAmbiguous, now);
  if (!won) return out("in_progress", "sending");
  const attempts = row.sendAttempts + 1;
  await store.saveBody(row.id, email, email.usageId ?? null).catch(() => undefined);

  try {
    const { messageId } = await mailer.send({ subject: email.subject, text: email.text, html: email.html });
    // If this final update fails the row stays in sending, which the stuck rule turns into needs_review: at most once.
    await store.markSent(row.id, messageId, now);
    return { delivery: "sent", status: "sent", attempts, writer: email.writer };
  } catch (err) {
    const klass = classifySendError(err);
    const prefix = klass === "definite" ? DEFINITE_PREFIX : AMBIGUOUS_PREFIX;
    await store.markFailed(row.id, `${prefix} ${scrubAddresses(safeErrorText(err))}`, now);
    return { delivery: "failed", status: "failed", attempts, writer: email.writer };
  }
}

// ---- Postgres store ---------------------------------------------------------------------------------------

export function createPgDeliveryStore(db: ReportDb): DeliveryStore {
  return {
    async load(reportDate, kind) {
      const [r] = await db
        .select({
          id: reports.id,
          reportDate: reports.reportDate,
          kind: reports.kind,
          status: reports.status,
          sendAttempts: reports.sendAttempts,
          lastError: reports.lastError,
          updatedAt: reports.updatedAt,
          factPack: reports.factPack,
        })
        .from(reports)
        .where(and(eq(reports.reportDate, reportDate), eq(reports.kind, kind)))
        .limit(1);
      return r ?? null;
    },
    async claim(row, allowAmbiguous, now) {
      const failedOk = allowAmbiguous
        ? eq(reports.status, "failed")
        : and(eq(reports.status, "failed"), or(isNull(reports.lastError), notLike(reports.lastError, `${AMBIGUOUS_PREFIX}%`)));
      const won = await db
        .update(reports)
        .set({ status: "sending", sendAttempts: sql`${reports.sendAttempts} + 1`, updatedAt: now })
        .where(
          and(
            eq(reports.id, row.id),
            or(inArray(reports.status, ["ready", "skipped_unconfigured"]), failedOk),
            lt(reports.sendAttempts, MAX_SEND_ATTEMPTS),
          ),
        )
        .returning({ id: reports.id });
      return won.length > 0;
    },
    async markSent(id, messageId, now) {
      const r = await db
        .update(reports)
        .set({ status: "sent", gmailMessageId: messageId, sentAt: now, lastError: null, updatedAt: now })
        .where(and(eq(reports.id, id), eq(reports.status, "sending")))
        .returning({ id: reports.id });
      return r.length > 0;
    },
    async markFailed(id, error, now) {
      const r = await db
        .update(reports)
        .set({ status: "failed", lastError: error.slice(0, 500), updatedAt: now })
        .where(and(eq(reports.id, id), eq(reports.status, "sending")))
        .returning({ id: reports.id });
      return r.length > 0;
    },
    async markUnconfigured(id, reason, now) {
      const r = await db
        .update(reports)
        .set({ status: "skipped_unconfigured", lastError: `unconfigured: ${reason}`.slice(0, 500), updatedAt: now })
        .where(and(eq(reports.id, id), inArray(reports.status, ["ready", "skipped_unconfigured"])))
        .returning({ id: reports.id });
      return r.length > 0;
    },
    async markStuck(row, now) {
      const r = await db
        .update(reports)
        .set({ status: "failed", lastError: `${AMBIGUOUS_PREFIX} stuck in sending`, updatedAt: now })
        .where(
          and(
            eq(reports.id, row.id),
            eq(reports.status, "sending"),
            sql`date_trunc('milliseconds', ${reports.updatedAt}) = ${row.updatedAt.toISOString()}::timestamptz`,
          ),
        )
        .returning({ id: reports.id });
      return r.length > 0;
    },
    async saveBody(id, email, usageId) {
      await db
        .update(reports)
        .set({ bodyText: email.text, bodyHtml: email.html, ...(usageId ? { llmUsageId: usageId } : {}) })
        .where(and(eq(reports.id, id), eq(reports.status, "sending")));
    },
  };
}
