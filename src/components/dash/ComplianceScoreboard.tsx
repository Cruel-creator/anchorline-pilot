import { formatEtIst } from "@/lib/public/format";
import type { ScoreStatus, Scoreboard } from "@/lib/public/scoreboard";
import { Pill, Term, type PillTone } from "./ui";

// Reusable compliance scoreboard (DASH-06). Colour is never the only signal: every row carries a word and a symbol.
// Shown on every view. Missing data reads Unknown, never Pass.

const STATUS: Record<ScoreStatus, { tone: PillTone; word: string; symbol: string }> = {
  pass: { tone: "ok", word: "Pass", symbol: "✓" },
  fail: { tone: "bad", word: "Fail", symbol: "✗" },
  unknown: { tone: "warn", word: "Unknown", symbol: "?" },
  progress: { tone: "info", word: "In progress", symbol: "…" },
};

const OVERALL: Record<Scoreboard["overall"], string> = {
  pass: "All safety rules hold",
  fail: "A safety rule is breached",
  unknown: "Some checks could not be verified",
};

export function ComplianceScoreboard({ board, compact = false, title = "Compliance scoreboard" }: { board: Scoreboard; compact?: boolean; title?: string }) {
  const overallTone: PillTone = board.overall === "pass" ? "ok" : board.overall === "fail" ? "bad" : "warn";
  return (
    <section data-scoreboard data-scoreboard-overall={board.overall} aria-label={title} className="rounded-lg border border-line bg-card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        <Pill tone={overallTone}>{OVERALL[board.overall]}</Pill>
      </header>
      <ul role="list" className={`grid gap-px bg-line ${compact ? "sm:grid-cols-2 lg:grid-cols-5" : "sm:grid-cols-2 lg:grid-cols-5"}`}>
        {board.rows.map((r) => {
          const s = STATUS[r.status];
          return (
            <li key={r.key} data-score-row={r.key} data-status={r.status} className="bg-card px-4 py-3">
              <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">
                <Term tip={r.help}>{r.label}</Term>
              </p>
              <p className="mt-1 text-lg font-semibold leading-tight">{r.value}</p>
              <p className="text-xs text-faint">limit: {r.limit}</p>
              {r.fill !== null ? (
                <div className="mt-1.5 h-1.5 rounded-full bg-zinc-100" aria-hidden>
                  <div className={`h-1.5 rounded-full ${r.status === "fail" ? "bg-neg" : r.status === "pass" && r.key !== "completed" ? "bg-pos" : "bg-accent"}`} style={{ width: `${Math.round(r.fill * 100)}%` }} />
                </div>
              ) : null}
              <p className="mt-2">
                <Pill tone={s.tone}>
                  <span aria-hidden>{s.symbol}</span> {s.word}
                </Pill>
              </p>
              {compact ? null : <p className="mt-1 text-xs text-muted">{r.detail}</p>}
            </li>
          );
        })}
      </ul>
      {board.asOf ? <p className="border-t border-line px-4 py-2 text-xs text-faint">Account data as of {formatEtIst(board.asOf).both}.</p> : <p className="border-t border-line px-4 py-2 text-xs text-faint">Account data unavailable: rows that need it read Unknown.</p>}
    </section>
  );
}
