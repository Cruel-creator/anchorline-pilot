import { sql } from "drizzle-orm";
import { check, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { llmUsage } from "./reporting";
import { ruleVersions } from "./rules";

// Communications plane. Email text is untrusted input; body_text is never exposed on public pages.
export const emails = pgTable(
  "emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gmailMessageId: text("gmail_message_id").notNull(),
    rfcMessageId: text("rfc_message_id"),
    direction: text("direction").notNull(),
    fromAddr: text("from_addr"),
    subject: text("subject"),
    bodyText: text("body_text"),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    status: text("status").notNull().default("received"),
    parsed: jsonb("parsed"),
    authResults: jsonb("auth_results"),
    rejectReason: text("reject_reason"),
    ruleVersionId: uuid("rule_version_id").references((): AnyPgColumn => ruleVersions.id),
    llmUsageId: uuid("llm_usage_id").references(() => llmUsage.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("emails_gmail_message_id_uq").on(t.gmailMessageId),
    uniqueIndex("emails_rfc_message_id_in_uq")
      .on(t.rfcMessageId)
      .where(sql`${t.direction} = 'in'`),
    index("emails_rule_version_id_idx").on(t.ruleVersionId),
    index("emails_llm_usage_id_idx").on(t.llmUsageId),
    index("emails_received_at_idx").on(t.receivedAt.desc()),
    check("emails_direction_ck", sql`${t.direction} in ('in','out')`),
  ],
);

export const reports = pgTable(
  "reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportDate: date("report_date").notNull(),
    kind: text("kind").notNull(),
    factPack: jsonb("fact_pack"),
    bodyHtml: text("body_html"),
    bodyText: text("body_text"),
    status: text("status").notNull().default("building"),
    gmailMessageId: text("gmail_message_id"),
    llmUsageId: uuid("llm_usage_id").references(() => llmUsage.id),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    sendAttempts: integer("send_attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [
    uniqueIndex("reports_report_date_kind_uq").on(t.reportDate, t.kind),
    index("reports_llm_usage_id_idx").on(t.llmUsageId),
    check("reports_kind_ck", sql`${t.kind} in ('pre_open','post_close_wrap')`),
    check("reports_status_ck", sql`${t.status} in ('building','ready','sending','sent','skipped_unconfigured','failed')`),
  ],
);
