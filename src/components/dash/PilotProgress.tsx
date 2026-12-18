import Link from "next/link";
import { COMPLETED_TARGET } from "@/lib/public/scoreboard";
import { PILOT_END } from "@/lib/dash/pilot";

export function PilotProgress({ completed, open, today }: { completed: number; open: number; today: string }) {
  const gap = Math.max(0, COMPLETED_TARGET - completed);
  const ended = today > PILOT_END;
  const status = !gap ? "Target met" : ended ? "Target missed" : today === PILOT_END ? "Final trading date" : "In progress";
  return (
    <section aria-label="Pilot progress" className="mt-5 rounded-xl border border-line bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <h2 className="font-semibold">Pilot progress · 14–18 Dec 2026 ET</h2>
        <span className={gap ? "font-medium text-warn" : "font-medium text-pos"}>{status}</span>
      </div>
      <p className="mt-3 text-lg font-semibold tabular-nums">{completed} of {COMPLETED_TARGET} completed{gap ? ` · ${gap} short` : ""}</p>
      <progress aria-label="Completed pilot trades" className="my-2 h-2 w-full accent-current" max={COMPLETED_TARGET} value={Math.min(completed, COMPLETED_TARGET)} />
      <p className="text-sm text-muted">Only trades opened and closed during the pilot with recorded profit or loss count. {open} currently open. Safety checks are assessed separately.</p>
      <Link href="/trades" className="mt-2 inline-block text-sm font-medium text-accent underline underline-offset-2">Review trade records</Link>
    </section>
  );
}
