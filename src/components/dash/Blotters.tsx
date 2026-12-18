import Link from "next/link";
import type { ReactNode } from "react";
import { blotterHref, STATUS_FILTERS, distinctValues, type BlotterQuery, type Filterable } from "@/lib/dash/blotter";
import { clip, shortDate, shortEt } from "@/lib/dash/fmt";
import type { PositionView } from "@/lib/dash/metrics";
import { dec } from "@/lib/dash/num";
import { formatQty, formatUsd, safeHttpUrl } from "@/lib/public/format";
import { exitReasonLabel } from "@/lib/reports/render";
import { statusLabel } from "@/lib/public/trades";
import { sortHref, stopDistance, type SortKey, type SortSpec } from "@/lib/dash/sort";
import { MiniBar } from "./charts";
import { Empty, ExtLink, Pill, Pnl, PctPnl, Term } from "./ui";

// Desk blotters: open positions (table) and trades (expandable rows). Server-rendered; rows expand with <details>.

export interface SortCtx {
  base: string;
  q: BlotterQuery;
  sort: SortSpec;
}

/** Column header that links to the same page sorted by this column (server-side). */
function SortLink({ ctx, k, children }: { ctx?: SortCtx; k: SortKey; children: ReactNode }) {
  if (!ctx) return <>{children}</>;
  const on = ctx.sort.key === k;
  return (
    <Link href={sortHref(ctx.base, ctx.q, ctx.sort, k)} scroll={false} className={`hover:text-ink ${on ? "text-ink" : ""}`} title={`Sort by ${String(children)}`}>
      {children}
      {on ? <span aria-hidden> {ctx.sort.dir === "desc" ? "▾" : "▴"}</span> : null}
    </Link>
  );
}
const ariaSort = (ctx: SortCtx | undefined, k: SortKey) => (ctx && ctx.sort.key === k ? (ctx.sort.dir === "asc" ? "ascending" : "descending") : undefined);
const pctText = (f: number | null) => (f === null ? "—" : `${(f * 100).toFixed(1)}%`);

const money = (v: string | null) => (v && dec(v) ? formatUsd(v) : "—");

export function PositionsTable({ rows, sortCtx }: { rows: readonly PositionView[]; sortCtx?: SortCtx }) {
  if (rows.length === 0) return <Empty>No open positions. The bot trades only when a specific news event clears the bar.</Empty>;
  return (
    <div className="scroll-x">
      <table className="dtable" data-table="positions">
        <thead>
          <tr>
            <th aria-sort={ariaSort(sortCtx, "symbol")}>
              <SortLink ctx={sortCtx} k="symbol">
                Symbol
              </SortLink>
            </th>
            <th className="num">Qty</th>
            <th className="num">Entry</th>
            <th className="num">Last</th>
            <th className="num" aria-sort={ariaSort(sortCtx, "pnl")}>
              <SortLink ctx={sortCtx} k="pnl">
                P&amp;L $
              </SortLink>
            </th>
            <th className="num" aria-sort={ariaSort(sortCtx, "pnl_pct")}>
              <SortLink ctx={sortCtx} k="pnl_pct">
                P&amp;L %
              </SortLink>
            </th>
            <th className="num">
              <Term tip="Share of the whole portfolio held in this stock. The hard cap is 10%.">% NAV</Term>
            </th>
            <th>
              <Term tip="Where the price sits between the protective stop (left) and the profit target (right).">Stop to target</Term>
            </th>
            <th className="num" aria-sort={ariaSort(sortCtx, "stop")}>
              <SortLink ctx={sortCtx} k="stop">
                Stop dist
              </SortLink>
            </th>
            <th aria-sort={ariaSort(sortCtx, "day")}>
              <SortLink ctx={sortCtx} k="day">
                Day
              </SortLink>
            </th>
            <th>Sector</th>
            <th>Planned exit</th>
            <th>News</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.tradeId} data-position={p.symbol}>
              <td className="font-semibold">
                <Link prefetch={false} href={`/trades/${p.tradeId}`} className="text-accent underline-offset-2 hover:underline">
                  {p.symbol}
                </Link>
                <span data-row-gain className="ml-2 text-xs font-medium">
                  <PctPnl v={p.pnlPct} />
                </span>
              </td>
              <td className="num">{p.qty ? formatQty(p.qty) : "—"}</td>
              <td className="num">{money(p.entry)}</td>
              <td className="num">{money(p.last)}</td>
              <td className="num">
                <Pnl v={p.pnl} />
              </td>
              <td className="num">
                <PctPnl v={p.pnlPct} />
              </td>
              <td className="num">{p.pctOfEquity ? `${dec(p.pctOfEquity)!.times(100).toFixed(1)}%` : "—"}</td>
              <td>
                <MiniBar pos={p.barPos} stop={p.stop} target={p.target} last={p.last} />
              </td>
              <td className="num">{pctText(stopDistance(p.last, p.stop))}</td>
              <td>
                <Pill tone={p.overdue ? "bad" : p.dayK >= p.dayN ? "warn" : "info"}>
                  {p.dayK > 0 ? `Day ${p.dayK} of ${p.dayN}` : "—"}
                </Pill>
              </td>
              <td className="text-muted">{p.sector}</td>
              <td>{p.plannedExitDate ? shortDate(p.plannedExitDate) : "—"}</td>
              <td className="wrap">
                <ExtLink href={p.url}>{clip(p.headline, 70) || "(no headline)"}</ExtLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface BlotterRow extends Filterable {
  id: string;
  symbol: string;
  headline: string | null;
  url: string | null;
  conviction?: string | null;
  rationale?: string;
  realizedPnl: string | null;
  realizedPnlPct: string | null;
  breach?: boolean;
  entryAt: Date | null;
  stop?: string | null;
  target?: string | null;
  trail?: string | null;
  /** Open trades: live figures from the position view, so the blotter can show and sort them. */
  live?: { pnl: string | null; pnlPct: string | null; dayK: number; dayN: number; last: string | null } | null;
}

export function BlotterFilters({ base, q, rows }: { base: string; q: BlotterQuery; rows: readonly Filterable[] }) {
  const chip = (active: boolean) => `rounded-full border px-2.5 py-1 text-xs font-medium ${active ? "border-accent bg-accent-soft text-accent" : "border-line text-muted hover:text-ink"}`;
  return (
    <nav aria-label="Trade filters" data-filters className="mb-3 space-y-2">
      <ul role="list" className="flex flex-wrap gap-1.5">
        {STATUS_FILTERS.map((f) => (
          <li key={f.key}>
            <Link href={blotterHref(base, q, { status: f.key })} aria-current={q.status === f.key ? "true" : undefined} className={chip(q.status === f.key)}>
              {f.label}
            </Link>
          </li>
        ))}
      </ul>
      {(["catalyst", "source"] as const).map((k) => {
        const vals = distinctValues(rows, k);
        if (vals.length < 2) return null;
        return (
          <ul key={k} role="list" className="flex flex-wrap items-center gap-1.5">
            <li className="text-xs font-semibold uppercase tracking-wider text-faint">{k}</li>
            <li>
              <Link href={blotterHref(base, q, { [k]: null })} className={chip(q[k] === null)}>
                Any
              </Link>
            </li>
            {vals.slice(0, 12).map((v) => (
              <li key={v}>
                <Link href={blotterHref(base, q, { [k]: v })} aria-current={q[k] === v ? "true" : undefined} className={chip(q[k] === v)}>
                  {v}
                </Link>
              </li>
            ))}
          </ul>
        );
      })}
    </nav>
  );
}

const GRID = "grid grid-cols-[4.5rem_6rem_minmax(14rem,1fr)_5.5rem_3.5rem_6rem_4.5rem_3.5rem_4.5rem_8rem] items-center gap-x-3";

export function TradeBlotter({ rows, emptyText, sortCtx }: { rows: readonly BlotterRow[]; emptyText?: string; sortCtx?: SortCtx }) {
  if (rows.length === 0) return <Empty>{emptyText ?? "No trades yet. The bot trades only when a specific news event clears the bar."}</Empty>;
  return (
    <div className="scroll-x" data-table="trades">
      <div className="min-w-[68rem]">
        <div className={`${GRID} sticky top-0 z-[1] h-8 border-b border-line-strong bg-[var(--head)] px-2.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted`} role="row">
          <span aria-sort={ariaSort(sortCtx, "symbol")}>
            <SortLink ctx={sortCtx} k="symbol">
              Symbol
            </SortLink>
          </span>
          <span>Status</span>
          <span>News headline</span>
          <span>Source</span>
          <span className="text-right">
            <Term tip="How sure the AI was, from 0 to 1.">Conv.</Term>
          </span>
          <span className="text-right" aria-sort={ariaSort(sortCtx, "pnl")}>
            <SortLink ctx={sortCtx} k="pnl">
              P&amp;L $
            </SortLink>
          </span>
          <span className="text-right" aria-sort={ariaSort(sortCtx, "pnl_pct")}>
            <SortLink ctx={sortCtx} k="pnl_pct">
              P&amp;L %
            </SortLink>
          </span>
          <span className="text-right" aria-sort={ariaSort(sortCtx, "day")}>
            <SortLink ctx={sortCtx} k="day">
              Day
            </SortLink>
          </span>
          <span className="text-right" aria-sort={ariaSort(sortCtx, "stop")}>
            <SortLink ctx={sortCtx} k="stop">
              Stop dist
            </SortLink>
          </span>
          <span>Exit</span>
        </div>
        {rows.map((t) => {
          const href = safeHttpUrl(t.url);
          return (
            <details key={t.id} data-trade-row={t.symbol} className="group border-b border-line hover:bg-[var(--hover)]">
              <summary className={`${GRID} h-8 px-2.5 text-[0.8125rem]`}>
                <span className="font-semibold text-accent">{t.symbol}</span>
                <span className="text-muted">{statusLabel(t.status)}</span>
                <span className="truncate">{clip(t.headline, 90) || "(no headline)"}</span>
                <span className="truncate text-muted">{t.source ?? "—"}</span>
                <span className="text-right">{t.conviction ? dec(t.conviction)?.toFixed(2) ?? "—" : "—"}</span>
                <span className="text-right">
                  <Pnl v={t.live ? t.live.pnl : t.realizedPnl} />
                </span>
                <span className="text-right">
                  <PctPnl v={t.live ? t.live.pnlPct : t.realizedPnlPct} />
                </span>
                <span className="text-right text-muted">{t.live && t.live.dayK > 0 ? `${t.live.dayK}/${t.live.dayN}` : "—"}</span>
                <span className="text-right text-muted">{t.live ? pctText(stopDistance(t.live.last, t.stop)) : "—"}</span>
                <span className="truncate text-muted">{t.status === "closed" ? exitReasonLabel(t.exitReason, t.breach ?? false) : "—"}</span>
              </summary>
              <div className="grid gap-2 bg-zinc-50 px-3 py-3 text-sm sm:grid-cols-2">
                <div>
                  <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">Why the bot acted</p>
                  <p className="mt-0.5">{t.rationale ? clip(t.rationale, 400) : "No written reason stored."}</p>
                  <p className="mt-1 text-xs text-muted">
                    {t.catalyst ? `Catalyst: ${t.catalyst}. ` : ""}
                    {t.entryAt ? `Entered ${shortEt(t.entryAt)}. ` : ""}
                    {t.realizedPnlPct && dec(t.realizedPnlPct) ? (
                      <>
                        Result <PctPnl v={t.realizedPnlPct} />.
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="text-xs text-muted">
                  <p>
                    Stop {t.stop ?? "—"} · Target {t.target ?? "—"}
                    {t.trail ? ` · ${t.trail}` : ""}
                  </p>
                  <p className="mt-1">
                    <ExtLink href={href}>Source article</ExtLink>
                    {" · "}
                    <Link prefetch={false} href={`/trades/${t.id}`} className="text-accent underline underline-offset-2">
                      Full trace (orders, gates, risk profile, stop history)
                    </Link>
                  </p>
                </div>
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}

