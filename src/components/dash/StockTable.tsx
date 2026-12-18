import Link from "next/link";
import { shortDate } from "@/lib/dash/fmt";
import { formatQty, formatUsd } from "@/lib/public/format";
import { PctPnl, Pnl } from "./ui";

export type StockRow = {
  id: string;
  symbol: string;
  state: string;
  closed: boolean;
  qty: string | null;
  entry: string | null;
  price: string | null;
  pnl: string | null;
  pct: string | null;
  planned?: string | null;
  overdue?: boolean;
};

export function StockTable({ rows, openOnly = false }: { rows: StockRow[]; openOnly?: boolean }) {
  return <table className="stocks" data-table="trade-list">
    <thead><tr>
      <th>Stock</th><th>Qty</th><th>Avg buy</th><th>{openOnly ? "Last" : "Last / avg sell"}</th>
      <th>Profit / loss</th><th>Return</th>{openOnly && <th>Planned exit</th>}
    </tr></thead>
    <tbody>{rows.map(r => <tr key={r.id}>
      <td><Link prefetch={false} href={`/trades/${r.id}`}>{r.symbol} <span aria-hidden="true">›</span></Link>
        <small>{r.state}</small></td>
      <td data-label="Qty">{r.qty ? formatQty(r.qty) : "—"}</td>
      <td data-label="Avg buy">{r.entry ? formatUsd(r.entry) : "—"}</td>
      <td data-label={r.closed ? "Avg sell" : "Last"}>{r.price ? formatUsd(r.price) : "—"}
        {!openOnly && r.price && <small>{r.closed ? "Sold" : "Last"}</small>}</td>
      <td data-label="Profit / loss"><Pnl v={r.pnl}/>{r.pnl && <small>{r.closed ? "Realized" : "Unrealized"}</small>}</td>
      <td data-label="Return"><PctPnl v={r.pct}/></td>
      {openOnly && <td data-label="Exit">{r.overdue ? <b className="text-neg">Overdue</b> : r.planned ? shortDate(r.planned).slice(4) : "—"}</td>}
    </tr>)}</tbody>
  </table>;
}
