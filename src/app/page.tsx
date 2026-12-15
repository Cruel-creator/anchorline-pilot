import { getDb } from "@/db/client";
import { JOB_SCHEDULES } from "@/lib/jobs/schedules";
import { buildStatusView, createDbStatusSource, type JobHealth } from "@/lib/status/viewModel";

export const dynamic = "force-dynamic";

// Job health is rendered from Postgres below; the remaining sections stay placeholders until their plans land.
const SECTIONS: ReadonlyArray<{ title: string; empty: string }> = [
  { title: "Access checks", empty: "No access checks have been recorded yet." },
  {
    title: "Account safety",
    empty: "No account safety readings are available yet.",
  },
  { title: "Views", empty: "Dashboard views are not published yet." },
];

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
