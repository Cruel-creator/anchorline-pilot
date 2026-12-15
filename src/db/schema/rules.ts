import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";

// Rules plane. rule_versions is append-only: a trigger (see drizzle/0001_traceability.sql)
// raises on any UPDATE or DELETE. Each change is a new row; the active version is the newest.
export const ruleVersions = pgTable(
  "rule_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    version: integer("version").notNull().generatedAlwaysAsIdentity(),
    parentId: uuid("parent_id").references((): AnyPgColumn => ruleVersions.id),
    config: jsonb("config").notNull(),
    diff: jsonb("diff"),
    // Plain uuid until comms.ts exists; Task 2 adds the FK to emails.
    sourceEmailId: uuid("source_email_id"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by").notNull().default("system"),
  },
  (t) => [
    uniqueIndex("rule_versions_version_uq").on(t.version),
    index("rule_versions_parent_id_idx").on(t.parentId),
    index("rule_versions_source_email_id_idx").on(t.sourceEmailId),
  ],
);
