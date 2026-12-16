import Decimal from "decimal.js";
import { formatPct, formatSignedUsd, formatUsd } from "@/lib/public/format";
import { WEEKLY_TRADE_TARGET, type WeeklyFacts, type WeeklyTrade } from "./weekly";
import { checkModel, link, modelToEmail, quote, txt, type EmailModel, type Para } from "./writing/emailModel";
import { pct1, shortDate, usd0 } from "./writing/fmt";
import { sanitiseQuoted } from "./writing/lint";
import { allowedNumbers } from "./writing/numbers";
import { cleanReason } from "./writing/dailyEmail";

// Weekly summary for Mr Anand: one screen, plain language, same anti-slop rules as the daily email. The whole
// text is built from the fact pack by code (no model call), so the number check holds by construction and the
// tests assert it.

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const trimBase = (b: string) => b.replace(/\/+$/, "");
const pctWhole = (fraction: string) => `${new D(fraction).times(100).toDecimalPlaces(0).abs().toFixed(0)}%`;

export function weeklyAllowedNumbers(f: WeeklyFacts): Set<string> {
  return allowedNumbers(f, [WEEKLY_TRADE_TARGET, f.safety.filter((s) => s.held === true).length, f.safety.length, 0, 1]);
}

export function weeklySubject(f: WeeklyFacts): string {
  const parts: string[] = [];
  if (f.account) parts.push(`${pct1(f.account.returnPct)} since start (${usd0(f.account.equity)})`);
  parts.push(`${f.trades.doneToDate} of ${f.trades.target} trades done`);
  if (f.trades.winRate !== null) parts.push(`win rate ${pctWhole(f.trades.winRate)}`);
  return `Weekly summary for Mr Anand: week ending ${shortDate(f.weekEnd)}, ${parts.join(", ")}`;
}

function tradeLine(label: string, t: WeeklyTrade | null): Para {
  if (!t) return [txt(`${label}: none this week.`)];
  const head = t.headline && t.headline.trim() ? sanitiseQuoted(t.headline) : null;
  const why = cleanReason(t.reason);
  const runs: Para = [txt(`${label}: ${t.symbol}, ${formatSignedUsd(t.pnl)}${t.pnlPct !== null ? ` (${formatPct(t.pnlPct)})` : ""}.`)];
  if (head) runs.push(txt(" It was bought on "), quote(`"${head}"`), txt(" ("), link("news", t.newsUrl), txt(")."));
  if (why) runs.push(txt(` ${why}`));
  return runs;
}

export function buildWeeklyModel(f: WeeklyFacts, opts: { baseUrl: string }): EmailModel {
  const base = trimBase(opts.baseUrl);
  const sections: EmailModel["sections"] = [];

  // Value and the week against SPY.
  const value: Para[] = [];
  if (f.account) {
    value.push([txt(`The pilot is worth ${formatUsd(f.account.equity)}, ${formatSignedUsd(f.account.pnlVsStart)} (${formatPct(f.account.returnPct)}) against the ${formatUsd(f.account.startingNav)} it started with.`)]);
  } else {
    value.push([txt("The portfolio value could not be read when this summary was built.")]);
  }
  if (f.week.returnPct !== null && f.week.spyReturnPct !== null && f.week.vsSpyPct !== null) {
    const ahead = new D(f.week.vsSpyPct).gte(0);
    value.push([txt(`This week it returned ${formatPct(f.week.returnPct)}, while the S&P 500 fund SPY returned ${formatPct(f.week.spyReturnPct)}, so the pilot was ${ahead ? "ahead by" : "behind by"} ${new D(f.week.vsSpyPct).abs().times(100).toFixed(2)}%.`)]);
  } else if (f.week.returnPct !== null) {
    value.push([txt(`This week it returned ${formatPct(f.week.returnPct)}. The SPY comparison was not available.`)]);
  } else {
    value.push([txt("The weekly return could not be worked out because no starting value was recorded.")]);
  }
  sections.push({ heading: "How the pilot is doing", paras: value });

  const t = f.trades;
  const tradePara: Para[] = [
    [txt(`${t.doneToDate} of the ${t.target} planned trades are done. This week ${t.opened} opened and ${t.closed} closed.`)],
  ];
  if (t.closed > 0 && t.winRate !== null) {
    tradePara.push([txt(`Of the ${t.closed} that closed, ${t.wins} made money and ${t.losses} lost money, a win rate of ${pctWhole(t.winRate)}. Realised profit and loss was ${formatSignedUsd(t.realizedPnl)}.`)]);
  } else {
    tradePara.push([txt("No trade closed this week, so there is no win rate yet.")]);
  }
  sections.push({ heading: "Trades", paras: tradePara });

  sections.push({ heading: "Best and worst trade", paras: [tradeLine("Best", f.best), tradeLine("Worst", f.worst)] });

  sections.push({
    heading: "Did the safety rules hold?",
    paras: f.safety.map((s) => [txt(`${s.label}: ${s.held === null ? "not measured this week" : s.held ? "yes" : "no"}.`)]),
  });

  sections.push({
    heading: "What the bot learned",
    paras: [
      f.trust
        ? [txt(`The biggest change was in how much it trusts the ${f.trust.label}: its weight moved from ${f.trust.before} to ${f.trust.after}.`)]
        : [txt("Its trust in its news sources did not change this week.")],
    ],
  });

  if (f.degraded.length > 0) {
    const notes = [f.degraded.includes("account") ? "the account read failed" : null, f.degraded.includes("spy") ? "the SPY figures were not available" : null].filter(Boolean);
    if (notes.length) sections.push({ heading: "Data note", paras: [[txt(`Some figures are missing: ${notes.join(" and ")}.`)]] });
  }

  return {
    subject: weeklySubject(f),
    greeting: "Hi Karthik and Mr Anand,",
    lead: [txt(f.account ? `The week ending ${shortDate(f.weekEnd)}: the pilot is at ${formatUsd(f.account.equity)} with ${f.trades.doneToDate} of ${f.trades.target} trades done.` : `The week ending ${shortDate(f.weekEnd)}: the figures below come from the trade records only.`)],
    sections,
    closing: [txt("The next summary follows after the market closes next Friday.")],
    footer: [link("Online copy", `${base}/reports/weekly/${f.weekEnd}`), txt(" | "), link("PDF", `${base}/reports/weekly/${f.weekEnd}/pdf`)],
  };
}

export function renderWeeklyEmail(f: WeeklyFacts, opts: { baseUrl: string }) {
  return modelToEmail(buildWeeklyModel(f, opts));
}

export function weeklyIssues(f: WeeklyFacts, baseUrl: string): string[] {
  return checkModel(buildWeeklyModel(f, { baseUrl }), weeklyAllowedNumbers(f));
}
