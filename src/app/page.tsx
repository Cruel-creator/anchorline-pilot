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
  const jobs = await loadJobs();
  const access = await loadAccess();
  const safety = await loadSafety();
  const sw = await loadSwitch();
  const live = sw?.mode === "live";
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  const build = sha ? sha.slice(0, 7) : "local";

  return (
    <main
      data-app="anchorline-status"
      className="mx-auto w-full max-w-2xl flex-1 px-6 py-12"
    >
      <h1 className="text-3xl font-semibold tracking-tight">
        Anchorline News-Driven Trading Pilot
      </h1>
      <p className="mt-4 text-base leading-relaxed opacity-80">
        An autonomous system that reads US market news and trades on a paper
        account only. A trade opens only when one specific news event, with a
        source link, justifies it. Every position closes within three trading
        days, and each decision is explained in writing.
      </p>
      <p
        data-trading={live ? "enabled" : "disabled"}
        className={`mt-6 rounded-md border px-4 py-2 font-medium ${live ? "border-emerald-600 bg-emerald-50 text-emerald-900" : "border-amber-500 bg-amber-100 text-amber-900"}`}
      >
        {live
          ? "Trading: enabled (paper account only). Orders go out during US market hours when a news event clears every rule."
          : sw?.mode === "frozen"
            ? "Trading: frozen. No orders of any kind are sent."
            : "Trading: not yet enabled"}
      </p>
      <section className="mt-8" data-section="job-health">
        <h2 className="text-lg font-semibold">Job health</h2>
        {jobs === null ? (
          <p className="mt-1 text-sm opacity-70">Status data unavailable</p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm">
            {jobs.map((job) => (
              <li
                key={job.schedule}
                data-job={job.schedule}
                data-status={job.status ?? "none"}
                data-finished-at={job.finishedAt ?? ""}
              >
                <span className="font-medium">{job.schedule}</span>:{" "}
                {job.status === null ? (
                  "not run yet"
                ) : (
                  <>
                    {job.status}
                    {job.finishedEt && job.finishedIst
                      ? `, finished ${job.finishedEt} / ${job.finishedIst}`
                      : ", not finished"}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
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
      <section className="mt-8" data-section="views">
        <h2 className="text-lg font-semibold">Views</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {VIEWS.map((v) => (
            <li key={v.href}>
              <Link href={v.href} className="font-medium text-accent underline underline-offset-2">
                {v.label}
              </Link>{" "}
              <span className="text-muted">{v.note}</span>
            </li>
          ))}
        </ul>
      </section>
      <footer className="mt-12 text-xs opacity-60">
        Build: <span data-build-sha={build}>{build}</span>
      </footer>
    </main>
  );
}
