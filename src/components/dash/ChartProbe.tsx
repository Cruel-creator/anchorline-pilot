"use client";

import { useState, type ReactNode } from "react";

type Sample = { label:string; value:number; x:number; y:number };
const money = new Intl.NumberFormat("en-US",{style:"currency", currency:"USD"});

export function ChartProbe({ samples, children, baseline }: {
  samples:Sample[]; children:ReactNode; baseline?:number;
}) {
  const [index,setIndex]=useState<number|null>(null);
  const [percent,setPercent]=useState(false);
  const stop=samples.length-1;
  const i=Math.min(index ?? stop,stop);
  const point=samples[i];
  if (!point) return children;
  const value=percent && baseline ? ((point.value/baseline-1)*100).toFixed(2)+"%" : money.format(point.value);
  const readout=point.label+" · "+value;
  return <div className="probe">
    <div className="probe-value">
      <output>{readout}</output>
      {baseline && baseline>0 ? <button type="button" aria-pressed={percent} onClick={()=>setPercent(!percent)}>
        {percent ? "Show value" : "Return vs start"}
      </button> : <span>15 min · ET</span>}
    </div>
    <div role="slider" aria-label="Explore price history" tabIndex={0}
      aria-valuemin={0} aria-valuemax={stop} aria-valuenow={i} aria-valuetext={readout}
      className="probe-plot"
      onKeyDown={e=>{
        const next:Record<string,number>={ArrowLeft:i-1,ArrowDown:i-1,ArrowRight:i+1,ArrowUp:i+1,Home:0,End:stop};
        if (Object.hasOwn(next,e.key)) {e.preventDefault();setIndex(Math.min(stop,Math.max(0,next[e.key])));}
      }}
      onPointerLeave={e=>{if(e.pointerType==="mouse")setIndex(null);}}
      onPointerMove={e=>{
        const box=e.currentTarget.getBoundingClientRect();
        const x=(e.clientX-box.left)/box.width;
        let best=0;
        for(let j=1;j<samples.length;j++) if(Math.abs(samples[j].x-x)<Math.abs(samples[best].x-x)) best=j;
        setIndex(best);
      }}
      onPointerDown={e=>{
        const box=e.currentTarget.getBoundingClientRect();
        const x=(e.clientX-box.left)/box.width;
        setIndex(samples.reduce((b,p,j)=>Math.abs(p.x-x)<Math.abs(samples[b].x-x)?j:b,0));
      }}>
      {children}
      {index!==null && <div className="probe-line" style={{left:point.x*100+"%"}}>
        <i style={{top:point.y*100+"%"}}/>
      </div>}
    </div>
  </div>;
}
