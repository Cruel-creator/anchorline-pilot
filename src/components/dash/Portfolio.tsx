"use client";

import { BalanceToggle } from "./ViewControls";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { dec, sumDec } from "@/lib/dash/num";
import { formatPct, formatSignedUsd, formatUsd } from "@/lib/public/format";
import { StockTable, type StockRow } from "./StockTable";

type Holding = StockRow & { value:string|null; sector:string };
type Props = {nav:string|null; change:string|null; rate:string|null; cash:string|null;
  timestamp:string|null; risk:string; open:Holding[]; closed:Holding[]; target:number; children:ReactNode};
const colors = ["#125747","#bc7334","#5c79ab","#6b9072","#ab6884","#697686","#978443","#356f81","#8b6571","#59478e"];

function groups(rows: Holding[], sector:boolean, field:"value"|"pnl") {
  const grouped = new Map<string,Holding[]>();
  for (const row of rows) {
    const name = sector ? row.sector || "Other" : row.symbol;
    grouped.set(name,[...(grouped.get(name) ?? []),row]);
  }
  return [...grouped].map(([name,items])=>({
    name, amount:sumDec(items.map(t=>t[field]))
  })).sort((a,b)=>b.amount.comparedTo(a.amount));
}

export function Portfolio({nav,change,rate,cash,timestamp,risk,open,closed,target,children}:Props) {
  const [sector, setSector] = useState(false);
  const [realized,setRealized] = useState(false);
  const [filter, setFilter] = useState("");
  const [hover, setHover] = useState("");
  const [expanded, setExpanded] = useState(false);
  function focus(name:string,done:boolean) {
    setFilter(name===filter && realized===done ? "" : name);
    setRealized(done);
    if (window.matchMedia("(max-width:1090px)").matches) {
      requestAnimationFrame(()=>document.getElementById("folio-positions")?.scrollIntoView({block:"start"}));
    }
  }
  const equity=dec(nav), reserve=dec(cash);
  const invested=equity && reserve ? equity.minus(reserve) : null;
  const allocation=groups(open,sector,"value");
  const reconciled=invested && invested.gt(0) && open.every(p=>dec(p.value)?.gte(0)) &&
    sumDec(open.map(p=>p.value)).minus(invested).abs().lte("0.05");
  const slices=reconciled ? allocation.map((a,i)=>({
    ...a, color:colors[i%colors.length], pct:a.amount.div(invested).times(100).toNumber()
  })) : [];
  const active=slices.find(s=>s.name===(hover || (!realized && filter)));
  const drivers=groups(closed,false,"pnl");
  const peak=Math.max(1,...drivers.map(d=>d.amount.abs().toNumber()));
  const visible=(realized ? closed : open).filter(p=>!filter || (realized || !sector ? p.symbol : p.sector || "Other")===filter);
  const cashPct=reserve && equity?.gt(0) ? reserve.div(equity).times(100).toFixed(1)+"%" : "—";
  const up = open.filter(p=>dec(p.pnl)?.gt(0)).length;
  const quotes = open.filter(p=>dec(p.pnl)).length;
  return <main data-view="owner" className="folio">
    <div className="folio-heading">
      <div><h1>Portfolio overview</h1><p>{quotes ? `${up} of ${quotes} priced positions are above their entry price.` : "Track your paper investments and the news behind them."}</p></div>
      <Link className="brief-link" href="/reports/latest">Latest report <span aria-hidden="true">↗</span></Link>
    </div>
    <div className="folio-grid">
      <section className="folio-balance">
        <svg className="folio-waves" viewBox="0 0 660 300" preserveAspectRatio="none" aria-hidden="true">
          {Array.from({length:37},(_,i)=><path key={i} d={`M 0 ${245+i*3} C 190 ${205+i*5} 290 ${330-i*5} 420 ${180+i*2} S 580 ${-60+i*8} 700 ${55+i*6}`}/>)}
        </svg>
        <div>Portfolio value <span>USD</span><BalanceToggle/></div>
        <strong>{nav ? formatUsd(nav) : "—"}</strong>
        <p>{change && rate && <><b className={dec(change)?.lt(0)?"loss":""}>{formatSignedUsd(change)} · {formatPct(rate)}</b> since start</>}</p>
        <dl>
          <div><dt>Invested</dt><dd>{invested ? formatUsd(invested.toFixed(2)) : "—"}</dd></div>
          <div><dt>Cash · {cashPct}</dt><dd>{cash ? formatUsd(cash) : "—"}</dd></div>
        </dl>
        {cashPct!=="—" && Number.parseFloat(cashPct)>=0 && Number.parseFloat(cashPct)<=100 &&
          <div className="fund-track" aria-hidden="true"><i style={{width:cashPct}}/></div>}
        <small className="as-of">{timestamp ? "As of "+timestamp : "Account data unavailable"}</small>
      </section>
      <section className="folio-allocation">
        <div className="folio-head"><h2>Allocation</h2>
          <div className="folio-switch">{["Stock","Sector"].map((label,i)=><button key={label} aria-pressed={sector===!!i} onClick={()=>{setSector(!!i);setFilter("");setRealized(false);setHover("");}}>{label}</button>)}</div>
        </div>
        {slices.length ? <div className="folio-split">
          <div className="folio-ring">
            <svg viewBox="0 0 120 120" aria-hidden="true">{slices.map((s,i)=>
              <circle key={s.name} cx="60" cy="60" r="49" pathLength="100" fill="none" stroke={s.color}
                strokeWidth={active===s?17:13} opacity={active && active!==s ? .55:1}
                strokeDasharray={Math.max(s.pct*.8,s.pct-0.7)+" 100"}
                strokeDashoffset={-slices.slice(0,i).reduce((n,a)=>n+a.pct,0)}
                onMouseEnter={()=>setHover(s.name)} onMouseLeave={()=>setHover("")} onClick={()=>focus(s.name,false)}/>)}</svg>
            <div><strong>{active ? active.pct.toFixed(1)+"%" : open.length}</strong>
              <span>{active ? formatUsd(active.amount.toFixed(2)) : open.length===1?"position":"positions"}</span></div>
          </div>
          <div className="folio-key">{slices.map(s=><button key={s.name} aria-pressed={!realized && filter===s.name}
            onMouseEnter={()=>setHover(s.name)} onMouseLeave={()=>setHover("")}
            onFocus={()=>setHover(s.name)} onBlur={()=>setHover("")} onClick={()=>focus(s.name,false)}>
            <i style={{background:s.color}}/>{s.name.replace(/([a-z])([A-Z])/g,"$1 $2")}<b>{s.pct.toFixed(1)}%</b>
          </button>)}</div>
        </div> : <p>{open.length || invested?.gt(0) ? "Allocation unavailable until account and trade values agree." : "No open positions."}</p>}
        <small>Invested capital only · Select a segment to filter</small>
      </section>
    </div>
    <div className="folio-strip">
      <Link href="/compliance">Pilot trades <progress aria-label="Completed pilot trades" value={Math.min(closed.length,target)} max={target}/><b>{closed.length} / {target}</b></Link>
      <span>Profitable <b>{closed.filter(t=>dec(t.pnl)?.gt(0)).length} of {closed.length}</b></span>
      <Link href="/compliance">Risk checks <b style={{color:risk==="pass"?"var(--accent)":"var(--warn)"}}>{risk==="pass"?"Passed":risk==="fail"?"Breach":"Unverified"} ↗</b></Link>
    </div>
    <div className="folio-bottom">
      <section id="folio-positions">
        <div className="folio-head"><h2>Holdings</h2><div className="folio-switch">
          {["Open","Closed"].map((label,i)=><button key={label} aria-pressed={realized===!!i} onClick={()=>{setRealized(!!i);setFilter("");}}>{label} {i?closed.length:open.length}</button>)}
        </div></div>
        {filter && <button className="folio-clear" onClick={()=>setFilter("")}>{filter} × Clear filter</button>}
        {visible.length ? <StockTable compact key={String(realized)+filter} openOnly={!realized} rows={visible}/> : <p>No matching holdings.</p>}
        <Link className="folio-link" href="/trades">View quantities and prices →</Link>
      </section>
      <section className="folio-drivers">
        <div className="folio-head"><h2>Closed gains &amp; losses</h2><b>{closed.length ? formatSignedUsd(sumDec(closed.map(t=>t.pnl)).toFixed(2)) : "—"}</b></div>
        <small>Closed pilot trades · 14–18 Dec 2026</small>
        {!drivers.length && <p>No completed pilot trades yet.</p>}
        {(expanded ? drivers : drivers.length>8 ? [...drivers.slice(0,4),...drivers.slice(-4)] : drivers).map(d=><button key={d.name} aria-pressed={realized && filter===d.name} onClick={()=>focus(d.name,true)}>
          <b>{d.name}</b><span><i style={{width:Math.abs(d.amount.toNumber())/peak*50+"%",left:d.amount.lt(0)?undefined:"50%",right:d.amount.lt(0)?"50%":undefined,background:d.amount.lt(0)?"#c26b50":"#16775a"}}/></span>
          <strong>{formatSignedUsd(d.amount.toFixed(2))}</strong>
        </button>)}
        {drivers.length>8 && <button className="folio-link" onClick={()=>setExpanded(!expanded)}>{expanded?"Show less":"Show all "+drivers.length+" stocks"}</button>}
      </section>
    </div>
    {children}
  </main>;
}
