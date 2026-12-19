"use client";

import { useState } from "react";
import Image from "next/image";
import type { Close } from "@/lib/dash/comparison";
import { formatUsd } from "@/lib/public/format";

export function StockMark({symbol}:{symbol:string}) {
  const [missing,setMissing]=useState(false);
  return <span className="stock-mark" aria-hidden="true">{missing ? symbol.slice(0,2) :
    <Image width={24} height={24} alt="" unoptimized src={"/api/brand/"+encodeURIComponent(symbol)} onError={()=>setMissing(true)}/>}</span>;
}

export function PriceLine({points=[]}:{points?:Close[]}) {
  if(points.length<2) return null;
  const values=points.map(p=>p.value);
  const low=Math.min(...values),span=Math.max(...values)-low;
  const end=points[points.length-1];
  const title="IEX daily prices · "+points[0].date+" "+formatUsd(values[0])+" to "+end.date+" "+formatUsd(end.value);
  return <svg viewBox="0 0 84 28" aria-label={title} className="stock-line" role="img">
    <title>{title}</title>
    <polyline points={values.map((v,i)=>[2+i*80/(values.length-1),span?25-(v-low)/span*22:14].join(",")).join(" ")}
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"/>
  </svg>;
}
