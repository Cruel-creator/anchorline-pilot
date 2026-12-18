import { loadHistory } from "@/lib/status/history";
import { RunHistory } from "@/components/dash/RunHistory";
import { formatEtIst } from "@/lib/public/format";
import Link from "next/link";
import { getDb } from "@/db/client";
import { JOB_SCHEDULES } from "@/lib/jobs/schedules";
import { resolveSwitch, type SwitchState } from "@/lib/trading/switch";
import {
  buildAccessView,
  buildSafetyView,
  buildStatusView,
  createDbStatusSource,
  type AccessHealth,
  type JobHealth,
  type SafetyView,
} from "@/lib/status/viewModel";

export const dynamic = "force-dynamic";

const VIEWS: ReadonlyArray<{ href: string; label: string; note: string }> = [
  { href: "/owner", label: "Owner", note: "The five-second summary" },
  { href: "/karthik", label: "Karthik", note: "Desk view: positions, trades, charts, rules" },
  { href: "/family", label: "Family", note: "One family's share, in plain words" },
  { href: "/trades", label: "Trades", note: "Every trade with its full trace" },
  { href: "/reports/latest", label: "Reports", note: "Daily pre-open reports" },
  { href: "/costs", label: "Costs", note: "What the AI spend buys, per trade" },
  { href: "/compliance", label: "Compliance", note: "The safety rules, live" },
];

const ACCESS_LABELS: Record<AccessHealth["kind"], string> = {
  alpaca: "Alpaca paper trading",
  "alpaca-news": "Alpaca news",
  gmail: "Gmail",
  gemini: "Gemini",
  schedules: "Vercel Schedules",
};

async function loadAccess(): Promise<AccessHealth[] | null> {
  try {
    return buildAccessView(await createDbStatusSource(getDb()).latestAccessChecks());
  } catch {
    // No error detail leaves the server (D-13).
    return null;
  }
}

async function loadSafety(): Promise<SafetyView | null> {
  try {
    return buildSafetyView(await createDbStatusSource(getDb()).latestOkHeartbeatStats());
  } catch {
    // No error detail leaves the server (D-13).
    return null;
  }
}

async function loadSwitch(): Promise<SwitchState | null> {
  try {
    return await resolveSwitch(getDb());
  } catch {
    return null;
  }
}

async function loadJobs(): Promise<JobHealth[] | null> {
  try {
    const rows = await createDbStatusSource(getDb()).latestRuns();
    return buildStatusView(rows, JOB_SCHEDULES).jobs;
  } catch {
    // No error detail leaves the server (D-13).
    return null;
  }
}

export default async function StatusPage() {
  const now = new Date();
  const [jobs, access, safety, sw, history] = await Promise.all([
    loadJobs(), loadAccess(), loadSafety(), loadSwitch(), loadHistory(now)
  ]);
  const live = sw?.mode === "live";
  const build = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0,7) ?? "local";
  const names: Record<string,string> = {
    heartbeat:"Account heartbeat", "research-tick":"News research", "trade-tick":"Trading cycle",
    "reconcile-close":"Close reconciliation", "post-close-wrap":"End-of-day review",
    "daily-report":"Daily report", "daily-report-catchup":"Report retry", "weekly-summary":"Weekly summary"
  };
  return (
    <main data-app="anchorline-status" className="ops">
      <header><div><h1>System status</h1><p>{formatEtIst(now).both}</p></div>
        <strong data-trading={live ? "enabled" : "disabled"}>
          {!sw ? "Trading status unavailable" : live ? "Paper trading enabled" : sw.mode === "frozen" ? "Trading frozen" : "Trading disabled"}
        </strong>
      </header>
      <RunHistory days={history}/>
      <section data-section="job-health">
        <h2>Job health</h2>
        <p>Latest result and finish time · Daily counts include scheduled runs only.</p>
        {!jobs ? <p>Status data unavailable</p> : <ul>
          {jobs.map(job => {
            const spec = JOB_SCHEDULES.find(s => s.name === job.schedule);
            return <li key={job.schedule} className="ops-job" data-job={job.schedule} data-status={job.status ?? "none"} data-finished-at={job.finishedAt ?? ""}>
              <b title={job.schedule}>{names[job.schedule] ?? job.schedule}</b>
              <span className="ops-result">{job.status?.replaceAll("_"," ") ?? "Not run"}</span>
              <small>{job.finishedEt ? job.finishedEt+" / "+job.finishedIst : job.status ? "Not finished" : "—"}</small>
              <div className="ops-week">{history?.map(day => {
                const runs = day.runs.filter(r => r.schedule === job.schedule || (!r.schedule && r.job === spec?.job && JOB_SCHEDULES.filter(s=>s.job===r.job).length === 1));
                const state = ["error","running","ok"].find(k => runs.some(r => r.status === k)) ?? (runs.length ? "skipped" : "empty");
                const tip = day.date + " · " + (runs.map(r=>r.status+" "+r.runs).join(", ") || "No matching records");
                return <span key={day.date} data-outcome={state} title={tip} role="img" aria-label={tip}>{runs.reduce((n,r)=>n+r.runs,0) || "–"}</span>;
              })}</div>
            </li>;
          })}
        </ul>}
        {history && <p>Oldest to newest · Green includes successes, red flags a failure, grey indicates skips only and blue indicates a running job. A dash means no matching records.</p>}
      </section>
      <div className="ops-pair">
      <section className="mt-8" data-section="access-checks" data-testid="access-panel">
        <h2 className="text-lg font-semibold">Access checks</h2>
        {access === null ? (
          <p className="mt-1 text-sm opacity-70">Status data unavailable</p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm">
            {access.map((item) => (
              <li key={item.kind} data-access-kind={item.kind} data-verdict={item.verdict}>
                <span className="font-medium">{ACCESS_LABELS[item.kind]}</span>: {item.verdict}
                {item.checkedEt && item.checkedIst ? `, checked ${item.checkedEt} / ${item.checkedIst}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="mt-8" data-section="account-safety">
        <h2 className="text-lg font-semibold">Account safety</h2>
        {safety === null ? (
          <p className="mt-1 text-sm opacity-70">No account safety readings are available yet.</p>
        ) : (
          <>
            <dl
              data-safety
              data-margin-multiplier={safety.maxMarginMultiplier}
              data-no-shorting={safety.noShorting === null ? "unknown" : String(safety.noShorting)}
              className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
            >
              <dt className="font-medium">Equity</dt>
              <dd data-equity>{safety.equity}</dd>
              <dt className="font-medium">Cash</dt>
              <dd data-cash>{safety.cash}</dd>
              <dt className="font-medium">Margin multiplier</dt>
              <dd>{safety.maxMarginMultiplier}x</dd>
              <dt className="font-medium">Shorting</dt>
              <dd>{safety.noShorting === null ? "unknown" : safety.noShorting ? "disabled" : "enabled"}</dd>
              <dt className="font-medium">Account status</dt>
              <dd>{safety.accountStatus}</dd>
            </dl>
            <p className="mt-1 text-xs opacity-60" data-as-of={safety.asOf}>
              As of {safety.asOfEt} / {safety.asOfIst}
            </p>
          </>
        )}
      </section>
      </div>\n      <section className="mt-8" data-section="views">
        <h2 className="text-lg font-semibold">Views</h2>
        <ul className="ops-links">
          {VIEWS.map((v) => (
            <li key={v.href}>
              <Link href={v.href} className="font-medium text-accent">
                {v.label}
              </Link>{" "}
              <span className="text-muted">{v.note}</span>
            </li>
          ))}
        </ul>
      </section>
      <footer className="mt-6 text-xs opacity-60">
        Build: <span data-build-sha={build}>{build}</span>
      </footer>
    </main>
  );
}
