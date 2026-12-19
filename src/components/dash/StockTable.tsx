"use client";

import { StockMark, PriceLine } from "./StockMark";
import { useState } from "react";
import { StockPanel } from "./StockPanel";
import { dec } from "@/lib/dash/num";
import Link from "next/link";
import { shortDate } from "@/lib/dash/fmt";
import { formatQty, formatUsd } from "@/lib/public/format";
import { PctPnl, Pnl } from "./ui";

export type StockRow = {
  id: string;
  trend?: {date:string;value:number}[];
  headline?: string | null;
  symbol: string;
  state: string;
  closed: boolean;
  qty: string | null;
  entry: string | null;
  price: string | null;
  pnl: string | null;
  pct: string | null;
  planned?: string | null;
  overdue?: boolean;
};

export function StockTable({ rows, openOnly = false, compact = false }: { rows: StockRow[]; openOnly?: boolean; compact?: boolean }) {
  const [search, setSearch] = useState("");
  const [order, setOrder] = useState("recent");
  const [selected, select] = useState<string | null>(null);
  const columns = {symbol:"Stock", qty:"Qty", entry:"Avg buy", price:openOnly ? "Last" : "Last / avg sell", pnl:"Profit / loss", pct:"Return"};
  type Key = keyof typeof columns;
  const keys = Object.keys(columns) as Key[];
  const visible = rows.filter(r => [r.symbol,r.headline].some(v => v?.toLowerCase().includes(search.trim().toLowerCase())));
  const [key,direction] = order.split(":");
  if (key !== "recent") {
    const sign = direction === "asc" ? 1 : -1;
    visible.sort((a,b) => {
      if (key === "symbol") return sign*a.symbol.localeCompare(b.symbol);
      const left=dec(a[key as Key]), right=dec(b[key as Key]);
      if (!left || !right) return left ? -1 : right ? 1 : 0;
      return sign*left.comparedTo(right);
    });
  }
  const peak = Math.max(.0001,...visible.map(r=>Math.abs(Number(r.pct)||0)));
  const index = visible.findIndex(r=>r.id===selected);
  return <>
    {!openOnly && !compact && <div className="stock-tools">
      <input type="search" aria-label="Search ticker or news headline" placeholder="Search ticker or news headline" value={search} onChange={e=>setSearch(e.target.value)}/>
      <select aria-label="Sort holdings" value={order} onChange={e=>setOrder(e.target.value)}>
        <option value="recent">Newest first</option>
        {keys.flatMap(k=>["asc","desc"].map(dir=><option key={k+dir} value={k+":"+dir}>{columns[k]} {dir==="asc"?"↑":"↓"}</option>))}
      </select>
      <span role="status">{visible.length} of {rows.length}</span>
      {(order!=="recent" || search) && <button type="button" onClick={()=>{setOrder("recent");setSearch("");}}>Reset</button>}
    </div>}
    {compact ? <div className="simple-list">
      <div className="simple-key"><span>Stock · Dec 7–18</span><span>{openOnly ? "Open return" : "Final return"}</span><span>Profit / loss</span></div>
      {visible.map(r=>{
        const value=Number(r.pct);
        return <div key={r.id} className="simple-row">
          <div className="stock-name"><Link prefetch={false} aria-haspopup="dialog" href={`/trades/${r.id}`} onClick={e=>{
            if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {e.preventDefault();select(r.id);}
          }}><StockMark symbol={r.symbol}/>{r.symbol} ›</Link><PriceLine points={r.trend}/></div>
          <div className="simple-return"><span aria-hidden="true"><i style={{
            width:Math.abs(value)/peak*50+"%", background:value<0?"#bc593e":"#1c7960",
            left:value<0?undefined:"50%", right:value<0?"50%":undefined
          }}/></span><PctPnl v={r.pct}/></div>
          <Pnl v={r.pnl}/>
          {r.overdue && <b className="text-neg">Exit overdue</b>}
        </div>;
      })}
    </div> : !visible.length ? <p className="py-5 text-muted">No matches. Try a different ticker or clear your search.</p> :
    <table className="stocks" data-table="trade-list">
    <thead><tr>
      {keys.map(k=><th key={k} aria-sort={key===k ? direction==="asc"?"ascending":"descending" : undefined}>
        <button type="button" onClick={()=>setOrder(k+":"+(key===k ? direction==="asc"?"desc":"asc" : k==="symbol"?"asc":"desc"))}>
          {columns[k]} <span aria-hidden="true">{key===k ? direction==="asc"?"↑":"↓" : "↕"}</span>
        </button>
      </th>)}{openOnly && <th>Planned exit</th>}
    </tr></thead>
    <tbody>{visible.map(r => <tr key={r.id}>
      <td><div className="stock-name"><Link aria-haspopup="dialog" onClick={e=>{if (e.button===0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {e.preventDefault(); select(r.id);}}} prefetch={false} href={`/trades/${r.id}`}><StockMark symbol={r.symbol}/>{r.symbol} <span aria-hidden="true">›</span></Link><PriceLine points={r.trend}/></div>
        <small>{r.state}</small></td>
      <td data-label="Qty">{r.qty ? formatQty(r.qty) : "—"}</td>
      <td data-label="Avg buy">{r.entry ? formatUsd(r.entry) : "—"}</td>
      <td data-label={r.closed ? "Avg sell" : "Last"}>{r.price ? formatUsd(r.price) : "—"}
        {!openOnly && r.price && <small>{r.closed ? "Sold" : "Last"}</small>}</td>
      <td data-label="Profit / loss"><Pnl v={r.pnl}/>{r.pnl && <small>{r.closed ? "Realized" : "Unrealized"}</small>}</td>
      <td data-label="Return"><PctPnl v={r.pct}/></td>
      {openOnly && <td data-label="Exit">{r.overdue ? <b className="text-neg">Overdue</b> : r.planned ? shortDate(r.planned).slice(4) : "—"}</td>}
    </tr>)}</tbody>
  </table>}
    {index>=0 && <StockPanel rows={visible} index={index} select={select} />}
  </>;
}
