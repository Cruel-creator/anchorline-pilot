import type { JobHealth } from "@/lib/status/viewModel";
import type { Scoreboard } from "@/lib/public/scoreboard";

// Alerts banner inputs (Karthik): any breach, any failed job, stale or missing account data. Pure.

export interface AlertLine {
  level: "bad" | "warn";
  text: string;
}

export function buildAlerts(args: { board: Scoreboard; jobs: readonly JobHealth[] | null; asOf: Date | null; now: Date; staleAfterMs?: number }): AlertLine[] {
  const out: AlertLine[] = [];
  for (const r of args.board.rows) {
    if (r.status === "fail") out.push({ level: "bad", text: `${r.label}: ${r.value} (limit ${r.limit}).` });
  }
  for (const j of args.jobs ?? []) {
    if (j.status === "error") out.push({ level: "bad", text: `Job ${j.schedule} failed on its last run.` });
  }
  const stale = args.staleAfterMs ?? 20 * 60_000;
  if (args.asOf === null) out.push({ level: "warn", text: "Account data is unavailable: P&L, cash and position figures show dashes." });
  else if (args.now.getTime() - args.asOf.getTime() > stale) out.push({ level: "warn", text: "Account data is stale (older than 20 minutes)." });
  return out;
}
