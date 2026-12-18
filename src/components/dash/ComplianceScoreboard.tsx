import { formatEtIst, formatUsd } from "@/lib/public/format";
import type { Scoreboard, ScoreStatus } from "@/lib/public/scoreboard";

const statuses: Record<ScoreStatus,string> = { pass:"Pass", fail:"Breach", unknown:"Unknown", progress:"In progress" };

export function ComplianceScoreboard({ board, cash, compact = false, title = "Risk checks" }: {
  board: Scoreboard;
  cash?: string | null;
  compact?: boolean;
  title?: string;
}) {
  const checks = board.rows.filter(row => row.key !== "completed");
  const pilot = board.rows.find(row => row.key === "completed");
  const passed = checks.filter(row => row.status === "pass").length;
  const summary = board.overall === "pass" ? `All ${passed} checks passed` :
    board.overall === "fail" ? "Limit breached" : "Checks incomplete";
  return (
    <section data-scoreboard data-scoreboard-overall={board.overall} aria-label={title} className="risk-review">
      <div className="risk-main">
        <header>
          <h2>{title}</h2>
          <span data-status={board.overall}>
            <span aria-hidden="true">{board.overall === "pass" ? "✓" : "!"}</span> {summary}
          </span>
        </header>
        <ul role="list">
          {checks.map(row => (
            <li key={row.key} data-score-row={row.key} data-status={row.status}>
              <h3 title={row.help}>{row.key === "missing_links" ? "Missing news links" : row.key === "cash" ? "Cash balance" : row.label}</h3>
              <strong>{row.key === "cash" && cash != null && row.status !== "unknown" ? formatUsd(cash) : row.value}</strong>
              <small>{row.key === "cash" ? "Minimum $0" : row.key === "missing_links" ? "Zero allowed" : "Max " + row.limit}</small>
              {row.status !== "pass" && <b>{statuses[row.status]}</b>}
              {(!compact || row.status !== "pass") && <p>{row.detail}</p>}
            </li>
          ))}
        </ul>
        {!board.asOf && <p>Account data unavailable. Some checks are unverified.</p>}
        {!compact && board.asOf && <p>As of {formatEtIst(board.asOf).both}</p>}
      </div>
      {pilot && <aside data-score-row="completed" data-status={pilot.status}>
        <h3>Pilot target</h3>
        <strong>{pilot.value}</strong>
        <span>Trades completed</span>
        {pilot.fill !== null && <div className="risk-track" aria-hidden="true">
          <div style={{width: Math.max(0, Math.min(1, pilot.fill)) * 100 + "%"}} />
        </div>}
        <small>{pilot.status === "pass" ? "Target reached" : pilot.detail}</small>
      </aside>}
    </section>
  );
}
