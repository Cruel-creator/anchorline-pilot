import { PILOT_END, PILOT_START } from "./pilot";
export type Close = {date:string; value:number};

export function compareCloses(book:Close[], spy:Close[], today:string) {
  const index = new Map(spy.map(p=>[p.date,p.value]));
  const common = book.filter(p=>p.date>=PILOT_START && p.date<=PILOT_END && p.date<today &&
    Number.isFinite(p.value) && p.value>0 && Number.isFinite(index.get(p.date)) && (index.get(p.date) ?? 0)>0)
    .sort((a,b)=>a.date.localeCompare(b.date));
  if (common.length<2) return [];
  const initial=common[0].value;
  const base=index.get(common[0].date)!;
  return common.map(p=>({date:p.date,account:(p.value/initial-1)*100,spy:(index.get(p.date)!/base-1)*100}));
}
