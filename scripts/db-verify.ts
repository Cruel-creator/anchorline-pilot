// Database verification registry (FND-07). Each flag is a named check; later plans add flags
// to CHECKS without restructuring. Prints PASS/FAIL lines, never a connection string or secret.
//   npm run db:verify -- --schema
import { existsSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { createScriptDb } from "../src/db/client";
import { safeErrorText } from "../src/lib/redact";

if (existsSync(".env.local")) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.log("note: .env.local could not be loaded");
  }
}

// Tables expected in the main database so far (job_runs from 01-04, the rest from 01-06).
export const SCHEMA_TABLES: string[] = [
  "job_runs",
  "news_items",
  "judgements",
  "signals",
  "risk_decisions",
  "trades",
  "orders",
  "fills",
  "rule_versions",
  "llm_usage",
];

interface Probe {
  name: string;
  expectCode: string;
  expectMessage?: string;
  run: (c: PoolClient) => Promise<void>;
}

// Synthetic parent rows (symbol TEST, ids from gen_random_uuid()). Every probe runs inside a
// savepoint that is rolled back, inside a transaction that is always rolled back.
async function insertNews(c: PoolClient): Promise<string> {
  const r = await c.query(
    `insert into news_items (alpaca_news_id, headline, published_at) values (-8000001, 'probe headline', now()) returning id`,
  );
  return r.rows[0].id as string;
}
async function insertJudgement(c: PoolClient, newsId: string): Promise<string> {
  const r = await c.query(
    `insert into judgements (news_item_id, ticker, decision, conviction, model, prompt_version)
     values ($1, 'TEST', 'BUY', 0.9, 'probe-model', 'probe-v1') returning id`,
    [newsId],
  );
  return r.rows[0].id as string;
}
async function insertSignal(c: PoolClient, newsId: string, judgementId: string): Promise<string> {
  const r = await c.query(
    `insert into signals (news_item_id, judgement_id, symbol) values ($1, $2, 'TEST') returning id`,
    [newsId, judgementId],
  );
  return r.rows[0].id as string;
}
async function insertChain(c: PoolClient) {
  const newsId = await insertNews(c);
  const judgementId = await insertJudgement(c, newsId);
  const signalId = await insertSignal(c, newsId, judgementId);
  const t = await c.query(
    `insert into trades (signal_id, news_item_id, symbol, rationale) values ($1, $2, 'TEST', 'probe rationale') returning id`,
    [signalId, newsId],
  );
  return { newsId, judgementId, signalId, tradeId: t.rows[0].id as string };
}
async function insertOrder(c: PoolClient, ids: { newsId: string; signalId: string; tradeId: string }, coid: string) {
  await c.query(
    `insert into orders (client_order_id, trade_id, signal_id, news_item_id, side) values ($1, $2, $3, $4, 'buy')`,
    [coid, ids.tradeId, ids.signalId, ids.newsId],
  );
}

export const PROBES: Probe[] = [
  {
    name: "orders-client-order-id-unique",
    expectCode: "23505",
    run: async (c) => {
      const ids = await insertChain(c);
      await insertOrder(c, ids, "probe-dup");
      await insertOrder(c, ids, "probe-dup");
    },
  },
  {
    name: "orders-client-order-id-length",
    expectCode: "23514",
    run: async (c) => {
      const ids = await insertChain(c);
      await insertOrder(c, ids, "x".repeat(49));
    },
  },
  {
    name: "trades-news-item-not-null",
    expectCode: "23502",
    run: async (c) => {
      const newsId = await insertNews(c);
      const signalId = await insertSignal(c, newsId, await insertJudgement(c, newsId));
      await c.query(`insert into trades (signal_id, symbol, rationale) values ($1, 'TEST', 'probe rationale')`, [signalId]);
    },
  },
  {
    name: "trades-rationale-not-null",
    expectCode: "23502",
    run: async (c) => {
      const newsId = await insertNews(c);
      const signalId = await insertSignal(c, newsId, await insertJudgement(c, newsId));
      await c.query(`insert into trades (signal_id, news_item_id, symbol) values ($1, $2, 'TEST')`, [signalId, newsId]);
    },
  },
  {
    name: "signals-news-symbol-unique",
    expectCode: "23505",
    run: async (c) => {
      const newsId = await insertNews(c);
      const judgementId = await insertJudgement(c, newsId);
      await insertSignal(c, newsId, judgementId);
      await insertSignal(c, newsId, judgementId);
    },
  },
  {
    name: "news-items-alpaca-id-unique",
    expectCode: "23505",
    run: async (c) => {
      await insertNews(c);
      await insertNews(c);
    },
  },
  {
    name: "judgements-conviction-range",
    expectCode: "23514",
    run: async (c) => {
      const newsId = await insertNews(c);
      await c.query(
        `insert into judgements (news_item_id, ticker, decision, conviction, model, prompt_version)
         values ($1, 'TEST', 'BUY', 1.5, 'probe-model', 'probe-v1')`,
        [newsId],
      );
    },
  },
  {
    name: "rule-versions-append-only",
    expectCode: "P0001",
    expectMessage: "append-only",
    run: async (c) => {
      // OVERRIDING SYSTEM VALUE with a fixed negative version keeps the identity sequence
      // untouched (sequences are not rolled back), so the Phase 2 seed still gets version 1.
      await c.query(`insert into rule_versions (version, config) overriding system value values (-1, '{}'::jsonb)`);
      await c.query(`update rule_versions set created_by = 'probe' where version = -1`);
    },
  },
];

let failures = 0;
function pass(line: string) {
  console.log(`PASS ${line}`);
}
function fail(line: string) {
  failures += 1;
  console.log(`FAIL ${line}`);
}

async function checkTables(pool: Pool, tables: string[]): Promise<string[]> {
  const res = await pool.query(`select table_name from information_schema.tables where table_schema = 'public'`);
  const have = new Set(res.rows.map((r) => r.table_name as string));
  return tables.filter((t) => !have.has(t));
}

async function count(pool: Pool, table: string): Promise<number> {
  const r = await pool.query(`select count(*)::int as n from ${table}`);
  return r.rows[0].n as number;
}

/** Runs every probe in one transaction (savepoint each) that is always rolled back. */
async function runProbes(pool: Pool): Promise<{ name: string; ok: boolean; got: string }[]> {
  const results: { name: string; ok: boolean; got: string }[] = [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const probe of PROBES) {
      await client.query("SAVEPOINT p");
      let got = "none";
      let message = "";
      try {
        await probe.run(client);
      } catch (err) {
        got = (err as { code?: string }).code ?? "unknown";
        message = err instanceof Error ? err.message : String(err);
      }
      await client.query("ROLLBACK TO SAVEPOINT p");
      await client.query("RELEASE SAVEPOINT p");
      const ok = got === probe.expectCode && (!probe.expectMessage || message.includes(probe.expectMessage));
      results.push({ name: probe.name, ok, got: ok ? got : `${got} ${safeErrorText(message).slice(0, 120)}`.trim() });
    }
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
  return results;
}

async function schemaCheck(pool: Pool) {
  const missing = await checkTables(pool, SCHEMA_TABLES);
  for (const t of SCHEMA_TABLES) (missing.includes(t) ? fail : pass)(`table:${t}`);

  const ordersBefore = await count(pool, "orders");
  const rulesBefore = await count(pool, "rule_versions");
  for (const r of await runProbes(pool)) {
    if (r.ok) pass(`probe:${r.name}`);
    else fail(`probe:${r.name} got=${r.got}`);
  }
  const ordersAfter = await count(pool, "orders");
  const rulesAfter = await count(pool, "rule_versions");
  if (ordersAfter === ordersBefore && rulesAfter === rulesBefore) {
    pass(`rowcounts-unchanged orders=${ordersAfter} rule_versions=${rulesAfter}`);
  } else {
    fail(`rowcounts-changed orders ${ordersBefore}->${ordersAfter} rule_versions ${rulesBefore}->${rulesAfter}`);
  }
}

// Registry: flag name -> check. Plans 01-08 (--job-runs) and 01-14 (--all-jobs) add entries here.
const CHECKS: Record<string, (pool: Pool) => Promise<void>> = {
  "--schema": schemaCheck,
};

async function main() {
  const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
  const selected = flags.filter((f) => f in CHECKS);
  if (selected.length === 0) {
    console.log(`usage: db-verify ${Object.keys(CHECKS).join(" | ")}`);
    process.exit(2);
  }
  const { pool, close } = createScriptDb({ unpooled: true });
  try {
    for (const flag of selected) await CHECKS[flag](pool);
  } catch (err) {
    fail(`error ${safeErrorText(err)}`);
  } finally {
    await close();
  }
  process.exit(failures > 0 ? 1 : 0);
}

void main();
