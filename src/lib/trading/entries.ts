import { and, desc, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { judgements, newsItems, riskDecisions, signals, trades } from "@/db/tables";
import { currentSession, type Session } from "@/lib/calendar/sessions";
import type { Clock } from "@/lib/clock";
import { safeErrorText } from "@/lib/redact";
import type { BrokerPort } from "./broker";
import { sectorOf } from "@/lib/research/sectors";
import type { ProfileArgs, RiskProfile } from "@/lib/research/profile";
import { evaluateGuards } from "./guards";
import { loadGuardHistory, loadRegime, loadTradedNewsItems, sectorExposures } from "./guardData";
import { evaluateEntry, snapshotDigest, type Check, type Decision, type Snapshot } from "./risk";
import { easternDate } from "./exits";
import type { ActiveRules } from "./rules";
import { placeEntry, type PlaceResult } from "./orders";
import type { SwitchState } from "./switch";

// Entry drain (RISK-01, D-13, D-18). Reads queued signals, evaluates each with the one gate, stores the
// decision before anything else happens, and (live only) hands approved entries to the order module.
// Shadow mode writes exactly one risk_decisions row per signal and nothing else but signal bookkeeping.

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "transaction">;

const MAX_CANDIDATES = 10;

export async function buildSnapshot(args: {
  db: Pick<Db, "select">;
  broker: BrokerPort;
  now: Date;
  sessions: readonly Session[];
}): Promise<Snapshot> {
  const { db, broker, now, sessions } = args;
  const [clock, account, safety, positions, openOrders, tradeRows] = await Promise.all([
    broker.getClock(),
    broker.getAccount(),
    broker.getSafetyState(),
    broker.getPositions(),
    broker.getOpenOrders(),
    db
      .select({ symbol: trades.symbol })
      .from(trades)
      .where(inArray(trades.status, ["pending_entry", "open", "pending_exit"])),
  ]);
  const session = currentSession(sessions, now);
  const inSession = !!session && session.openUtc.getTime() <= now.getTime() && now.getTime() < session.closeUtc.getTime();
  const working = openOrders.filter((o) => o.status !== "");
  const symbols = new Set<string>(positions.map((p) => p.symbol));
  for (const o of working) if (o.side === "buy") symbols.add(o.symbol);
  return {
    now,
    // Fail closed: the broker clock and the cached calendar must both say open.
    market: { isOpen: clock.isOpen && inSession, openUtc: session?.openUtc ?? null, closeUtc: session?.closeUtc ?? null },
    account: {
      equity: account.equity,
      cash: account.cash,
      status: account.status,
      tradingBlocked: account.tradingBlocked,
      maxMarginMultiplier: safety.maxMarginMultiplier,
      noShorting: safety.noShorting,
    },
    positions: positions.map((p) => ({ symbol: p.symbol, qty: p.qty, marketValue: p.marketValue })),
    openOrders: working.map((o) => ({
      id: o.id,
      symbol: o.symbol,
      side: o.side,
      qty: o.qty,
      filledQty: o.filledQty,
      limitPrice: o.limitPrice,
    })),
    quote: null,
    asset: null,
    openTradeSymbols: tradeRows.map((r) => r.symbol),
    openPositionCount: symbols.size,
  };
}

/** Company risk profile and market regime sources. Absent (null or undefined) only in legacy tests: production always supplies them. */
export interface RiskDeps {
  buildProfile: (args: ProfileArgs) => Promise<RiskProfile>;
}

export interface DrainDeps {
  db: Db;
  risk?: RiskDeps | null;
  /** Tests only: fixed history and regime instead of the shared database and live prices (keeps tests deterministic). */
  guardInputs?: { history?: Awaited<ReturnType<typeof loadGuardHistory>>; regime?: Awaited<ReturnType<typeof loadRegime>> };
  broker: BrokerPort;
  clock: Clock;
  sessions: readonly Session[];
  rules: ActiveRules;
  sw: SwitchState;
  sleep?: (ms: number) => Promise<void>;
}

export interface DrainOpts {
  /** Tests only (D-24): drain negative alpaca_news_id signals instead of real ones. Requires shadow mode. */
  includeTestSignals?: boolean;
  /** Tests only: restrict to these signal ids. */
  signalIds?: string[];
  limit?: number;
}

export interface DrainStats {
  mode: SwitchState["mode"];
  candidates: number;
  decisions: number;
  approved: number;
  rejected: number;
  expired: number;
  retryable_skipped: number;
  infra_errors: number;
  placed: number;
  already_placed: number;
  broker_rejected: number;
  intent_pending: number;
  placement_errors: number;
  alerts: string[];
}

function newStats(sw: SwitchState): DrainStats {
  return {
    mode: sw.mode,
    candidates: 0,
    decisions: 0,
    approved: 0,
    rejected: 0,
    expired: 0,
    retryable_skipped: 0,
    infra_errors: 0,
    placed: 0,
    already_placed: 0,
    broker_rejected: 0,
    intent_pending: 0,
    placement_errors: 0,
    alerts: [],
  };
}

export async function drainSignals(deps: DrainDeps, opts: DrainOpts = {}): Promise<DrainStats> {
  const { db, broker, clock, sessions, rules, sw } = deps;
  const stats = newStats(sw);
  const live = sw.entriesEnabled && sw.writesAllowed;
  if (opts.includeTestSignals && live) throw new Error("DRAIN_TEST_SIGNALS_REQUIRE_SHADOW");
  const now = clock.now();

  const conditions = [
    eq(signals.status, "queued"),
    or(isNull(signals.eligibleFrom), lte(signals.eligibleFrom, now)),
    // D-24: production never touches non-positive ids; tests touch only negative ones.
    opts.includeTestSignals ? lt(newsItems.alpacaNewsId, 0) : gt(newsItems.alpacaNewsId, 0),
  ];
  if (!live) {
    conditions.push(
      sql`not exists (select 1 from risk_decisions rd where rd.signal_id = ${signals.id} and rd.intent->>'mode' = 'shadow')`,
    );
  }
  if (opts.signalIds) conditions.push(inArray(signals.id, opts.signalIds));

  const candidates = await db
    .select({ signal: signals, news: newsItems, judgement: judgements })
    .from(signals)
    .innerJoin(newsItems, eq(signals.newsItemId, newsItems.id))
    .innerJoin(judgements, eq(signals.judgementId, judgements.id))
    .where(and(...conditions))
    .orderBy(desc(signals.score))
    .limit(Math.min(opts.limit ?? MAX_CANDIDATES, MAX_CANDIDATES));
  stats.candidates = candidates.length;
  if (candidates.length === 0) return stats;

  let snap: Snapshot;
  let guardHistory: Awaited<ReturnType<typeof loadGuardHistory>> | null = deps.guardInputs?.history ?? null;
  let regime: Awaited<ReturnType<typeof loadRegime>> | null = deps.guardInputs?.regime ?? null;
  try {
    snap = await buildSnapshot({ db, broker, now, sessions });
  } catch (err) {
    stats.infra_errors += 1;
    stats.alerts.push(`snapshot: ${safeErrorText(err)}`);
    return stats;
  }

  for (const { signal, news, judgement } of candidates) {
    const symbol = signal.symbol.toUpperCase();
    let quote: Awaited<ReturnType<BrokerPort["getQuote"]>>;
    let asset: Awaited<ReturnType<BrokerPort["getAsset"]>>;
    try {
      [quote, asset] = await Promise.all([broker.getQuote(symbol), broker.getAsset(symbol)]);
    } catch {
      // Infrastructure failure: leave the signal queued for the next tick.
      stats.infra_errors += 1;
      continue;
    }

    const signalAgeMinutes = (now.getTime() - news.publishedAt.getTime()) / 60_000;
    const candidateSnap: Snapshot = { ...snap, quote, asset };
    let decision: Decision = evaluateEntry(
      { symbol, score: signal.score ?? "0", signalAgeMinutes },
      candidateSnap,
      rules.config,
    );
    if (!decision.approved && decision.retryable) {
      stats.retryable_skipped += 1;
      continue;
    }

    // Company check, stops, risk-based sizing, cooldowns and breakers (spec 12.1 to 12.3). Only for an entry the
    // plain gate already approved, so no data is fetched for signals that fail on the basics. This second pass can
    // only shrink the order or block it.
    let profile: RiskProfile | null = null;
    if (decision.approved && deps.risk) {
      try {
        profile = await deps.risk.buildProfile({
          symbol,
          newsItemId: news.id,
          catalystType: judgement.catalystType,
          headline: news.headline,
          entryPrice: decision.limitPrice ?? "",
        });
        guardHistory ??= await loadGuardHistory(db, easternDate(now));
        regime ??= await loadRegime(broker);
        const traded = await loadTradedNewsItems(db, news.id, symbol);
        const extra: Check[] = [
          { name: "company_profile", pass: true, value: `quality ${profile.quality.score}`, limit: null, detail: profile },
          ...profile.blocks.map((b): Check => ({ name: `company_${b.code}`, pass: false, value: b.reason, limit: "no earnings or fresh negative news", note: b.code })),
          ...evaluateGuards({
            symbol,
            source: news.source,
            catalyst: judgement.catalystType,
            sector: sectorOf(symbol),
            newsItemId: news.id,
            today: easternDate(now),
            sessions,
            closed: guardHistory.closed,
            tradedNewsItemIds: traded,
            exposures: sectorExposures(candidateSnap),
            equity: candidateSnap.account.equity,
            newNotional: decision.notional ?? "0",
            entriesThisTick: stats.approved,
            prevCloseEquity: guardHistory.prevCloseEquity,
            threeSessionsAgoEquity: guardHistory.threeSessionsAgoEquity,
            spyChange: regime.spyChange,
            vixyChange: regime.vixyChange,
          }),
        ];
        decision = evaluateEntry(
          {
            symbol,
            score: signal.score ?? "0",
            signalAgeMinutes,
            risk: { stopDistance: profile.stop?.distance ?? null, qualityMultiplier: String(profile.quality.multiplier) },
            extra,
          },
          candidateSnap,
          rules.config,
        );
      } catch (err) {
        // Fail closed: if the risk pass itself breaks, the entry waits for the next tick.
        stats.infra_errors += 1;
        stats.alerts.push(`risk:${symbol}: ${safeErrorText(err).slice(0, 100)}`);
        continue;
      }
      if (!decision.approved && decision.retryable) {
        // A breaker or a data outage: keep the signal queued, but write the block down once per distinct reason.
        stats.retryable_skipped += 1;
        const signature = decision.checks.filter((c) => !c.pass).map((c) => `${c.name}:${c.note ?? ""}`).join("|");
        const [last] = await db.select({ checks: riskDecisions.checks }).from(riskDecisions).where(eq(riskDecisions.signalId, signal.id)).orderBy(desc(riskDecisions.createdAt)).limit(1);
        const lastSig = ((last?.checks as Check[] | undefined) ?? []).filter((c) => !c.pass).map((c) => `${c.name}:${c.note ?? ""}`).join("|");
        if (signature !== lastSig) {
          await db.insert(riskDecisions).values({
            signalId: signal.id,
            intent: { kind: "entry", mode: live ? "live" : "shadow", symbol, qty: 0, blocked: "transient", score: signal.score, profile },
            snapshotDigest: snapshotDigest(candidateSnap, symbol),
            checks: decision.checks,
            approved: false,
            adjustedQty: 0,
            ruleVersionId: rules.id,
          });
          stats.decisions += 1;
        }
        continue;
      }
    }

    const mode = live ? "live" : "shadow";
    const [row] = await db
      .insert(riskDecisions)
      .values({
        signalId: signal.id,
        intent: {
          kind: "entry",
          mode,
          symbol,
          qty: decision.qty,
          limitPrice: decision.limitPrice,
          notional: decision.notional,
          score: signal.score,
          signalAgeMinutes: Math.round(signalAgeMinutes * 10) / 10,
          ...(profile ? { profile, sector: sectorOf(symbol) } : {}),
        },
        snapshotDigest: snapshotDigest(candidateSnap, symbol),
        checks: decision.checks,
        approved: decision.approved,
        adjustedQty: decision.qty,
        ruleVersionId: rules.id,
      })
      .returning({ id: riskDecisions.id });
    stats.decisions += 1;

    if (decision.sizing) {
      await db
        .update(signals)
        .set({ refPrice: decision.sizing.ask, targetNotional: decision.sizing.targetNotional })
        .where(eq(signals.id, signal.id));
    }

    if (!decision.approved) {
      const terminal = decision.terminalStatus ?? "rejected";
      await db.update(signals).set({ status: terminal }).where(eq(signals.id, signal.id));
      if (terminal === "expired") stats.expired += 1;
      else stats.rejected += 1;
      continue;
    }

    stats.approved += 1;
    if (!live) continue; // shadow: the decision row is the whole record; the signal stays queued

    try {
      const result = await placeApprovedEntry(deps, {
        signal,
        news,
        judgement,
        decision,
        riskDecisionId: row.id,
        checks: decision.checks,
        equity: candidateSnap.account.equity,
        cash: candidateSnap.account.cash,
        profile,
      });
      if (result.status === "submitted" || result.status === "adopted") stats.placed += 1;
      else if (result.status === "already_placed") stats.already_placed += 1;
      else if (result.status === "rejected") stats.broker_rejected += 1;
      else stats.intent_pending += 1;
      // The next candidate must see the new working order and the reduced cash.
      snap = await buildSnapshot({ db, broker, now, sessions });
    } catch (err) {
      stats.placement_errors += 1;
      stats.alerts.push(`place:${symbol}: ${safeErrorText(err)}`);
      break;
    }
  }
  return stats;
}

export interface ApprovedEntry {
  signal: typeof signals.$inferSelect;
  news: typeof newsItems.$inferSelect;
  judgement: typeof judgements.$inferSelect;
  decision: Decision;
  riskDecisionId: string;
  checks: Decision["checks"];
  equity: string;
  cash: string;
  profile?: RiskProfile | null;
}

async function placeApprovedEntry(deps: DrainDeps, e: ApprovedEntry): Promise<PlaceResult> {
  const { signal, news, judgement, decision } = e;
  const symbol = signal.symbol.toUpperCase();
  return placeEntry(
    { db: deps.db, broker: deps.broker, sw: deps.sw, clock: deps.clock, ...(deps.sleep ? { sleep: deps.sleep } : {}) },
    {
      signalId: signal.id,
      newsItemId: news.id,
      alpacaNewsId: news.alpacaNewsId,
      symbol,
      qty: decision.qty,
      limitPrice: decision.limitPrice ?? "",
      riskDecisionId: e.riskDecisionId,
      ruleVersionId: deps.rules.id,
      headline: news.headline,
      url: news.url,
      source: news.source,
      rationale: signal.rationale ?? judgement.reason ?? "",
      scoreComponents: {
        conviction: signal.conviction,
        trust_multiplier: signal.trustMultiplierUsed,
        score: signal.score,
        threshold: signal.thresholdUsed,
        catalyst_type: judgement.catalystType,
        judgement_id: judgement.id,
        model: judgement.model,
        prompt_version: judgement.promptVersion,
      },
      gateResults: {
        checks: e.checks,
        sizing: {
          equity: e.equity,
          cash: e.cash,
          qty: decision.qty,
          limit_price: decision.limitPrice,
          notional: decision.notional,
          ...(decision.sizing?.riskQty !== undefined ? { risk_qty: decision.sizing.riskQty, stop_distance: decision.sizing.stopDistance } : {}),
        },
      },
      ...(e.profile
        ? { risk: { atr: e.profile.atr, qualityScore: String(e.profile.quality.score), sector: sectorOf(symbol), profile: e.profile } }
        : {}),
    },
  );
}
