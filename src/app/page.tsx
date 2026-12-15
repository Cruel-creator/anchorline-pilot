export const dynamic = "force-dynamic";

const SECTIONS: ReadonlyArray<{ title: string; empty: string }> = [
  { title: "Job health", empty: "No scheduled job runs have been recorded yet." },
  { title: "Access checks", empty: "No access checks have been recorded yet." },
  {
    title: "Account safety",
    empty: "No account safety readings are available yet.",
  },
  { title: "Views", empty: "Dashboard views are not published yet." },
];

export default function StatusPage() {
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
