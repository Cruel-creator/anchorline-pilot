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
  const failed = (args.jobs ?? []).filter((j) => j.status === "error");
  if (failed.length > 0) {
    // One line, not one banner per job. Manual runs and failures older than a day are test runs, not outages:
    // still shown, but as a warning, because the next successful run clears it.
    const recent = failed.filter((j) => j.source !== "manual" && j.finishedAt !== null && args.now.getTime() - Date.parse(j.finishedAt) < 26 * 3600_000);
    const names = failed.map((j) => j.schedule).join(", ");
    const times = failed.map((j) => j.finishedEt).filter((x): x is string => !!x).sort();
    const when = times.length ? ` Latest failure ${times[times.length - 1]}.` : "";
    out.push({
      level: recent.length > 0 ? "bad" : "warn",
      text: `${failed.length === 1 ? "1 job's" : `${failed.length} jobs'`} last run failed: ${names}.${when} Each clears on its next successful run.`,
    });
  }
  const stale = args.staleAfterMs ?? 20 * 60_000;
  if (args.asOf === null) out.push({ level: "warn", text: "Account data is unavailable: P&L, cash and position figures show dashes." });
  else if (args.now.getTime() - args.asOf.getTime() > stale) out.push({ level: "warn", text: "Account data is stale (older than 20 minutes)." });
  return out;
}
