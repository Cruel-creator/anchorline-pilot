import type { ReactNode } from "react";
import { splitAroundQuote } from "@/lib/dash/highlight";
import { formatEtIst, formatPct, formatQty, formatSignedUsd, formatUsd } from "@/lib/public/format";
import { shortDate } from "@/lib/dash/fmt";
import { dec } from "@/lib/dash/num";
import type { TraceView } from "@/lib/public/trades";
import { exitReasonLabel } from "@/lib/reports/render";
import { ExtLink, Pill, Pnl, Term } from "./ui";

// Read-only trace of one trade as a vertical timeline (DASH-02, D-16, D-17). Renders from the whitelisted TraceView
// only; React escapes every string, links are http(s) only, and no id, raw JSON or email data is printed.

function Step({ n, title, tip, children, tone = "neutral" }: { n: number; title: string; tip?: string; children: ReactNode; tone?: "neutral" | "ok" | "bad" }) {
  const dot = tone === "bad" ? "bg-neg" : tone === "ok" ? "bg-accent" : "bg-zinc-400";
  return (
    <li className="relative pb-6 pl-8 last:pb-0">
      <span aria-hidden className={`absolute left-0 top-0.5 flex h-5 w-5 items-center justify-center rounded-full text-[0.6875rem] font-semibold text-white ${dot}`}>
        {n}
      </span>
      <h3 className="text-sm font-semibold">{tip ? <Term tip={tip}>{title}</Term> : title}</h3>
      <div className="mt-2 text-sm">{children}</div>
    </li>
  );
}

const when = (d: Date | null) => (d ? formatEtIst(d).both : "—");
const money = (v: string | null) => (v && dec(v) ? formatUsd(v) : "—");

function Highlighted({ text, quote }: { text: string; quote: string | null }) {
  const s = splitAroundQuote(text, quote);
  if (!s) return <>{text}</>;
  return (
    <>
      {s.before}
      <mark className="rounded bg-yellow-100 px-0.5 text-ink">{s.match}</mark>
      {s.after}
    </>
  );
}

export function TradeTraceView({ view }: { view: TraceView }) {
  const { trade, news, judgement, signal, gates, rule, orders } = view;
  const closed = trade.statusKey === "closed";
  const quote = judgement?.evidenceQuote ?? null;
  const passed = gates.filter((g) => g.passed === true).length;
  const failedGates = gates.filter((g) => g.passed === false).length;
  return (
    <article data-trade-trace data-trade-status={trade.statusKey}>
      <header className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-serif text-3xl font-semibold text-accent">{trade.symbol}</span>
        <Pill tone={trade.statusKey === "closed" ? "neutral" : trade.statusKey === "failed_entry" ? "warn" : "info"}>{trade.statusLabel}</Pill>
        {closed && trade.realizedPnl ? (
          <span className="text-lg font-semibold">
            <Pnl v={trade.realizedPnl} pct={trade.realizedPnlPct} />
          </span>
        ) : null}
        {trade.dayK !== null ? <Pill tone="info">{`Day ${trade.dayK} of ${trade.dayN}`}</Pill> : null}
        {trade.breach ? <Pill tone="bad">Late-exit flag</Pill> : null}
      </header>

      <section className="mb-6 rounded-lg border border-line bg-card p-4" data-section="why">
        <h2 className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">Investment rationale</h2>
        <p className="mt-1 text-base leading-snug">{trade.rationale || "No written reason is stored for this trade."}</p>
      </section>

      <ol role="list" className="border-l border-line ml-2.5 pl-0" data-timeline>
        <Step n={1} title="The news" tip="The one article that triggered this trade." tone="ok">
          <div className="rounded-lg border border-line bg-card p-3" data-section="news">
            <p className="text-base font-semibold leading-snug">
              <ExtLink href={news.url}>{news.headline}</ExtLink>
              {news.url ? null : <span className="ml-2 text-xs font-normal text-neg">(no usable link stored)</span>}
            </p>
            <p className="mt-1 text-xs text-muted">
              {news.source ?? "Unknown source"}
              {news.author ? ` · ${news.author}` : ""} · published {when(news.publishedAt)}
            </p>
            {news.summary ? (
              <p className="mt-2 text-sm text-muted">
                <Highlighted text={news.summary} quote={quote} />
              </p>
            ) : null}
            {news.snapshot ? (
              <details className="mt-2">
                <summary className="text-xs font-medium text-accent underline underline-offset-2">Stored excerpt of the article</summary>
                <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted">
                  <Highlighted text={news.snapshot} quote={quote} />
                </p>
                {news.snapshotTruncated ? <p className="mt-1 text-xs text-faint">Excerpt cut to the first 3,000 characters.</p> : null}
              </details>
            ) : null}
          </div>
        </Step>

        <Step n={2} title="AI judgement" tip="What the AI decided after reading the article, and the exact words it relied on." tone={judgement?.decision === "BUY" ? "ok" : "neutral"}>
          {judgement ? (
            <div data-section="judgement">
              <p className="flex flex-wrap items-center gap-2">
                <Pill tone={judgement.decision === "BUY" ? "info" : "neutral"}>{judgement.decision}</Pill>
                {judgement.conviction && dec(judgement.conviction) ? <span>Conviction {dec(judgement.conviction)!.toFixed(2)}</span> : null}
                {judgement.catalystType ? <span className="text-muted">Catalyst: {judgement.catalystType}</span> : null}
              </p>
              {quote ? (
                <blockquote className="mt-2 border-l-4 border-yellow-300 bg-yellow-50 px-3 py-2 italic">
                  <mark className="bg-transparent text-ink">{quote}</mark>
                  <span className="ml-1 text-xs not-italic text-faint">(verbatim from the article)</span>
                </blockquote>
              ) : null}
              {judgement.reason ? <p className="mt-2">{judgement.reason}</p> : null}
              <p className="mt-1 text-xs text-faint">
                Model {judgement.model}, prompt {judgement.promptVersion}
              </p>
            </div>
          ) : (
            <p className="text-muted">No judgement is linked to this trade.</p>
          )}
        </Step>

        <Step n={3} title="Score" tip="The AI's conviction multiplied by how much the bot trusts this kind of source. The trade needs a score at or above the threshold.">
          {signal ? (
            <div data-section="score">
              <p>
                <span className="font-semibold">{signal.conviction ? dec(signal.conviction)?.toFixed(2) ?? "—" : "—"}</span> conviction ×{" "}
                <span className="font-semibold">{signal.trustMultiplier ? dec(signal.trustMultiplier)?.toFixed(2) ?? "—" : "—"}</span> trust ={" "}
                <span className="font-semibold">{signal.score ? dec(signal.score)?.toFixed(3) ?? "—" : "—"}</span> score, against a threshold of{" "}
                <span className="font-semibold">{signal.threshold ? dec(signal.threshold)?.toFixed(2) ?? "—" : "—"}</span>.
              </p>
              {signal.extras.length ? (
                <p className="mt-1 text-xs text-muted">
                  {signal.extras.map((e) => `${e.key.replace(/_/g, " ")}: ${e.value}`).join(" · ")}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-muted">No score is recorded.</p>
          )}
        </Step>

        <Step n={4} title="Safety gates" tip="Checks run in code before any order. Every one must pass for the order to be placed." tone={failedGates > 0 ? "bad" : "ok"}>
          {gates.length === 0 ? (
            <p className="text-muted">No gate results recorded for this trade.</p>
          ) : (
            <>
              <p className="mb-1 text-xs text-muted">
                {passed} of {gates.length} checks passed.
              </p>
              <div className="scroll-x">
                <table className="dtable" data-table="gates">
                  <thead>
                    <tr>
                      <th>Check</th>
                      <th>Result</th>
                      <th className="num">Value</th>
                      <th className="num">Limit</th>
                      <th>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gates.map((g, i) => (
                      <tr key={`${g.name}-${i}`}>
                        <td>{g.name.replace(/_/g, " ")}</td>
                        <td className={g.passed === false ? "font-semibold text-neg" : ""}>{g.passed === true ? "✓ Pass" : g.passed === false ? "✗ Fail" : "? Unknown"}</td>
                        <td className="num">{g.value || "—"}</td>
                        <td className="num">{g.limit || "—"}</td>
                        <td className="wrap text-muted">{g.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Step>

        <Step n={5} title="Rule version in force" tip="The tunable settings that applied when the trade was made. Hard safety limits are not configurable.">
          {rule ? (
            <div data-section="rule">
              <p>
                Version <span className="font-semibold">{rule.version}</span>, effective {when(rule.effectiveFrom)}.
              </p>
              {rule.config.length ? (
                <details className="mt-1">
                  <summary className="text-xs font-medium text-accent underline underline-offset-2">Show parameter values</summary>
                  <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs sm:grid-cols-[1fr_auto_1fr_auto]">
                    {rule.config.map((c) => (
                      <div key={c.key} className="contents">
                        <dt className="text-muted">{c.key.replace(/_/g, " ")}</dt>
                        <dd className="text-right font-medium">{c.value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              ) : null}
            </div>
          ) : (
            <p className="text-muted">No rule version is linked.</p>
          )}
        </Step>

        <Step n={6} title="Orders and fills" tip="What was sent to the paper broker and what actually executed.">
          {orders.length === 0 ? (
            <p className="text-muted">No order has been placed for this trade.</p>
          ) : (
            <div className="scroll-x">
              <table className="dtable" data-table="orders">
                <thead>
                  <tr>
                    <th>Order ref</th>
                    <th>Side</th>
                    <th>Type</th>
                    <th className="num">Qty</th>
                    <th className="num">Limit</th>
                    <th>Status</th>
                    <th className="num">Filled</th>
                    <th className="num">Avg price</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o) => (
                    <tr key={o.orderRef}>
                      <td>{o.orderRef}</td>
                      <td className="uppercase">{o.side}</td>
                      <td>
                        {o.type} · {o.tif}
                      </td>
                      <td className="num">{o.qty ?? "—"}</td>
                      <td className="num">{money(o.limitPrice)}</td>
                      <td>{o.status}</td>
                      <td className="num">{o.filledQty ? formatQty(o.filledQty) : "—"}</td>
                      <td className="num">{money(o.filledAvgPrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {orders.some((o) => o.fills.length > 0) ? (
                <ul role="list" className="mt-2 space-y-0.5 text-xs text-muted" data-fills>
                  {orders.flatMap((o) =>
                    o.fills.map((f, i) => (
                      <li key={`${o.orderRef}-${i}`}>
                        {o.side.toUpperCase()} fill: {formatQty(f.qty)} @ {formatUsd(f.price)} · {when(f.time)}
                      </li>
                    )),
                  )}
                </ul>
              ) : null}
            </div>
          )}
        </Step>

        <Step n={7} title="Exit and result" tip="Every position is sold within three trading days." tone={trade.breach ? "bad" : closed ? "ok" : "neutral"}>
          <div data-section="outcome" className="space-y-1">
            <p>
              {trade.qty ? `${formatQty(trade.qty)} shares` : "Quantity not recorded"}
              {trade.avgEntry && dec(trade.avgEntry) ? ` bought at ${formatUsd(trade.avgEntry)}` : ""}
              {trade.entryAt ? ` on ${when(trade.entryAt)}` : ""}.
            </p>
            {closed ? (
              <p>
                Sold{trade.avgExit && dec(trade.avgExit) ? ` at ${formatUsd(trade.avgExit)}` : ""}
                {trade.exitAt ? ` on ${when(trade.exitAt)}` : ""} ({exitReasonLabel(trade.exitReason, trade.breach)}).{" "}
                {trade.realizedPnl && dec(trade.realizedPnl) ? (
                  <>
                    Result <span className="font-semibold">{formatSignedUsd(trade.realizedPnl)}</span>
                    {trade.realizedPnlPct && dec(trade.realizedPnlPct) ? ` (${formatPct(trade.realizedPnlPct)})` : ""}.
                  </>
                ) : null}
              </p>
            ) : (
              <p className="text-muted">Not sold yet.</p>
            )}
            <p className="text-xs text-muted">
              Planned exit {trade.plannedExitDate ? shortDate(trade.plannedExitDate) : "—"} · hard deadline {trade.exitByDate ? shortDate(trade.exitByDate) : "—"}
              {trade.dayK !== null ? ` · day ${trade.dayK} of ${trade.dayN}` : ""}
            </p>
          </div>
        </Step>

        <Step n={8} title="Risk profile and stop history" tip="The volatility-based stop and target set for this trade, and each time the stop moved.">
          <div data-section="risk">
            {view.riskProfile.length === 0 ? (
              <p className="text-muted">No risk profile recorded for this trade: —</p>
            ) : (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs sm:grid-cols-[1fr_auto_1fr_auto]">
                {view.riskProfile.map((r) => (
                  <div key={r.key} className="contents">
                    <dt className="text-muted">{r.key.replace(/_/g, " ")}</dt>
                    <dd className="text-right font-medium">{r.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {view.stopHistory.length === 0 ? (
              <p className="mt-2 text-muted">Stop history: —</p>
            ) : (
              <ol role="list" className="mt-2 space-y-0.5 text-xs">
                {view.stopHistory.map((s, i) => (
                  <li key={i}>
                    {s.at ?? "—"}: stop {s.from ?? "—"} → {s.to ?? "—"}
                    {s.reason ? ` (${s.reason})` : ""}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </Step>
      </ol>
    </article>
  );
}
