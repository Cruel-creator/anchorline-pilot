import { etDateOf } from "@/lib/public/format";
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
  const days = [...new Set(events.map(e=>etDateOf(e.at)))].map(day=>{
    const list=events.filter(e=>etDateOf(e.at)===day);
    const buys=list.filter(e=>e.kind==="bought").length;
    return { day, list, buys, sales:list.length-buys };
  });
  const max=Math.max(1,...days.map(d=>d.list.length));
  return <PageShell dataView="activity" title="Activity" lede="Latest purchases and sales in New York time. Select a trade to see its source." asOf={core.asOf} now={core.now} width="hero">
    {days.length>0 && <div className="activity-bars">
      <h2>Trading activity</h2>
      <p>Latest {events.length} events · <b>Purchases</b> and <em>sales</em></p>
      {days.map(d=><a key={d.day} href={"#day-"+d.day} aria-label={d.day+", "+d.buys+" purchases, "+d.sales+" sales"}>
        {new Date(d.day).toLocaleDateString("en-GB",{day:"numeric",month:"short",timeZone:"UTC"})}
        <span><i style={{width:d.buys/max*100+"%"}}/><i style={{width:d.sales/max*100+"%"}}/></span>
        {d.list.length}
      </a>)}
    </div>}
    {days.map(d=><section className="activity-day" id={"day-"+d.day} key={d.day}>
      <h2>{new Date(d.day).toLocaleDateString("en-GB",{dateStyle:"full",timeZone:"UTC"})}</h2>
      {d.list.map(e=><Link key={e.tradeId+e.kind} prefetch={false} href={`/trades/${e.tradeId}`}>
        <span data-event={e.kind}>{e.kind==="bought"?"↘ Bought":"↗ Sold"}</span>
        <strong>{e.symbol}</strong>
        {e.pnlPct && <PctPnl v={e.pnlPct}/>}
        <time dateTime={e.at.toISOString()}>{shortEt(e.at).split(", ").pop()}</time>
      </Link>)}
    </section>)}
    {!events.length && <p className="py-8 text-muted">No purchases or sales recorded yet.</p>}
  </PageShell>;
}
