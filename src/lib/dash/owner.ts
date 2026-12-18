import { D, dec } from "./num";
import type { Scoreboard } from "@/lib/public/scoreboard";

// Owner view sentences and the "what the bot is doing" line. Pure.

export interface StatusInput {
  weekPnl: string | null;
  navNow: string | null;
  openCount: number | null;
  scoreboard: Scoreboard;
  accountOk: boolean;
}

export function ownerStatusSentence(i: StatusInput): string {
  const parts: string[] = [];
  const pnl = dec(i.weekPnl);
  const nav = dec(i.navNow);
  if (pnl && nav) {
    const base = nav.minus(pnl);
    const pct = base.gt(0) ? pnl.div(base).times(100).toDecimalPlaces(1, D.ROUND_HALF_UP) : new D(0);
    if (pct.isZero()) parts.push("Portfolio flat this week.");
    else parts.push(`Portfolio ${pct.gt(0) ? "up" : "down"} ${pct.abs().toFixed(1)}% this week.`);
  } else {
    parts.push(i.accountOk ? "Weekly comparison unavailable." : "Account figures are unavailable right now.");
  }
  if (i.openCount !== null) parts.push(`${i.openCount} ${i.openCount === 1 ? "position" : "positions"} open.`);
  if (i.scoreboard.overall === "pass") parts.push("All safety rules green.");
  else if (i.scoreboard.overall === "fail") parts.push("A safety rule needs attention.");
  else parts.push("Some safety checks could not be verified.");
  return parts.join(" ");
}

const ET = "America/New_York";

function etParts(d: Date) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: ET, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { weekday: g("weekday"), hour: Number(g("hour")), minute: Number(g("minute")) };
}

/** Next research tick: every 15 minutes, 04:00 to 19:45 ET, Monday to Friday (market holidays not considered). */
export function nextResearchTick(now: Date): Date {
  const step = 15 * 60_000;
  let t = Math.floor(now.getTime() / step) * step + step;
  for (let i = 0; i < 4 * 24 * 4; i += 1, t += step) {
    const { weekday, hour, minute } = etParts(new Date(t));
    if (weekday === "Sat" || weekday === "Sun") continue;
    if (hour >= 4 && hour <= 19 && minute % 15 === 0) return new Date(t);
  }
  return new Date(now.getTime() + step);
}

export function botDoingNow(args: { articlesToday: number | null; now: Date; marketOpen: boolean | null }): string {
  const next = nextResearchTick(args.now);
  const hm = new Intl.DateTimeFormat("en-GB", { timeZone: ET, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(next);
  const watching = args.articlesToday === null ? "Watching US market news" : `Watching ${args.articlesToday} news ${args.articlesToday === 1 ? "item" : "items"} today`;
  const mkt = args.marketOpen === null ? "" : args.marketOpen ? " Market is open." : " Market is closed.";
  return `${watching}; next check ${hm} ET.${mkt}`;
}
