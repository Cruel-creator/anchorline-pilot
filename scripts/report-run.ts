// Local one-shot for the pre-open report. Prints names, counts, statuses and booleans only: never article text,
// addresses or keys. Nothing here can send mail or place an order; --store builds over a read-only broker.
//
//   npx tsx scripts/report-run.ts --preview [--date YYYY-MM-DD]
//   npx tsx scripts/report-run.ts --store   [--date YYYY-MM-DD]     (stored with buildMode "script": shown as built manually)
//   npx tsx scripts/report-run.ts --status  [--date YYYY-MM-DD]
//   npx tsx scripts/report-run.ts --check-page [--date YYYY-MM-DD] [--url http://localhost:3000]
//
// The default date is the most recent session strictly before today's ET date. The production verification date
// is 2026-12-11 (no live job ever builds it).
import { existsSync } from "node:fs";
import { closeDb, getDb } from "../src/db/client";
import { loadReportSessions, createDefaultReader } from "../src/lib/reports/dailyReport";
import { buildReportFacts, type ReportDb } from "../src/lib/reports/facts";
import { reportSubject } from "../src/lib/reports/render";
import { ensureReport, loadReportRow } from "../src/lib/reports/store";
import { etDateOf } from "../src/lib/public/format";
import { publicUrl } from "../src/lib/publicUrl";
import { safeErrorText } from "../src/lib/redact";

if (existsSync(".env.local")) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.log("note: .env.local could not be loaded");
  }
}

const MODES = ["--preview", "--store", "--status", "--check-page"] as const;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DB_URL_RE = /postgres(?:ql)?:\/\//i;

async function main(): Promise<number> {
  const mode = MODES.find((m) => process.argv.includes(m));
  if (!mode) {
    console.log(`FAIL usage: pass one of ${MODES.join(" ")}`);
    return 2;
  }
  const db = getDb() as unknown as ReportDb;
  const now = new Date();
  const today = etDateOf(now);

  let date = arg("--date");
  const sessions = await loadReportSessions(db, date ?? today);
  if (!date) {
    // Most recent session strictly before today's ET date.
    const mid = new Date(`${today}T12:00:00Z`);
    const from = new Date(mid.getTime() - 14 * 86_400_000).toISOString().slice(0, 10);
    const recent = (await loadReportSessions(db, today)).filter((s) => s.date < today && s.date >= from);
    date = recent.length ? recent[recent.length - 1].date : undefined;
    if (!date) {
      console.log("FAIL date: no recent session found in the cached calendar");
      return 1;
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    console.log("FAIL date: expected YYYY-MM-DD");
    return 2;
  }
  if (date > today) {
    console.log("FAIL date: refusing a date in the future");
    return 1;
  }
  const all = date === today ? sessions : await loadReportSessions(db, date);
  if (!all.some((s) => s.date === date)) {
    console.log("FAIL date: not a session in the cached calendar");
    return 1;
  }
  console.log(`date=${date}`);

  if (mode === "--preview") {
    const facts = await buildReportFacts({ db, reader: createDefaultReader(), sessions: all, now }, { sessionDate: date, buildMode: "script" });
    console.log(
      `PASS preview bought=${facts.bought.length} sold=${facts.sold.length} open=${facts.open.length} earlier=${facts.earlier.length} rule_changes=${facts.ruleChanges.length} degraded=${facts.degraded.join(",") || "none"} subject="${reportSubject(facts)}"`,
    );
    return 0;
  }

  if (mode === "--store") {
    const baseUrl = publicUrl("/").replace(/\/+$/, "");
    const { outcome, row } = await ensureReport({ db, reader: createDefaultReader(), sessions: all, now, baseUrl }, { sessionDate: date, buildMode: "script" });
    console.log(`PASS store outcome=${outcome} status=${row.status}`);
    return 0;
  }

  if (mode === "--status") {
    const row = await loadReportRow(db, date);
    if (!row) {
      console.log("NONE");
      return 0;
    }
    console.log(`status=${row.status} attempts=${row.sendAttempts} sent_at=${row.sentAt ? row.sentAt.toISOString() : "none"}`);
    return row.status === "failed" ? 1 : 0;
  }

  // --check-page: logged out, no cookies, redirects not followed.
  const base = (arg("--url") ?? publicUrl("/")).replace(/\/+$/, "");
  const res = await fetch(`${base}/reports/${date}`, { redirect: "manual", headers: { "user-agent": "anchorline-report-run" } });
  const html = await res.text();
  let fails = 0;
  const check = (name: string, ok: boolean, detail = "") => {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : ` ${detail}`}`);
    if (!ok) fails += 1;
  };
  check("page-200", res.status === 200, `status=${res.status}`);
  check("page-marker", html.includes(`data-report-date="${date}"`));
  check("page-freshness", /data-freshness="[^"]+"/.test(html));
  const location = res.headers.get("location");
  check("page-no-login-redirect", res.status < 300 || res.status >= 400 ? !/vercel\.com\/login/i.test(location ?? "") : false, `redirect=${res.status}`);
  const text = html.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " ");
  const leaks: string[] = [];
  if (EMAIL_RE.test(html)) leaks.push("email-address");
  if (html.includes("Bearer") || html.includes("manual:")) leaks.push("bearer-or-execution-id");
  if (DB_URL_RE.test(html)) leaks.push("database-url");
  if (UUID_RE.test(text)) leaks.push("uuid-in-text");
  check("page-no-leak", leaks.length === 0, `found=${leaks.join(",")}`);
  return fails === 0 ? 0 : 1;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.log(`FAIL error ${safeErrorText(err)}`);
    await closeDb();
    process.exit(1);
  });
