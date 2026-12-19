import { unstable_cache } from "next/cache";
import { getAlpaca } from "@/lib/alpaca/client";
import { etDateOf } from "@/lib/public/format";
import { type Close, compareCloses } from "./comparison";
import { PILOT_START, PILOT_END } from "./pilot";

const loadBars=unstable_cache(async (symbols:string) => {
  const result=await getAlpaca().marketData.stocks.stockBars({
    symbols,timeframe:"1Day",feed:"iex",adjustment:["split"],sort:"asc",limit:10000,
    start:new Date("2026-12-07T05:00:00Z"),end:new Date(PILOT_END+"T23:59:59Z")
  },{signal:AbortSignal.timeout(3500)});
  return Object.fromEntries(symbols.split(",").map(symbol=>{
    const prices=(result.bars?.[symbol] ?? []).filter(b=>Number.isFinite(b.c) && b.c>0)
      .map(b=>({date:etDateOf(b.t),value:b.c}));
    return [symbol,prices] as const;
  }));
},["pilot-quotes-1"],{revalidate:3600});

export async function prices(symbols:string[]):Promise<Record<string,Close[]>> {
  const tickers=Array.from(new Set(symbols.filter(s=>/^[A-Z][A-Z0-9.-]{0,11}$/.test(s)))).sort().slice(0,60);
  if (!tickers.length) return {};
  try { return await loadBars(tickers.join(",")); } catch { return {}; }
}

const accountHistory=unstable_cache(async ():Promise<Close[]>=>{
  const data=await getAlpaca().trading.portfolioHistory.getAccountPortfolioHistory({
    start:PILOT_START+"T00:00:00-05:00",end:PILOT_END+"T23:59:59-05:00",timeframe:"1D"
  },{signal:AbortSignal.timeout(3500)});
  return data.timestamp.map((t,i)=>({date:etDateOf(new Date(t*1000)),value:data.equity[i] ?? 0}));
},["pilot-account-closes-1"],{revalidate:3600});

export async function benchmark(history:Close[],today:string) {
  const [feed,broker]=await Promise.all([prices(["SPY"]),accountHistory().catch(()=>[])]);
  const byDay=new Map([...broker,...history].filter(p=>p.value>0).map(p=>[p.date,p]));
  return compareCloses([...byDay.values()],feed.SPY ?? [],today);
}
