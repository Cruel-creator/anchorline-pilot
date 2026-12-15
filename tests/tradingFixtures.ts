import { judgements, newsItems, signals } from "@/db/tables";
import type { createScriptDb } from "@/db/client";
import { buildFixtureSessions } from "@/lib/calendar/fixtures";
import { toSession } from "@/lib/calendar/sessions";
import { fixedClock } from "@/lib/clock";
import { loadActiveRules } from "@/lib/trading/rules";
import { decideSwitch } from "@/lib/trading/switch";

// Shared fixtures for the trading integration tests. The database is shared with production (D-24):
// every test runs in a transaction that is rolled back, with negative news ids and the symbol ZZTEST.
export type TestDb = ReturnType<typeof createScriptDb>["db"];

export class Rollback extends Error {}

export async function inRollbackTx(script: ReturnType<typeof createScriptDb>, fn: (tx: TestDb) => Promise<void>): Promise<void> {
  try {
    await script.db.transaction(async (tx) => {
      await fn(tx as unknown as TestDb);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

/** A Wednesday, 10:30 ET: inside the session, past the entry delay, well before the close. */
export const NOW_ISO = "2026-12-16T15:30:00Z";
export const NOW = new Date(NOW_ISO);
export const clock = fixedClock(NOW_ISO);
export const SESSIONS = buildFixtureSessions("2026-12-07", "2027-01-15").map(toSession);

export const SHADOW = decideSwitch({ envDisabled: undefined, flagValue: null });
export const LIVE = decideSwitch({ envDisabled: undefined, flagValue: { enabled: true } });
export const FROZEN = decideSwitch({ envDisabled: "true", flagValue: { enabled: true } });

export const activeRules = (db: TestDb) => loadActiveRules(db, NOW);

export async function seedSignal(
  db: TestDb,
  opts: { i: number; symbol?: string; score?: string; ageMinutes?: number; status?: string; positive?: boolean },
) {
  const symbol = opts.symbol ?? "ZZTEST";
  const rules = await activeRules(db);
  // Negative ids are never drained in production (D-24). A positive id is only used inside a transaction that
  // is rolled back (so it is never visible to the production drain) to exercise the live drain path.
  const alpacaNewsId = opts.positive ? 900_000_000 + opts.i : -9_200_000 - opts.i;
  const [news] = await db
    .insert(newsItems)
    .values({
      alpacaNewsId,
      headline: `ZZTEST headline ${opts.i}`,
      summary: "ZZTEST summary",
      url: `https://example.test/trading-${opts.i}`,
      source: "benzinga",
      author: "Test Author",
      symbols: [symbol],
      publishedAt: new Date(NOW.getTime() - (opts.ageMinutes ?? 20) * 60_000),
      status: "judged",
    })
    .returning();
  const [j] = await db
    .insert(judgements)
    .values({
      newsItemId: news.id,
      ticker: symbol,
      decision: "BUY",
      conviction: "0.900",
      catalystType: "guidance",
      evidenceQuote: "raised its outlook",
      reason: "Guidance was raised for the full year.",
      model: "test-model-zz",
      promptVersion: "test-v1",
      valid: true,
    })
    .returning();
  const [sig] = await db
    .insert(signals)
    .values({
      newsItemId: news.id,
      judgementId: j.id,
      symbol,
      conviction: "0.900",
      trustMultiplierUsed: "1.000000",
      score: opts.score ?? "0.900000",
      thresholdUsed: "0.650000",
      status: opts.status ?? "queued",
      eligibleFrom: new Date(NOW.getTime() - 60_000),
      expiresAt: new Date(NOW.getTime() + 86_400_000),
      rationale: "Guidance was raised for the full year. Evidence: raised its outlook",
      ruleVersionId: rules.id,
    })
    .returning();
  return { alpacaNewsId, newsItemId: news.id, judgementId: j.id, signalId: sig.id, rulesId: rules.id };
}
