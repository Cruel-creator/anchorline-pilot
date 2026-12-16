import Decimal from "decimal.js";
import { formatPct, formatQty, formatSignedUsd, formatUsd } from "@/lib/public/format";
import { HOLD_DAYS_TOTAL, type OpenLine, type ReportFacts, type TradeLine } from "@/lib/reports/facts";
import { link, modelToEmail, quote, txt, type EmailModel, type Para, type Section } from "./emailModel";
import { pct1, plural, shortDate, usd0 } from "./fmt";
import { lintText, sanitiseQuoted } from "./lint";
import { allowedNumbers } from "./numbers";

// The pre-open email (build prompt 12.4). Subject and every figure come from code and the fact pack. Gemini may
// supply only the bottom-line sentence and a one-sentence reason per trade (a Phrase); anything else is template.

export interface Phrase {
  bottomLine: string;
  reasons: { tradeId: string; reason: string }[];
}

export interface DailyEmailOpts {
  baseUrl: string;
  delayed?: boolean;
  phrase?: Phrase | null;
}

const trimBase = (b: string) => b.replace(/\/+$/, "");
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const buyCount = (f: ReportFacts) => f.bought.length + f.truncated.bought;
export const sellCount = (f: ReportFacts) => f.sold.length + f.truncated.sold;
export const breachCount = (f: ReportFacts) => [...f.bought, ...f.sold, ...f.open].filter((t) => t.breach).length;

/** Numbers the writer may use: everything in the pack plus the derived counts and the hold length. */
export function dailyAllowedNumbers(f: ReportFacts): Set<string> {
  return allowedNumbers(f, [buyCount(f), sellCount(f), f.open.length, breachCount(f), HOLD_DAYS_TOTAL, 0, 1]);
}

export function dailySubject(f: ReportFacts, opts: { delayed?: boolean } = {}): string {
  const buys = buyCount(f);
  const sells = sellCount(f);
  const parts: string[] = [];
  parts.push(f.account ? `${pct1(f.account.returnPct)} (${usd0(f.account.equity)})` : "account read failed");
  if (buys === 0 && sells === 0) parts.push("no trades");
  else {
    parts.push(plural(buys, "buy"));
    parts.push(plural(sells, "exit"));
  }
  const breaches = breachCount(f);
  parts.push(breaches === 0 ? "all rules green" : `${plural(breaches, "breach", "breaches")} flagged`);
  return `${opts.delayed ? "[Delayed] " : ""}Anchorline pre-open, ${shortDate(f.sessionDate)}: ${parts.join(", ")}`;
}

/** A stored reason made safe for the email: hard characters rewritten, URLs and addresses dropped, one sentence. */
export function cleanReason(raw: string): string | null {
  let t = sanitiseQuoted(raw.replace(/https?:\/\/\S+/gi, "").replace(/\S+@\S+/g, ""));
  t = t.replace(/\.{3,}|…/g, ".").trim();
  if (t === "") return null;
  if (!/[.?]$/.test(t)) t = `${t}.`;
  return lintText(t).length === 0 ? t : null;
}

const exitWords = (reason: string | null, breach: boolean): string => {
  let w: string;
  switch (reason) {
    case "time":
      w = `held to the ${HOLD_DAYS_TOTAL} day limit`;
      break;
    case "deadline":
      w = "closed at the hard deadline";
      break;
    case "overdue":
      w = "closed after the deadline had passed";
      break;
    case "stop":
    case "stop_loss":
      w = "closed when the stop level was hit";
      break;
    case "target":
    case "take_profit":
      w = "closed when the target was hit";
      break;
    case null:
    case "":
      w = "closed";
      break;
    default:
      w = `closed (${reason.replace(/[^A-Za-z0-9]+/g, " ").trim().toLowerCase()})`;
  }
  return breach ? `${w}, rule breach flagged` : w;
};

function whyFor(t: TradeLine, phrase: Phrase | null | undefined): string | null {
  const fromModel = phrase?.reasons.find((r) => r.tradeId === t.tradeId)?.reason;
  if (fromModel) return fromModel.trim();
  return cleanReason(t.rationale);
}

function pnlWords(pnl: string | null, pct: string | null): string {
  if (pnl === null) return "P&L not recorded";
  return `P&L ${formatSignedUsd(pnl)}${pct !== null ? ` (${formatPct(pct)})` : ""}`;
}

const qtyOf = (t: TradeLine) => (t.qty !== null ? formatQty(t.qty) : "an unrecorded number of");
const priceOf = (v: string | null) => (v === null ? "an unrecorded price" : formatUsd(v));

function boughtPara(t: TradeLine, phrase: Phrase | null | undefined): Para {
  const head = t.headline && t.headline.trim() ? sanitiseQuoted(t.headline) : null;
  const why = whyFor(t, phrase);
  const src = t.source ? t.source : "source not stored";
  const runs: Para = [txt(`Bought ${qtyOf(t)} ${t.symbol} at ${priceOf(t.entryPrice)} on `)];
  runs.push(head ? quote(`"${head}"`) : txt("a headline that was not stored"));
  runs.push(txt(" ("), link(src, t.newsUrl), txt(").")); 
  if (why) runs.push(txt(` Why: ${why}`));
  return runs;
}

function soldPara(t: TradeLine): Para {
  const head = t.headline && t.headline.trim() ? sanitiseQuoted(t.headline) : null;
  const runs: Para = [
    txt(`Sold ${qtyOf(t)} ${t.symbol} at ${priceOf(t.exitPrice)}, bought at ${priceOf(t.entryPrice)}: ${pnlWords(t.pnl, t.pnlPct)}, ${exitWords(t.exitReason, t.breach)}.`),
  ];
  if (head) runs.push(txt(" It was bought on "), quote(`"${head}"`), txt("."));
  return runs;
}

function funnelPara(f: ReportFacts): Para[] {
  const a = f.activity;
  let because: string;
  if (a.articlesStored === 0) because = "no new articles were stored";
  else if (a.judgements === 0) because = `none of the ${a.articlesStored} stored articles was judged`;
  else if (a.buyJudgements === 0) because = `none of the ${a.judgements} judgements was a buy`;
  else if (a.signalsQueued === 0) because = `the ${a.buyJudgements} buy ${a.buyJudgements === 1 ? "judgement" : "judgements"} produced no signal that passed the filters`;
  else because = `the ${a.signalsQueued} queued ${a.signalsQueued === 1 ? "signal" : "signals"} did not reach an entry`;
  const prev = f.previousSessionDate;
  return [
    [txt(`No trades were opened or closed since the ${prev ? `${shortDate(prev)} ` : "previous "}open because ${because}.`)],
    [txt(`Funnel: ${a.articlesStored} articles stored, ${a.judgements} judged, ${a.buyJudgements} buy, ${a.signalsQueued} signals queued, 0 traded.`)],
  ];
}

function lastDay(iso: string, today: string): "yesterday" | "since" {
  const t = new Date(`${today}T12:00:00Z`).getTime();
  const p = new Date(`${iso}T12:00:00Z`).getTime();
  return t - p === 86_400_000 ? "yesterday" : "since";
}

function nextAction(open: readonly OpenLine[]): Para {
  const dated = open.filter((o) => o.exitByDate).sort((a, b) => (a.exitByDate as string).localeCompare(b.exitByDate as string));
  if (dated.length === 0) return [txt("Next report: the pre-open email on the next trading day.")];
  const first = dated[0].exitByDate as string;
  const symbols = dated.filter((o) => o.exitByDate === first).map((o) => o.symbol);
  return [txt(`Next exit deadline: ${symbols.join(", ")} by the close on ${shortDate(first)}.`)];
}

export function buildDailyModel(f: ReportFacts, opts: DailyEmailOpts): EmailModel {
  const base = trimBase(opts.baseUrl);
  const phrase = opts.phrase ?? null;
  const buys = buyCount(f);
  const sells = sellCount(f);

  let lead: string;
  if (phrase?.bottomLine) lead = phrase.bottomLine.trim();
  else if (f.account) {
    const a = f.account;
    const dir = new D(a.pnlVsStart).isNegative() ? "down" : "up";
    const moved = formatUsd(new D(a.pnlVsStart).abs().toFixed(2));
    lead = `The portfolio is worth ${formatUsd(a.equity)}, ${dir} ${moved} (${formatPct(a.returnPct)}) on the ${formatUsd(a.startingNav)} start, with ${plural(buys, "buy")} and ${plural(sells, "exit")} since the last open.`;
  } else {
    lead = `The portfolio value could not be read this morning, so the figures below come from the trade records, with ${plural(buys, "buy")} and ${plural(sells, "exit")} since the last open.`;
  }

  const sections: Section[] = [];
  const prev = f.previousSessionDate;
  const heading =
    prev === null || lastDay(prev, f.sessionDate) === "yesterday" ? "What we did yesterday" : `What we did since the ${shortDate(prev)} open`;
  const did: Para[] = f.bought.map((t) => boughtPara(t, phrase));
  if (f.truncated.bought > 0) did.push([txt(`${f.truncated.bought} more buys are on the online copy.`)]);
  if (did.length === 0 && f.sold.length === 0) sections.push({ heading: "Quiet day", paras: funnelPara(f) });
  else sections.push({ heading, paras: did.length ? did : [[txt("No new buys.")]] });

  const earlier: Para[] = f.sold.map((t) => soldPara(t));
  if (f.truncated.sold > 0) earlier.push([txt(`${f.truncated.sold} more exits are on the online copy.`)]);
  if (earlier.length > 0) sections.push({ heading: "What happened to earlier trades", paras: earlier });

  if (f.open.length > 0) {
    sections.push({
      heading: "Open positions",
      paras: [],
      table: {
        head: ["Symbol", "Day", "Unrealised P&L", "Planned exit", "Hard deadline"],
        rows: f.open.map((o) => [
          o.symbol,
          `day ${o.dayK} of ${o.dayN}`,
          o.unrealizedPnl !== null ? `${formatSignedUsd(o.unrealizedPnl)}${o.unrealizedPct !== null ? ` (${formatPct(o.unrealizedPct)})` : ""}` : "n/a",
          o.plannedExitDate ? shortDate(o.plannedExitDate) : "not set",
          o.exitByDate ? shortDate(o.exitByDate) : "not set",
        ]),
      },
    });
  } else {
    sections.push({ heading: "Open positions", paras: [[txt("No open positions.")]] });
  }

  if (f.ruleChanges.length > 0) {
    sections.push({
      heading: "Rule changes",
      paras: f.ruleChanges.map((r) => [
        txt(`Version ${r.version} took effect${r.changedKeys.length ? `, changing ${r.changedKeys.join(", ")}` : ""}.`),
      ]),
    });
  } else {
    sections.push({ heading: "Rule changes", paras: [[txt("None.")]] });
  }

  if (f.degraded.includes("account")) {
    sections.push({ heading: "Data note", paras: [[txt("The account read failed when this report was built, so portfolio value and unrealised P&L are missing.")]] });
  }

  const footerRuns: Para = [link("Online copy", `${base}/reports/${f.sessionDate}`), txt(" | "), link("PDF", `${base}/reports/${f.sessionDate}/pdf`)];
  const delayedNote: Para | null = opts.delayed ? [txt("This report is late: it went out after the US market open.")] : null;
  if (delayedNote) sections.unshift({ heading: "Delayed", paras: [delayedNote] });

  return {
    subject: dailySubject(f, { delayed: opts.delayed }),
    greeting: "Hi Karthik,",
    lead: [txt(lead)],
    sections,
    closing: nextAction(f.open),
    footer: footerRuns,
  };
}

export function renderDailyEmail(f: ReportFacts, opts: DailyEmailOpts) {
  return modelToEmail(buildDailyModel(f, opts));
}


