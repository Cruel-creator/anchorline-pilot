// Earnings proximity (spec 12.1: earnings within the next 3 sessions block the entry unless the catalyst IS the
// earnings result). There is no earnings calendar on the free Alpaca plan, so the source is pluggable and the
// default is a NEWS HEURISTIC. Limits, stated plainly: it only sees what Benzinga headlines already stored say
// ("to report", "earnings preview", "ahead of earnings" ...). A company that reports with no preview article in
// the last five days is NOT caught. A paid calendar source can replace it by implementing EarningsSource.

export interface EarningsNews {
  headline: string;
  summary: string | null;
  publishedAt: Date;
}

export interface EarningsCheck {
  status: "ok" | "unavailable";
  soon: boolean;
  source: string;
  evidence: string | null;
}

export interface EarningsSource {
  check(args: { symbol: string; now: Date; news: readonly EarningsNews[] }): Promise<EarningsCheck>;
}

const UPCOMING =
  /\b(to report|will report|set to report|expected to report|reports? (on|after|before|tomorrow|today|this week|next week)|earnings (preview|date|call|ahead|expected|scheduled|this week|next week|tomorrow)|ahead of (its |the )?(quarterly )?(earnings|results)|earnings (are )?(due|coming)|what to expect|reports? earnings)\b/i;
const RESULT = /\b(beats?|beat|misses?|missed|tops?|topped|posts?|posted|reported|reports? (q[1-4]|quarterly|fiscal)|raises?|lowers?|cuts?|results? (show|were)|surges?|plunges?|jumps?|falls?)\b/i;

/** True when the text looks like an announcement of a coming report rather than the report itself. */
export function looksLikeEarningsPreview(text: string): boolean {
  return UPCOMING.test(text) && !RESULT.test(text);
}

export const FIVE_DAYS_MS = 5 * 86_400_000;

export const newsHeuristicEarnings: EarningsSource = {
  async check({ news, now }) {
    for (const n of news) {
      if (now.getTime() - n.publishedAt.getTime() > FIVE_DAYS_MS) continue;
      const text = `${n.headline} ${n.summary ?? ""}`;
      if (/earnings|results|report/i.test(text) && looksLikeEarningsPreview(text)) {
        return { status: "ok", soon: true, source: "news_heuristic", evidence: n.headline.slice(0, 160) };
      }
    }
    return { status: "ok", soon: false, source: "news_heuristic", evidence: null };
  },
};

/** The entry is blocked unless the catalyst is the earnings result itself. */
export function earningsBlocks(check: EarningsCheck, catalystType: string | null, headline: string): boolean {
  if (check.status !== "ok" || !check.soon) return false;
  if (catalystType === "earnings" && !looksLikeEarningsPreview(headline)) return false;
  return true;
}
