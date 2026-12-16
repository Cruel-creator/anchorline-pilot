import { formatEtIst, formatPct, formatQty, formatSessionDate, formatSignedUsd, formatUsd, safeHttpUrl } from "@/lib/public/format";
import { HOLD_DAYS_TOTAL, type OpenLine, type ReportFacts, type TradeLine } from "./facts";

// Pure report renderers (D-03, D-15): no I/O, no clock. One block model feeds both the plain-text and the HTML
// serializer, so the two cannot drift apart. Every dynamic string is HTML-escaped and only http and https links
// are ever emitted. No email address is ever printed.

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The trimmed URL only when its scheme is http or https (any case); otherwise null. */
export function safeHref(url: string | null | undefined): string | null {
  return safeHttpUrl(url);
}

export interface RenderOpts {
  baseUrl: string;
  delayed?: boolean;
}

export function reportSubject(facts: Pick<ReportFacts, "sessionDate">, opts: { delayed?: boolean } = {}): string {
  return `${opts.delayed ? "[Delayed] " : ""}Anchorline pre-open report: ${formatSessionDate(facts.sessionDate)}`;
}

/** Exit reasons as plain words; an unknown reason is returned as given and is escaped by whoever prints it. */
export function exitReasonLabel(reason: string | null, breach: boolean): string {
  if (reason === null || reason === "") return breach ? "exit (breach flagged)" : "exit";
  if (reason === "time") return breach ? "time exit (breach flagged)" : "time exit";
  if (reason === "deadline") return breach ? "deadline exit (breach flagged)" : "deadline exit";
  if (reason === "overdue") return "overdue exit (breach)";
  const risk: Record<string, string> = {
    stop: "stop-loss hit",
    target: "profit target reached",
    trail: "trailing stop hit",
    news_reversal: "sold because new bad news broke the thesis",
    gap: "sold at the open after a gap down",
  };
  if (reason in risk) return breach ? `${risk[reason]} (breach flagged)` : risk[reason];
  return breach ? `${reason} (breach flagged)` : reason;
}

// ---- Block model ------------------------------------------------------------------------------------------

interface Run {
  t: string;
  href?: string;
}
type Line = Run[];
type Block =
  | { k: "h1"; text: string }
  | { k: "h2"; text: string }
  | { k: "p"; line: Line; tone?: "banner" | "muted" }
  | { k: "list"; items: Line[][] };

const txt = (t: string): Run => ({ t });
const link = (t: string, url: string | null): Run => {
  const href = safeHref(url);
  return href ? { t, href } : { t: `${t} (link unavailable)` };
};

const trimBase = (b: string) => b.replace(/\/+$/, "");

function when(iso: string | null): string {
  return iso ? formatEtIst(new Date(iso)).et : "unknown time";
}

function priceText(v: string | null): string {
  return v === null ? "an unrecorded price" : formatUsd(v);
}

function tradeHead(t: TradeLine): Line {
  return [txt(`${t.symbol}: ${t.headline && t.headline.trim() ? t.headline : "(no headline stored)"}`)];
}

function tradeLinks(t: TradeLine, base: string): Line {
  return [link("News source", t.newsUrl), txt(" | "), link("Full trace", `${base}/trades/${t.tradeId}`)];
}

function pnlText(t: TradeLine): string {
  if (t.pnl === null) return "P&L not recorded";
  return `P&L ${formatSignedUsd(t.pnl)}${t.pnlPct !== null ? ` (${formatPct(t.pnlPct)})` : ""}`;
}

function boughtItem(t: TradeLine, base: string): Line[] {
  const qty = t.qty !== null ? formatQty(t.qty) : "an unrecorded number of";
  return [
    tradeHead(t),
    [txt(`Why: ${t.rationale}`)],
    [txt(`Bought ${qty} shares at ${priceText(t.entryPrice)} on ${when(t.entryAt)}.`)],
    tradeLinks(t, base),
  ];
}

function soldItem(t: TradeLine, base: string): Line[] {
  const qty = t.qty !== null ? formatQty(t.qty) : "an unrecorded number of";
  return [
    tradeHead(t),
    [txt(`Why it was bought: ${t.rationale}`)],
    [
      txt(
        `Sold ${qty} shares at ${priceText(t.exitPrice)} on ${when(t.exitAt)} (${exitReasonLabel(t.exitReason, t.breach)}), bought at ${priceText(t.entryPrice)}. ${pnlText(t)}.`,
      ),
    ],
    tradeLinks(t, base),
  ];
}

function openItem(t: OpenLine, base: string): Line[] {
  const qty = t.qty !== null ? formatQty(t.qty) : "an unrecorded number of";
  const value =
    t.marketValue !== null
      ? ` Market value ${formatUsd(t.marketValue)}${t.unrealizedPnl !== null ? `, unrealised ${formatSignedUsd(t.unrealizedPnl)}${t.unrealizedPct !== null ? ` (${formatPct(t.unrealizedPct)})` : ""}` : ""}.`
      : " Market value unavailable.";
  return [
    tradeHead(t),
    [txt(`Why: ${t.rationale}`)],
    [txt(`Day ${t.dayK} of ${t.dayN}: ${qty} shares bought at ${priceText(t.entryPrice)}.${value}`)],
    [txt(`Planned exit ${t.plannedExitDate ?? "not set"}, hard deadline ${t.exitByDate ?? "not set"}.`)],
    tradeLinks(t, base),
  ];
}

function earlierItem(t: TradeLine, base: string): Line[] {
  return [
    [txt(`${t.symbol}: closed ${when(t.exitAt)} (${exitReasonLabel(t.exitReason, t.breach)}). ${pnlText(t)}.`)],
    [txt(t.headline && t.headline.trim() ? t.headline : "(no headline stored)")],
    [link("Full trace", `${base}/trades/${t.tradeId}`)],
  ];
}

function blocks(facts: ReportFacts, opts: RenderOpts): Block[] {
  const base = trimBase(opts.baseUrl);
  const generated = formatEtIst(new Date(facts.generatedAt));
  const out: Block[] = [];
  out.push({ k: "h1", text: "Anchorline pre-open report" });
  out.push({ k: "p", line: [txt(`Session date: ${formatSessionDate(facts.sessionDate)}. Generated ${generated.both}.`)] });
  out.push({ k: "p", line: [txt("Paper trading only. Every trade below is simulated.")], tone: "muted" });
  if (opts.delayed) out.push({ k: "p", line: [txt("Delayed: this report is being sent after the US market open.")], tone: "banner" });
  if (facts.buildMode === "script") out.push({ k: "p", line: [txt("Built manually, not by the scheduled run.")], tone: "banner" });

  out.push({ k: "h2", text: "Portfolio" });
  if (facts.account) {
    const a = facts.account;
    out.push({
      k: "p",
      line: [
        txt(
          `Portfolio value ${formatUsd(a.equity)}, ${formatSignedUsd(a.pnlVsStart)} (${formatPct(a.returnPct)}) against the ${formatUsd(a.startingNav)} start. Cash ${formatUsd(a.cash)}. Open positions: ${a.openPositions}.`,
        ),
      ],
    });
  } else {
    out.push({ k: "p", line: [txt("Portfolio value was unavailable when this report was built (the account read failed). Trades below come from the database.")] });
  }

  if (facts.bought.length === 0 && facts.sold.length === 0) {
    out.push({ k: "p", line: [txt("No trades were opened or closed since the previous session's open.")] });
  }

  const more = (n: number): Block[] =>
    n > 0 ? [{ k: "p", line: [txt(`and ${n} more. `), link("See all trades", `${base}/trades`)], tone: "muted" }] : [];
  const empty = (): Block => ({ k: "p", line: [txt("None since the last report.")] });

  out.push({ k: "h2", text: `Bought since the previous open (${facts.bought.length + facts.truncated.bought})` });
  out.push(facts.bought.length ? { k: "list", items: facts.bought.map((t) => boughtItem(t, base)) } : empty());
  out.push(...more(facts.truncated.bought));

  out.push({ k: "h2", text: `Sold since the previous open (${facts.sold.length + facts.truncated.sold})` });
  out.push(facts.sold.length ? { k: "list", items: facts.sold.map((t) => soldItem(t, base)) } : empty());
  out.push(...more(facts.truncated.sold));

  out.push({ k: "h2", text: `Open positions (${facts.open.length})` });
  out.push(
    facts.open.length
      ? { k: "list", items: facts.open.map((t) => openItem(t, base)) }
      : { k: "p", line: [txt("No open positions.")] },
  );

  out.push({ k: "h2", text: "Earlier outcomes" });
  const c = facts.closedTotals;
  out.push({
    k: "p",
    line: [txt(`Completed trades: ${c.completedTrades}, wins: ${c.wins}, realised P&L ${formatSignedUsd(c.realizedPnlTotal)}. Each position must close within ${HOLD_DAYS_TOTAL} trading days.`)],
  });
  out.push(facts.earlier.length ? { k: "list", items: facts.earlier.map((t) => earlierItem(t, base)) } : empty());
  out.push(...more(facts.truncated.earlier));

  out.push({ k: "h2", text: "Rule changes" });
  out.push(
    facts.ruleChanges.length
      ? {
          k: "list",
          items: facts.ruleChanges.map((r) => [
            [txt(`Version ${r.version}, effective ${when(r.effectiveFrom)}${r.changedKeys.length ? `, changed: ${r.changedKeys.join(", ")}` : ""}.`)],
          ]),
        }
      : empty(),
  );

  out.push({ k: "h2", text: "Research activity" });
  const a = facts.activity;
  out.push({
    k: "p",
    line: [txt(`Since the previous open: ${a.articlesStored} articles stored, ${a.judgements} judgements (${a.buyJudgements} buy), ${a.signalsQueued} signals queued.`)],
  });

  out.push({ k: "p", line: [link("Online copy", `${base}/reports/${facts.sessionDate}`)], tone: "muted" });
  return out;
}

// ---- Serializers ------------------------------------------------------------------------------------------

const runText = (r: Run): string => (r.href ? `${r.t}: ${r.href}` : r.t);
const lineText = (l: Line): string => l.map(runText).join("");

export function renderText(facts: ReportFacts, opts: RenderOpts): string {
  const parts: string[] = [];
  for (const b of blocks(facts, opts)) {
    if (b.k === "h1") parts.push(`${b.text.toUpperCase()}\n`);
    else if (b.k === "h2") parts.push(`\n${b.text}\n${"-".repeat(Math.min(b.text.length, 60))}`);
    else if (b.k === "p") parts.push(lineText(b.line));
    else
      parts.push(
        b.items
          .map((item) => item.map((line, i) => `${i === 0 ? "* " : "  "}${lineText(line)}`).join("\n"))
          .join("\n\n"),
      );
  }
  return `${parts.join("\n")}\n`;
}

const runHtml = (r: Run): string => (r.href ? `<a href="${escapeHtml(r.href)}">${escapeHtml(r.t)}</a>` : escapeHtml(r.t));
const lineHtml = (l: Line): string => l.map(runHtml).join("");

export function renderHtml(facts: ReportFacts, opts: RenderOpts): string {
  const body: string[] = [];
  for (const b of blocks(facts, opts)) {
    if (b.k === "h1") body.push(`<h1 style="font-size:22px;margin:0 0 8px;color:#0f766e">${escapeHtml(b.text)}</h1>`);
    else if (b.k === "h2") body.push(`<h2 style="font-size:16px;margin:22px 0 6px;border-bottom:1px solid #d4d4d8">${escapeHtml(b.text)}</h2>`);
    else if (b.k === "p") {
      const style =
        b.tone === "banner"
          ? "margin:8px 0;padding:6px 10px;background:#fef3c7;border:1px solid #d97706"
          : b.tone === "muted"
            ? "margin:6px 0;color:#52525b;font-size:13px"
            : "margin:6px 0";
      body.push(`<p style="${style}">${lineHtml(b.line)}</p>`);
    } else
      body.push(
        `<ul style="padding-left:18px;margin:6px 0">${b.items
          .map((item) => `<li style="margin:0 0 10px">${item.map(lineHtml).join("<br>")}</li>`)
          .join("")}</ul>`,
      );
  }
  const title = escapeHtml(reportSubject(facts, { delayed: opts.delayed }));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0;padding:16px;background:#ffffff;color:#171717;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45"><div style="max-width:680px;margin:0 auto">${body.join("")}</div></body></html>`;
}
