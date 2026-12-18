import Link from "next/link";
import { DbDown } from "@/components/dash/DbDown";
import { PageShell, PctPnl } from "@/components/dash/ui";
import { recentActivity } from "@/lib/dash/activity";
import { loadCore } from "@/lib/dash/core";
import { shortEt } from "@/lib/dash/fmt";

export const dynamic = "force-dynamic";
export const metadata = {title:"Activity · Anchorline", robots:{index:false}};

export default async function ActivityPage() {
  const core = await loadCore();
  if (!core) return <DbDown title="Activity" />;
  const events = recentActivity(core.trades, 50);
  return <PageShell dataView="activity" title="Activity" lede="Latest purchases and sales in New York time. Select a trade to see its source." asOf={core.asOf} now={core.now} width="hero">
    <ul className="divide-y divide-line border-y border-line">
      {events.map(e => <li key={e.tradeId + e.kind}>
        <Link prefetch={false} href={`/trades/${e.tradeId}`} className="flex flex-wrap items-center gap-3 py-4 text-sm hover:bg-accent-soft">
          <span className="w-14 text-muted">{e.kind === "bought" ? "Bought" : "Sold"}</span>
          <strong>{e.symbol}</strong>
          {e.pnlPct && <PctPnl v={e.pnlPct}/>}
          <time className="ml-auto text-xs text-muted" dateTime={e.at.toISOString()}>{shortEt(e.at)}</time> ›
        </Link>
      </li>)}
    </ul>
    {!events.length && <p className="py-8 text-muted">No purchases or sales recorded yet.</p>}
  </PageShell>;
}
