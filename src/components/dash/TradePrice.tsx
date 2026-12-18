import { ChartProbe } from "./ChartProbe";
import { unstable_cache } from "next/cache";
import { getAlpaca } from "@/lib/alpaca/client";
import type { TraceView } from "@/lib/public/trades";
import { formatQty, formatUsd } from "@/lib/public/format";
import { shortEt } from "@/lib/dash/fmt";
import { Pnl } from "./ui";

const hour = 3600000;
type Point = { time:number; price:number };
const history = unstable_cache(async (symbol:string, entry:number, exit:number|null) => {
  const start = new Date(entry - 24*hour);
  const end = new Date(Math.min(Date.now(), (exit ?? Date.now()) + 4*hour));
  if (end <= start || end.getTime()-entry > 30*24*hour) return [];
  const result = await getAlpaca().marketData.stocks.stockBars({
    symbols:symbol, timeframe:"15Min", feed:"iex", adjustment:["raw"],
    start, end, limit:10000, sort:"asc"
  }, {signal:AbortSignal.timeout(4500)});
  return (result.bars?.[symbol] ?? []).map(b => ({
    time:Math.min(end.getTime(), b.t.getTime()+hour/4), price:b.c
  })).filter(p=>Number.isFinite(p.time) && Number.isFinite(p.price) && p.price>0);
}, ["trade-price-v1"], {revalidate:300});

export async function TradePrice({ view }: { view: TraceView }) {
  const {trade:t, orders} = view;
  if (!t.entryAt) return null;
  const bars = await history(t.symbol,t.entryAt.getTime(),t.exitAt?.getTime() ?? null).catch(()=>[]);
  const marks = (["buy","sell"] as const).flatMap(side => {
    const fills = orders.filter(o=>o.side.toLowerCase()===side).flatMap(o=>o.fills)
      .filter(f=>f.time && Number(f.price)>0)
      .map(f=>({side, time:f.time!.getTime(), price:Number(f.price), kind:"fill"}));
    const at = side==="buy" ? t.entryAt : t.exitAt;
    const price = side==="buy" ? t.avgEntry : t.avgExit;
    return fills.length ? fills : at && Number(price)>0 ? [{side,time:at.getTime(),price:Number(price),kind:"average"}] : [];
  });
  const points = [...bars,...marks];
  const first = Math.min(...points.map(p=>p.time));
  const last = Math.max(...points.map(p=>p.time));
  const low = Math.min(...points.map(p=>p.price));
  const high = Math.max(...points.map(p=>p.price));
  const gap = Math.max(0.02,(high-low)*0.12);
  const x = (p:Point)=>80+640*(p.time-first)/Math.max(1,last-first);
  const y = (v:number)=>18+192*(high+gap-v)/(high-low+2*gap);
  const path = bars.map((p,i)=>
    (i===0 || p.time-bars[i-1].time>hour/4 ? "M":"L")+x(p).toFixed(2)+" "+y(p.price).toFixed(2)
  ).join(" ");
  return <section className="trade-price" aria-label={t.symbol+" share price"}>
    <header><h2>{t.symbol} · Share price</h2><span>USD per share</span></header>
    <dl>
      <div><dt>Shares bought</dt><dd>{t.qty ? formatQty(t.qty) : "—"}</dd></div>
      <div><dt>Avg buy</dt><dd>{t.avgEntry ? formatUsd(t.avgEntry) : "—"}</dd></div>
      <div><dt>Avg sell</dt><dd>{t.avgExit ? formatUsd(t.avgExit) : t.exitAt ? "—" : "Still open"}</dd></div>
      {t.statusKey==="closed" && <div><dt>Realized P&amp;L</dt><dd><Pnl v={t.realizedPnl} pct={t.realizedPnlPct}/></dd></div>}
    </dl>
    {bars.length>1 ? <>
      <ChartProbe samples={bars.map(p=>({label:shortEt(new Date(p.time)),value:p.price,x:x(p)/740,y:y(p.price)/225}))}>
      <svg viewBox="0 0 740 225" role="img" aria-label={t.symbol+" IEX prices and paper executions"}>
        {[high+gap,(high+low)/2,low-gap].map(v=><g key={v}>
          <text x="70" y={y(v)+5} textAnchor="end" fill="#526358" fontSize="14">{formatUsd(v)}</text>
          <path d={`M80 ${y(v)}H720`} stroke="#e0e6e2"/>
        </g>)}
        <path d={path} fill="none" stroke="#24445a" strokeWidth="2" strokeLinejoin="round"/>
        {bars.map(p=><circle key={p.time} cx={x(p)} cy={y(p.price)} r="1.6" fill="#24445a">
          <title>{shortEt(new Date(p.time))+" · "+formatUsd(p.price)}</title>
        </circle>)}
        {marks.map((m,i)=><g key={i} transform={`translate(${x(m)},${y(m.price)})`}>
          <title>{m.side+" "+m.kind+" · "+formatUsd(m.price)+" · "+shortEt(new Date(m.time))}</title>
          <circle r="11" fill={m.side==="buy"?"#006041":"#a64a16"} stroke="white" strokeWidth="2"/>
          <text y="4" textAnchor="middle" fontSize="12" fontWeight="700" fill="white">{m.side==="buy"?"B":"S"}</text>
        </g>)}
      </svg></ChartProbe>
      <div className="price-dates"><span>{shortEt(new Date(first))}</span><span>{shortEt(new Date(last))}</span></div>
      <p>Alpaca IEX · 15-minute prices, including any partial interval. Gaps indicate no bars. Paper fills can differ from IEX prices.</p>
    </> : <p>Insufficient IEX price history to draw a chart. Recorded executions are shown below when available.</p>}
    <ul>{marks.sort((a,b)=>a.time-b.time).map((m,i)=><li key={i}>
      <b style={{color:m.side==="buy"?"#006041":"#a64a16"}}>{m.side==="buy"?"B · Buy":"S · Sell"} {m.kind}</b>
      <span>{formatUsd(m.price)}</span><span>{shortEt(new Date(m.time))}</span>
    </li>)}</ul>
  </section>;
}
