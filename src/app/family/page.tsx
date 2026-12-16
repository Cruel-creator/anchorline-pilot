import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db/client";
import { ComplianceScoreboard } from "@/components/dash/ComplianceScoreboard";
import { DbDown } from "@/components/dash/DbDown";
import { Card, Empty, PageShell, Pnl, Unavailable } from "@/components/dash/ui";
import { loadFamilyShare } from "@/lib/dash/book";
import { loadCore } from "@/lib/dash/core";
import { familyShare, familyTradeLines } from "@/lib/dash/family";
import { usd0 } from "@/lib/dash/fmt";
import { dec } from "@/lib/dash/num";
import { formatPct, formatSignedUsd, formatUsd } from "@/lib/public/format";

// Family view: one representative family's share of the pilot, in everyday words. Mobile first, no jargon.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your family's share - Anchorline Pilot", robots: { index: false } };

export default async function FamilyPage() {
  const core = await loadCore();
  if (!core) return <DbDown title="Your family's share" />;
  const fam = await loadFamilyShare(getDb());
  const s = familyShare(core.account?.equity, fam.numerator, fam.denominator);
  const lines = familyTradeLines(core.trades, s.numerator, s.denominator);
  const up = s.pnlShare ? dec(s.pnlShare)! : null;
  const word = !up ? null : up.gt(0) ? "up" : up.lt(0) ? "down" : "unchanged";

  return (
    <PageShell dataView="family" title="Your family's share" lede="How your part of the pilot is doing, in plain words." asOf={core.asOf} now={core.now} width="narrow">
      {s.navShare === null ? (
        <Unavailable />
      ) : (
        <section data-family-headline className="rounded-lg border border-line bg-card px-4 py-5">
          <p className="text-sm text-muted">Your family&apos;s share is worth</p>
          <p className="mt-1 text-4xl font-semibold leading-none">{usd0(s.navShare)}</p>
          <p className="mt-2 text-base">
            {word === "unchanged" ? (
              "No change since the start."
            ) : (
              <>
                {word === "up" ? "Up" : "Down"} since the start: <Pnl v={s.pnlShare} className="font-semibold" />
                {s.returnFraction ? ` (${formatPct(s.returnFraction)})` : ""}
              </>
            )}
          </p>
          <p className="mt-2 text-xs text-faint">
            Started at {formatUsd(s.startShare)}. This is a paper account: no real money moves.
          </p>
        </section>
      )}

      <Card className="mt-4" title="How your share works">
        <p className="text-sm leading-relaxed text-muted">
          The pilot trades one pool of $100,000, split into {s.denominator} equal parts. Your family holds {s.numerator} of them, so every gain or loss on the pool is shared in the same proportion. The bot buys a stock only when a specific news story justifies it, and sells every position within three trading days.
        </p>
      </Card>

      <Card className="mt-4" title="What the bot has done" aside={`${lines.length} most recent`}>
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
                  <Link href={`/trades/${l.tradeId}`} className="text-accent underline underline-offset-2">
                    See exactly why
                  </Link>
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="mt-4" title="Does it add up?" tip="The share shown to each family, times the number of families, should equal the pilot's total value.">
        {s.sumOfShares && s.totalNav ? (
          <p data-reconciliation className="text-sm leading-relaxed">
            {s.denominator} × {formatUsd(s.navShare!)} = {formatUsd(s.sumOfShares)}. The pilot&apos;s total is {formatUsd(s.totalNav)}.{" "}
            {dec(s.roundingDiff!)!.isZero() ? "They match exactly." : `The ${formatSignedUsd(s.roundingDiff!).replace("+", "")} difference is only rounding each share to the cent.`}
          </p>
        ) : (
          <p className="text-sm text-muted">The check will appear when account data is available.</p>
        )}
      </Card>

      <div className="mt-4">
        <ComplianceScoreboard board={core.board} compact />
      </div>
    </PageShell>
  );
}
