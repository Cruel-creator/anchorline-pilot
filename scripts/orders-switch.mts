// Entries switch (D-04, D-12): --status, --preflight, --arm, --disarm.
//   npm run orders:switch -- --status | --preflight | --arm | --disarm
// --arm runs the preflight first and refuses on any FAIL; there is no flag to skip it.
// The preflight uses production evidence (the live heartbeat's Alpaca readback and access checks)
// so it does not need broker keys on this machine. Prints names, booleans and counts only.
import { spawnSync } from "node:child_process";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd());

const MAX_AGE_MS = 3 * 3600_000;

type Check = { name: string; ok: boolean; detail: string };

async function client() {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  return c;
}

type Db = Awaited<ReturnType<typeof client>>;

async function status(db: Db): Promise<void> {
  const r = await db.query("select value, updated_by, updated_at from system_flags where key = 'entries_enabled'");
  const row = r.rows[0];
  const enabled = row?.value?.enabled === true;
  console.log(
    `entries_enabled=${enabled} frozenEnv=${process.env.ORDERS_DISABLED === "true"} updatedBy=${row?.updated_by ?? "none"} armedAt=${row?.value?.armedAt ?? "none"}`,
  );
}

async function preflight(db: Db): Promise<boolean> {
  const checks: Check[] = [];
  const now = Date.now();

  const hb = await db.query("select stats, finished_at from job_runs where job = 'heartbeat' and status = 'ok' order by started_at desc limit 1");
  const s = hb.rows[0]?.stats ?? {};
  const fresh = hb.rows[0] && now - new Date(hb.rows[0].finished_at).getTime() < MAX_AGE_MS;
  checks.push({ name: "heartbeat-fresh", ok: !!fresh, detail: fresh ? "live account read in the last 3h" : "no ok heartbeat in the last 3h" });
  checks.push({ name: "margin-1x", ok: String(s.maxMarginMultiplier) === "1", detail: `max margin multiplier ${s.maxMarginMultiplier}` });
  checks.push({ name: "no-shorting", ok: s.noShorting === true, detail: `noShorting=${s.noShorting}` });
  checks.push({ name: "account-active", ok: s.status === "ACTIVE" && s.tradingBlocked === false, detail: `status=${s.status} blocked=${s.tradingBlocked}` });
  checks.push({ name: "cash-non-negative", ok: Number(s.cash) >= 0, detail: Number(s.cash) >= 0 ? "cash >= 0" : "cash negative or unknown" });

  const g = await db.query("select verdict, created_at from access_checks where kind = 'gemini' order by created_at desc limit 1");
  const gOk = g.rows[0]?.verdict === "go" && now - new Date(g.rows[0].created_at).getTime() < MAX_AGE_MS;
  checks.push({ name: "gemini-go", ok: gOk, detail: gOk ? "latest Gemini check go" : "Gemini check not go in the last 3h" });

  const rv = await db.query("select count(*)::int as n from rule_versions");
  checks.push({ name: "rules-loaded", ok: rv.rows[0].n >= 1, detail: `${rv.rows[0].n} rule version(s)` });

  const cal = await db.query("select count(*)::int as n from trading_calendar where date >= current_date");
  checks.push({ name: "calendar-loaded", ok: cal.rows[0].n >= 3, detail: `${cal.rows[0].n} upcoming sessions` });

  checks.push({ name: "orders-not-frozen-here", ok: process.env.ORDERS_DISABLED !== "true", detail: "ORDERS_DISABLED is not true locally" });

  const t = spawnSync("npx", ["vitest", "run", "src/lib/trading"], { shell: true, encoding: "utf8" });
  checks.push({ name: "trading-guard-tests", ok: t.status === 0, detail: t.status === 0 ? "risk, order and exit tests pass" : "trading tests failed" });

  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"} preflight:${c.name} ${c.detail}`);
  const pass = checks.every((c) => c.ok);
  console.log(pass ? "PREFLIGHT PASS" : "PREFLIGHT FAIL");
  return pass;
}

async function setFlag(db: Db, enabled: boolean): Promise<void> {
  const value = enabled ? { enabled: true, armedAt: new Date().toISOString() } : { enabled: false, disarmedAt: new Date().toISOString() };
  await db.query(
    `insert into system_flags (key, value, updated_by, updated_at) values ('entries_enabled', $1, 'orders-switch.ts', now())
     on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
    [JSON.stringify(value)],
  );
}

const mode = process.argv.slice(2).find((a) => a.startsWith("--")) ?? "--status";
const db = await client();
try {
  if (mode === "--status") await status(db);
  else if (mode === "--preflight") process.exitCode = (await preflight(db)) ? 0 : 1;
  else if (mode === "--disarm") {
    await setFlag(db, false);
    console.log("PASS disarmed");
    await status(db);
  } else if (mode === "--arm") {
    if (!(await preflight(db))) {
      console.log("FAIL arm-refused");
      process.exitCode = 1;
    } else {
      await setFlag(db, true);
      console.log("PASS armed");
      await status(db);
    }
  } else {
    console.log("usage: --status | --preflight | --arm | --disarm");
    process.exitCode = 2;
  }
} finally {
  await db.end();
}
