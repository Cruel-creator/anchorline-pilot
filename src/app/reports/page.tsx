import Link from "next/link";
import type { Metadata } from "next";
import { desc, and, eq, isNotNull, ne } from "drizzle-orm";
import { getDb } from "@/db/client";
import { PublicPage } from "@/components/public/PublicPage";
import { reports } from "@/db/tables";
import { formatSessionDate } from "@/lib/public/format";
import { listWeeklyWeekEnds } from "@/lib/reports/weeklyStore";

// Public index of stored reports: daily pre-open reports and weekly summaries. Dates only; no addresses or ids.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Anchorline Pilot - Reports", robots: { index: false } };

export default async function ReportsIndex() {
  let daily: string[] = [];
  let weekly: string[] = [];
  let failed = false;
  try {
    const db = getDb();
    const rows = await db
      .select({ d: reports.reportDate })
      .from(reports)
      .where(and(eq(reports.kind, "pre_open"), ne(reports.status, "building"), isNotNull(reports.factPack)))
      .orderBy(desc(reports.reportDate))
      .limit(30);
    daily = rows.map((r) => r.d);
    weekly = await listWeeklyWeekEnds(db, 12);
  } catch {
    failed = true;
  }
  return (
    <PublicPage title="Reports" asOf={new Date()}>
      {failed ? <p className="text-sm text-zinc-600">Report data is temporarily unavailable.</p> : null}
      <section data-section="weekly">
        <h2 className="text-base font-semibold text-teal-800">Weekly summaries</h2>
        {weekly.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500">No weekly summary has been published yet.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {weekly.map((d) => (
              <li key={d}>
                <Link href={`/reports/weekly/${d}`} className="text-teal-700 underline underline-offset-2">
                  Week ending {formatSessionDate(d)}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section data-section="daily" className="mt-8">
        <h2 className="text-base font-semibold text-teal-800">Pre-open reports</h2>
        {daily.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500">No report has been published yet.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {daily.map((d) => (
              <li key={d}>
                <Link href={`/reports/${d}`} className="text-teal-700 underline underline-offset-2">
                  {formatSessionDate(d)}
                </Link>{" "}
                <a href={`/reports/${d}/pdf`} className="text-zinc-500 underline underline-offset-2">
                  PDF
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </PublicPage>
  );
}
