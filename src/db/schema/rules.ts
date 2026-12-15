import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { emails } from "./comms";
import { trades } from "./execution";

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
    sourceEmailId: uuid("source_email_id").references((): AnyPgColumn => emails.id),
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

const TRUST_DIMENSIONS = sql`('source','author','catalyst_type','source_x_catalyst')`;

// Per-dimension learned weights (Beta posterior). Updated once per closed trade (trust_events dedupes).
export const sourceTrust = pgTable(
  "source_trust",
  {
    dimension: text("dimension").notNull(),
    key: text("key").notNull(),
    weight: numeric("weight", { precision: 12, scale: 6 }).notNull().default("1"),
    alpha: numeric("alpha", { precision: 12, scale: 6 }).notNull().default("1"),
    beta: numeric("beta", { precision: 12, scale: 6 }).notNull().default("1"),
    nTrades: integer("n_trades").notNull().default(0),
    wins: integer("wins").notNull().default(0),
    sumPnlPct: numeric("sum_pnl_pct", { precision: 14, scale: 6 }).notNull().default("0"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.dimension, t.key], name: "source_trust_pk" }),
    check("source_trust_dimension_ck", sql`${t.dimension} in ${TRUST_DIMENSIONS}`),
  ],
);

export const trustEvents = pgTable(
  "trust_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tradeId: uuid("trade_id")
      .notNull()
      .references(() => trades.id),
    dimension: text("dimension").notNull(),
    key: text("key").notNull(),
    before: numeric("before", { precision: 12, scale: 6 }),
    after: numeric("after", { precision: 12, scale: 6 }),
    pnlPct: numeric("pnl_pct", { precision: 14, scale: 6 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("trust_events_trade_dimension_key_uq").on(t.tradeId, t.dimension, t.key),
    index("trust_events_trade_id_idx").on(t.tradeId),
    check("trust_events_dimension_ck", sql`${t.dimension} in ${TRUST_DIMENSIONS}`),
  ],
);
