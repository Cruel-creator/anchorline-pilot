import Link from "next/link";
import { distPct, type ExitChip, type ExitsTimeline as Timeline } from "@/lib/dash/exits";
import { shortDate } from "@/lib/dash/fmt";
import { Empty, PctPnl, Pnl, Term } from "./ui";

// Upcoming exits (12.6): next three sessions as columns, overdue chips first and in red. Compact mode drops the
// stop and target distances for the Owner view.

function Chip({ c, compact }: { c: ExitChip; compact: boolean }) {
  return (
    <li
      data-exit-chip
      data-overdue={c.overdue ? "true" : "false"}
      className={`rounded-md border px-2.5 py-1.5 text-xs ${c.overdue ? "border-neg bg-neg-soft text-neg" : "border-line bg-white text-ink"}`}
    >
      <p className="flex items-center justify-between gap-3">
        <Link prefetch={false} href={`/trades/${c.tradeId}`} className="font-semibold underline-offset-2 hover:underline">
          {c.symbol}
        </Link>
        <span className={c.overdue ? "font-semibold" : "text-muted"}>
          {c.overdue ? "Overdue" : `Day ${c.dayK} of ${c.dayN}`}
        </span>
      </p>
      <p data-chip-gain className="font-medium">
        <Pnl v={c.pnl} /> <PctPnl v={c.pnlPct} className="text-[0.95em]" />
      </p>
      <p className={c.overdue ? "" : "text-muted"}>
        Planned {c.plannedExitDate ? shortDate(c.plannedExitDate) : "—"}
        {c.exitByDate ? ` · deadline ${shortDate(c.exitByDate)}` : ""}
      </p>
      {compact ? null : (
        <p className={c.overdue ? "" : "text-muted"}>
          Stop {c.stop ?? "—"} ({c.distStop ? `${distPct(c.distStop)} away` : "—"}) · Target {c.target ?? "—"} ({c.distTarget ? `${distPct(c.distTarget)} away` : "—"})
        </p>
      )}
    </li>
  );
}

export function ExitsTimeline({ timeline, compact = false, hasPositions }: { timeline: Timeline; compact?: boolean; hasPositions: boolean }) {
  if (!hasPositions) return <Empty>No open positions, so no exits are scheduled.</Empty>;
  return (
    <div data-exits-timeline>
      {timeline.overdue.length > 0 ? (
        <div className="mb-3">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-neg">Overdue: past the three-session limit</p>
          <ul role="list" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {timeline.overdue.map((c) => (
              <Chip key={c.tradeId} c={c} compact={compact} />
            ))}
          </ul>
        </div>
      ) : null}
      {timeline.columns.length === 0 ? (
        <p className="text-sm text-muted">The trading calendar is unavailable, so exit dates cannot be grouped by session.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-3">
          {timeline.columns.map((col, i) => (
            <div key={col.date} className="rounded-md bg-zinc-50 p-2.5">
              <p className="mb-1.5 text-xs font-semibold text-muted">
                {i === 0 ? <Term tip="Positions planned to be sold in this session.">Session 1</Term> : `Session ${i + 1}`} · {shortDate(col.date)}
              </p>
              {col.chips.length === 0 ? (
                <p className="text-xs text-faint">No exits planned.</p>
              ) : (
                <ul role="list" className="space-y-1.5">
                  {col.chips.map((c) => (
                    <Chip key={c.tradeId} c={c} compact={compact} />
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
      {timeline.later.length > 0 ? <p className="mt-2 text-xs text-faint">{timeline.later.length} more open beyond these sessions.</p> : null}
    </div>
  );
}
