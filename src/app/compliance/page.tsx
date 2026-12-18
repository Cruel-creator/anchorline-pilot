import type { Metadata } from "next";
import Link from "next/link";
import { ComplianceScoreboard } from "@/components/dash/ComplianceScoreboard";
import { DbDown } from "@/components/dash/DbDown";
import { Card, PageShell } from "@/components/dash/ui";
import { loadCore } from "@/lib/dash/core";

// Compliance scoreboard on its own page. Same loader path as every other view.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Compliance - Anchorline Pilot", robots: { index: false } };

export default async function CompliancePage() {
  const core = await loadCore();
  if (!core) return <DbDown title="Compliance" />;
  return (
    <PageShell dataView="compliance" title="Compliance" lede="The rules the bot can never break, checked against live data." asOf={core.asOf} now={core.now}>
      <ComplianceScoreboard board={core.board} cash={core.account?.cash} />
      <Card className="mt-4" title="What these rules mean">
        <ul role="list" className="space-y-2 text-sm text-muted">
          <li>
            <span className="font-semibold text-ink">Largest position:</span> no single stock may be more than 10% of the portfolio, so one bad bet cannot sink it.
          </li>
          <li>
            <span className="font-semibold text-ink">Cash:</span> never below zero. The bot does not borrow and does not short.
          </li>
          <li>
            <span className="font-semibold text-ink">Oldest position:</span> every position is sold within three trading days, counted on exchange sessions, not calendar days.
          </li>
          <li>
            <span className="font-semibold text-ink">Trades without a news link:</span> must be zero. Every trade traces to one linked article.
          </li>
          <li>
            <span className="font-semibold text-ink">Completed trades:</span> the pilot needs 20 trades that were bought and sold.
          </li>
        </ul>
        <p className="mt-3 text-sm">
          <Link href="/trades" className="text-accent underline underline-offset-2">
            See every trade
          </Link>
        </p>
      </Card>
    </PageShell>
  );
}
