import { is } from "drizzle-orm";
import { PgDialect, PgTable, getTableConfig, type AnyPgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as tables from "@/db/tables";

// Offline pins for the FND-07 schema: no database, only the drizzle table definitions.
const dialect = new PgDialect();

function allTables(): AnyPgTable[] {
  return Object.values(tables).filter((x) => is(x, PgTable)) as unknown as AnyPgTable[];
}
function cfg(table: AnyPgTable) {
  return getTableConfig(table);
}
function col(table: AnyPgTable, name: string) {
  const c = cfg(table).columns.find((x) => x.name === name);
  if (!c) throw new Error(`column ${cfg(table).name}.${name} not found`);
  return c;
}
function hasUnique(table: AnyPgTable, ...names: string[]): boolean {
  const c = cfg(table);
  const want = names.join(",");
  const viaIndex = c.indexes.some(
    (i) =>
      i.config.unique &&
      !i.config.where &&
      i.config.columns.map((x) => ("name" in x ? x.name : "?")).join(",") === want,
  );
  const viaConstraint = c.uniqueConstraints.some((u) => u.columns.map((x) => x.name).join(",") === want);
  const viaPk = c.columns.some((x) => x.primary && names.length === 1 && x.name === names[0]);
  return viaIndex || viaConstraint || viaPk;
}
function checkSql(table: AnyPgTable, name: string): string {
  const ck = cfg(table).checks.find((x) => x.name === name);
  if (!ck) throw new Error(`check ${name} not found on ${cfg(table).name}`);
  return dialect.sqlToQuery(ck.value).sql;
}

const ALL_TABLES = [
  "job_runs",
  "locks",
  "cursors",
  "access_checks",
  "trading_calendar",
  "system_flags",
  "news_items",
  "judgements",
  "signals",
  "risk_decisions",
  "trades",
  "orders",
  "fills",
  "rule_versions",
  "source_trust",
  "trust_events",
  "emails",
  "reports",
  "llm_usage",
  "equity_snapshots",
  "daily_snapshots",
  "families",
  "stop_history",
  "news_assessments",
  "sec_cache",
];

describe("FND-07 schema", () => {
  it("barrel exports all 25 tables", () => {
    const names = allTables()
      .map((t) => cfg(t).name)
      .sort();
    expect(names).toEqual([...ALL_TABLES].sort());
  });

  it("orders: client_order_id unique with a 48 character cap; news_item_id and trade_id required", () => {
    expect(hasUnique(tables.orders, "client_order_id")).toBe(true);
    expect(checkSql(tables.orders, "orders_client_order_id_len_ck")).toContain("<= 48");
    expect(col(tables.orders, "news_item_id").notNull).toBe(true);
    expect(col(tables.orders, "trade_id").notNull).toBe(true);
    expect(hasUnique(tables.orders, "alpaca_order_id")).toBe(true);
  });

  it("trades: news_item_id and rationale required; status vocabulary pinned", () => {
    expect(col(tables.trades, "news_item_id").notNull).toBe(true);
    expect(col(tables.trades, "rationale").notNull).toBe(true);
    const sqlText = checkSql(tables.trades, "trades_status_ck");
    for (const s of ["pending_entry", "open", "pending_exit", "closed", "failed_entry"]) expect(sqlText).toContain(`'${s}'`);
    expect(hasUnique(tables.trades, "signal_id")).toBe(true);
  });

  it("uniqueness keys that make replays idempotent", () => {
    expect(hasUnique(tables.signals, "news_item_id", "symbol")).toBe(true);
    expect(hasUnique(tables.newsItems, "alpaca_news_id")).toBe(true);
    expect(hasUnique(tables.fills, "alpaca_activity_id")).toBe(true);
    expect(hasUnique(tables.reports, "report_date", "kind")).toBe(true);
    expect(hasUnique(tables.trustEvents, "trade_id", "dimension", "key")).toBe(true);
    expect(hasUnique(tables.judgements, "news_item_id", "prompt_version", "model")).toBe(true);
    expect(hasUnique(tables.ruleVersions, "version")).toBe(true);
    expect(hasUnique(tables.families, "slug")).toBe(true);
    expect(hasUnique(tables.emails, "gmail_message_id")).toBe(true);
  });

  it("judgements: conviction limited to 0..1", () => {
    expect(checkSql(tables.judgements, "judgements_conviction_ck")).toContain("between 0 and 1");
  });

  it("emails: partial unique index on rfc_message_id for inbound mail only", () => {
    const idx = cfg(tables.emails).indexes.find((i) => i.config.name === "emails_rfc_message_id_in_uq");
    expect(idx?.config.unique).toBe(true);
    expect(idx?.config.where).toBeDefined();
    expect(dialect.sqlToQuery(idx!.config.where!).sql).toContain("'in'");
  });

  it("access_checks: kind and verdict vocabularies pinned", () => {
    const kind = checkSql(tables.accessChecks, "access_checks_kind_ck");
    for (const s of ["alpaca", "alpaca-news", "gmail", "gemini", "schedules"]) expect(kind).toContain(`'${s}'`);
    const verdict = checkSql(tables.accessChecks, "access_checks_verdict_ck");
    for (const s of ["go", "no-go", "partial"]) expect(verdict).toContain(`'${s}'`);
  });

  it("rule_versions: source_email_id references emails; source_trust has a composite key", () => {
    const fk = cfg(tables.ruleVersions).foreignKeys.find((f) => f.reference().columns[0].name === "source_email_id");
    expect(fk).toBeDefined();
    expect(cfg(tables.sourceTrust).primaryKeys[0].columns.map((c) => c.name)).toEqual(["dimension", "key"]);
  });

  it("families: share_denominator defaults to 14", () => {
    expect(col(tables.families, "share_denominator").default).toBe(14);
  });

  it("money-like columns are numeric, never a float type", () => {
    const moneyNames = /(price|pnl|notional|equity|cash|value|cost|avg_|notional|qty|conviction|score|weight|amount)/;
    for (const table of allTables()) {
      for (const c of cfg(table).columns) {
        expect(["PgReal", "PgDoublePrecision"], `${cfg(table).name}.${c.name}`).not.toContain(c.columnType);
        if (moneyNames.test(c.name) && /(price|pnl|notional|equity|cash|cost|avg_|long_market_value)/.test(c.name)) {
          expect(c.columnType, `${cfg(table).name}.${c.name}`).toBe("PgNumeric");
        }
      }
    }
    expect(col(tables.llmUsage, "cost_usd").getSQLType()).toBe("numeric(18, 9)");
    expect(col(tables.orders, "filled_avg_price").getSQLType()).toBe("numeric(20, 6)");
  });
});
