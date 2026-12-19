import {expect,it} from "vitest";
import {compareCloses} from "./comparison";

const close=(day:number,value:number)=>({date:"2026-12-"+day,value});
it("compares only matching completed sessions, relative to the same close",()=>{
 const actual=compareCloses([close(14,10),close(15,100),close(16,110),close(18,500)],
   [close(15,200),close(16,190),close(18,300)],"2026-12-18");
 expect(actual).toHaveLength(2);
 expect(actual[0].account).toBe(0);
 expect(actual[1].account).toBeCloseTo(10);
 expect(actual[1].spy).toBeCloseTo(-5);
});
it("excludes invalid, unmatched and out-of-window records",()=>{
 const rows=[close(11,50),close(14,0),close(15,100),close(16,NaN),close(21,200)];
 expect(compareCloses(rows,rows,"2026-12-22")).toEqual([]);
});
