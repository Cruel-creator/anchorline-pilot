import { benchmark } from "@/lib/dash/markets";
import type { Close } from "@/lib/dash/comparison";

const pct=(n:number)=>(n>0?"+":"")+n.toFixed(2)+"%";
export async function Benchmark({history,today}:{history:Close[];today:string}) {
  const rows=await benchmark(history,today);
  if(rows.length<2) return <p className="bench-note">SPY comparison needs at least two matching portfolio and market closes.</p>;
  const last=rows[rows.length-1];
  const bound=Math.max(.01,...rows.flatMap(r=>[Math.abs(r.account),Math.abs(r.spy)]));
  const x=(i:number)=>10+i*580/(rows.length-1);
  const y=(n:number)=>78-n/bound*68;
  return <section className="bench">
    <div className="folio-head"><h2>Performance vs. SPY</h2><small>{rows[0].date} – {last.date}</small></div>
    <div className="bench-key"><b>Portfolio {pct(last.account)}</b><b>SPY {pct(last.spy)}</b></div>
    <svg viewBox="0 0 600 156" role="img" aria-label="Cumulative percentage changes from the first shared close">
      <path d="M10 78H590" stroke="var(--line-strong)"/>
      {(["account","spy"] as const).map(k=><g key={k} stroke={k==="account"?"var(--accent)":"#bc8248"}>
        <polyline fill="none" strokeDasharray={k==="spy"?"6 4":undefined} strokeWidth="2.2"
          points={rows.map((r,i)=>x(i)+","+y(r[k])).join(" ")}/>
        {rows.map((r,i)=><circle key={r.date} cx={x(i)} cy={y(r[k])} r="3.5" fill="var(--card)" strokeWidth="2"><title>{r.date+" "+k+" "+pct(r[k])}</title></circle>)}
      </g>)}
    </svg>
    <small>Shared pilot closes only. SPY tracks the S&amp;P 500. IEX price changes exclude dividends.</small>
    <details><summary>Daily comparison</summary>{rows.map(r=><div key={r.date}><time>{r.date}</time><span>Portfolio {pct(r.account)}</span><span>SPY {pct(r.spy)}</span></div>)}</details>
  </section>;
}
