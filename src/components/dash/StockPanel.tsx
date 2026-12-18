"use client";

import { useEffect, useRef, useState } from "react";
import type { StockRow } from "./StockTable";
import { PctPnl, Pnl } from "./ui";

export function StockPanel({ rows,index,select }: {
  rows: StockRow[]; index: number; select:(id:string|null)=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [loaded,setLoaded] = useState("");
  const stock = rows[index];
  const url = "/trades/"+stock.id;
  useEffect(()=>{
    const node = dialog.current!;
    const previous = document.body.style.overflow;
    node.showModal();
    document.body.style.overflow="hidden";
    return ()=>{node.close();document.body.style.overflow=previous;};
  },[]);
  function move(step:number) {
    if (rows[index+step]) {setLoaded("");select(rows[index+step].id);}
  }
  function keys(e: KeyboardEvent) {
    if (e.key==="Escape") { e.preventDefault(); select(null); }
    if ((e.target as Element | null)?.matches?.("input,select,textarea,[role=slider]")) return;
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key==="ArrowLeft") move(-1);
    if (e.key==="ArrowRight") move(1);
  }
  return <dialog ref={dialog} className="stock-panel" aria-label={stock.symbol+" trade details"}
    onCancel={e=>{e.preventDefault();select(null);}}
    onClick={e=>{if(e.target===e.currentTarget && e.clientX<e.currentTarget.getBoundingClientRect().left) select(null);}}
    onKeyDown={e=>keys(e.nativeEvent)}>
    <header>
      <div className="panel-controls">
        <button type="button" aria-label="Previous stock" disabled={index===0} onClick={()=>move(-1)}>←</button>
        <span>{index+1} / {rows.length}</span>
        <button type="button" aria-label="Next stock" disabled={index===rows.length-1} onClick={()=>move(1)}>→</button>
        <a href={url}>Full record ↗</a>
        <button type="button" aria-label="Close details" onClick={()=>select(null)}>×</button>
      </div>
      <div className="panel-summary" aria-live="polite">
        <strong>{stock.symbol}</strong><span>{stock.state}</span>
        <Pnl v={stock.pnl}/><PctPnl v={stock.pct}/>
      </div>
    </header>
    {loaded!==stock.id && <p role="status" className="p-4 text-muted">Loading trade details…</p>}
    <iframe key={stock.id} title={stock.symbol+" chart, news and trade record"} src={url+"?panel=1"}
      onLoad={e=>{
        const doc=e.currentTarget.contentDocument;
        doc?.addEventListener("keydown",keys);
        setLoaded(stock.id);
      }}/>
  </dialog>;
}
