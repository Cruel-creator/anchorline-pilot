import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db/client";
import { ComplianceScoreboard } from "@/components/dash/ComplianceScoreboard";
import { DbDown } from "@/components/dash/DbDown";
import { HeroChart, HeroFigure, QuietCard, RangeChips } from "@/components/dash/Hero";
import { Empty, PageShell, Pnl, Unavailable } from "@/components/dash/ui";
import { loadFamilyShare } from "@/lib/dash/book";
import { loadCore } from "@/lib/dash/core";
import { familyShare, familyTradeLines } from "@/lib/dash/family";
import { usd0 } from "@/lib/dash/fmt";
import { dec } from "@/lib/dash/num";
import { filterSeries, parseRange } from "@/lib/dash/range";
import { formatSignedUsd, formatUsd } from "@/lib/public/format";

// Family view: one representative family's share of the pilot, in everyday words. Mobile first, no jargon.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your family's share - Anchorline Pilot", robots: { index: false } };

export default async function FamilyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const range = parseRange(await searchParams);
  const core = await loadCore();
  if (!core) return <DbDown title="Your family's share" />;
  const fam = await loadFamilyShare(getDb());
  const s = familyShare(core.account?.equity, fam.numerator, fam.denominator);
  const lines = familyTradeLines(core.trades, s.numerator, s.denominator);
  const up = s.pnlShare ? dec(s.pnlShare)! : null;
  const frac = s.numerator / s.denominator;
  const series = filterSeries(core.series, range, core.todayEt).map((p) => ({ date: p.date, value: p.value * frac }));
  const word = !up ? null : up.gt(0) ? "up" : up.lt(0) ? "down" : "unchanged";

  return (
    <PageShell dataView="family" title="Your family's share" lede="How your part of the pilot is doing, in plain words." asOf={core.asOf} now={core.now} width="hero">
      <div className="mt-6">
        {s.navShare === null ? (
          <Unavailable />
        ) : (
          <div data-family-headline>
            <HeroFigure
              label="Your family's share is worth"
              value={usd0(s.navShare)}
              pnl={word === "unchanged" ? null : s.pnlShare}
              pct={s.returnFraction}
              foot={`Started at ${formatUsd(s.startShare)}. This is a paper account: no real money moves.`}
            />
            {word === "unchanged" ? <p className="mt-1 text-base">No change since the start.</p> : null}
          </div>
        )}
      </div>

      {s.navShare === null || series.length<2 ? null : (
        <div className="mt-8">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 className="text-sm font-semibold text-ink">Your share over time</h2>
            <RangeChips base="/family" range={range} />
          </div>
          <HeroChart points={series} baseline={Number(s.startShare)} label="Your family's share of the portfolio over time compared with its starting value" note="The dashed line marks your starting share." />
        </div>
      )}

      <section className="family-parts">
        <h2>Your part of the pool</h2>
        <p>{s.numerator} of {s.denominator} equal shares</p>
        <div aria-hidden="true" className="part-track"><i style={{width:(frac*100)+"%"}}/></div>
      </section>
      <QuietCard className="mt-6" title="How your share works">
        <p className="text-sm leading-relaxed text-muted">
          The pilot trades one pool of $100,000, split into {s.denominator} equal parts. Your family holds {s.numerator} of them, so every gain or loss on the pool is shared in the same proportion. The bot buys a stock only when a specific news story justifies it, and sells every position within three trading days.
        </p>
      </QuietCard>

      <QuietCard className="mt-6" title="What the bot has done" aside={`${lines.length} most recent`}>
        {lines.length === 0 ? (
          <Empty>No trades yet. The bot trades only when a specific news event clears the bar.</Empty>
        ) : (
          <ul role="list" className="divide-y divide-line" data-family-trades>
            {lines.map((l) => (
              <li key={l.tradeId} className="py-3">
                <p className="flex items-baseline justify-between gap-3">
                  <span className="font-semibold">{l.symbol}</span>
                  <span className="text-sm">
                    {l.state === "closed" ? (
                      <>
                        Your share: <Pnl v={l.shareOfPnl} />
                      </>
                    ) : (
                      <span className="text-muted">Still holding</span>
                    )}
                  </span>
                </p>
                {l.headline ? <p className="mt-0.5 text-sm text-muted">{l.headline}</p> : null}
                <p className="mt-0.5 text-sm">{l.words}</p>
                <p className="mt-1 text-xs">
                  <Link prefetch={false} href={`/trades/${l.tradeId}`} className="text-accent underline underline-offset-2">
                    See exactly why
                  </Link>
                </p>
              </li>
            ))}
          </ul>
        )}
      </QuietCard>

      <QuietCard className="mt-6" title="Does it add up?" tip="The share shown to each family, times the number of families, should equal the pilot's total value.">
        {s.sumOfShares && s.totalNav ? (
          <p data-reconciliation className="text-sm leading-relaxed">
            {s.denominator} × {formatUsd(s.navShare!)} = {formatUsd(s.sumOfShares)}. The pilot&apos;s total is {formatUsd(s.totalNav)}.{" "}
            {dec(s.roundingDiff!)!.isZero() ? "They match exactly." : `The ${formatSignedUsd(s.roundingDiff!).replace("+", "")} difference is only rounding each share to the cent.`}
          </p>
        ) : (
          <p className="text-sm text-muted">The check will appear when account data is available.</p>
        )}
      </QuietCard>

      <div className="mt-4">
        <ComplianceScoreboard board={core.board} compact />
      </div>
    </PageShell>
  );
}
