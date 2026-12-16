import Link from "next/link";
import { clip, shortEt } from "@/lib/dash/fmt";
import { dec } from "@/lib/dash/num";
import { formatQty, formatUsd } from "@/lib/public/format";
import { exitReasonLabel } from "@/lib/reports/render";
import type { TradeListRow } from "@/lib/public/trades";
import { Empty, Pill, Pnl } from "./ui";

// Newest-first trade list with a Trace link on every row. headlineUrl is looked up by the caller (safe http(s) only).
export function TradeListTable({ rows, links, emptyText }: { rows: readonly TradeListRow[]; links: ReadonlyMap<string, string | null>; emptyText?: string }) {
  if (rows.length === 0) return <Empty>{emptyText ?? "No trades yet. The bot trades only when a specific news event clears the bar."}</Empty>;
  return (
    <div className="scroll-x">
      <table className="dtable" data-table="trade-list">
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Status</th>
            <th>News headline</th>
            <th>Catalyst</th>
            <th>Entered</th>
            <th className="num">Qty</th>
            <th className="num">Entry</th>
            <th className="num">P&amp;L</th>
            <th>Exit</th>
            <th>Link</th>
            <th>Trace</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.tradeId}>
              <td className="font-semibold">{r.symbol}</td>
              <td>
                <Pill tone={r.status === "closed" ? "neutral" : r.status === "failed_entry" ? "warn" : "info"}>{r.statusLabel}</Pill>
              </td>
              <td className="wrap">
                {links.get(r.tradeId) ? (
                  <a href={links.get(r.tradeId)!} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
                    {clip(r.headline, 80) || "(no headline)"}
                  </a>
                ) : (
                  clip(r.headline, 80) || "(no headline)"
                )}
              </td>
              <td className="text-muted">{r.catalyst ?? "—"}</td>
              <td>{r.entryAt ? shortEt(r.entryAt) : "—"}</td>
              <td className="num">{r.qty ? formatQty(r.qty) : "—"}</td>
              <td className="num">{r.avgEntry && dec(r.avgEntry) ? formatUsd(r.avgEntry) : "—"}</td>
              <td className="num">
                <Pnl v={r.realizedPnl} pct={r.realizedPnlPct} />
              </td>
              <td className="text-muted">{r.status === "closed" ? exitReasonLabel(r.exitReason, false) : "—"}</td>
              <td>{r.hasLink ? "✓" : <span className="font-semibold text-neg">✗ missing</span>}</td>
              <td>
                <Link href={`/trades/${r.tradeId}`} className="text-accent underline underline-offset-2">
                  Trace
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
