import { getDb } from "@/db/client";
import { JOB_SCHEDULES } from "@/lib/jobs/schedules";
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

// Job health is rendered from Postgres below; the remaining sections stay placeholders until their plans land.
const SECTIONS: ReadonlyArray<{ title: string; empty: string }> = [
  { title: "Views", empty: "Dashboard views are not published yet." },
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
        data-trading="disabled"
        className="mt-6 rounded-md border border-amber-500 bg-amber-100 px-4 py-2 font-medium text-amber-900"
      >
        Trading: not yet enabled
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
      {SECTIONS.map((section) => (
        <section key={section.title} className="mt-8">
          <h2 className="text-lg font-semibold">{section.title}</h2>
          <p className="mt-1 text-sm opacity-70">{section.empty}</p>
        </section>
      ))}
      <footer className="mt-12 text-xs opacity-60">
        Build: <span data-build-sha={build}>{build}</span>
      </footer>
    </main>
  );
}
