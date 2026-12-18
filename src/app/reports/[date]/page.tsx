import Link from "next/link";
import { and, desc, eq, isNotNull, ne } from "drizzle-orm";
import { reports } from "@/db/tables";
import { REPORT_KIND } from "@/lib/reports/store";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { getDb } from "@/db/client";
import { PublicPage } from "@/components/public/PublicPage";
import { ReportSections } from "@/components/public/ReportView";
import { formatEtIst, formatSessionDate } from "@/lib/public/format";
import { ReportFactsSchema } from "@/lib/reports/facts";
import { latestReportDate, loadReportRow, type ReportRow } from "@/lib/reports/store";

// Public, read-only pre-open report (RPT-02, DASH-05, D-04, D-15, D-16). Renders from the Zod-validated fact pack
// only, never from stored HTML. No database id, address, token or raw JSON is printed.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Anchorline Pilot - Pre-open report", robots: { index: false } };

const DELIVERY_LABELS: Record<string, string> = {
  sent: "Emailed to the investment head",
  skipped_unconfigured: "Not emailed: mail is not configured",
  ready: "Built, not yet emailed",
  sending: "Being emailed",
  failed: "Email delivery failed",
  building: "Being built",
};

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

type Lookup = { kind: "row"; row: ReportRow } | { kind: "none" } | { kind: "error" };

async function lookup(date: string): Promise<Lookup> {
  try {
    const row = await loadReportRow(getDb(), date);
    return row ? { kind: "row", row } : { kind: "none" };
  } catch {
    // No error detail leaves the server (D-13).
    return { kind: "error" };
  }
}

export default async function ReportPage({ params }: { params: Promise<{ date: string }> }) {
  const { date } = await params;

  if (date === "latest") {
    let latest: string | null = null;
    let failed = false;
    try {
      latest = await latestReportDate(getDb());
    } catch {
      failed = true;
    }
    if (latest) redirect(`/reports/${latest}`);
    return (
      <PublicPage title="Pre-open report" asOf={new Date()}>
        <p data-report-empty className="text-sm text-zinc-600">
          {failed ? "Report data is temporarily unavailable." : "No report has been published yet."}
        </p>
      </PublicPage>
    );
  }

  if (!isRealDate(date)) notFound();
  const found = await lookup(date);
  if (found.kind === "none") notFound();
  const readAt = new Date();

  if (found.kind === "error") {
    return (
      <PublicPage title="Pre-open report" asOf={readAt}>
        <p className="text-sm text-zinc-600">Report data is temporarily unavailable.</p>
      </PublicPage>
    );
  }

  const parsed = ReportFactsSchema.safeParse(found.row.factPack);
  if (!parsed.success) {
    return (
      <PublicPage title="Pre-open report" asOf={readAt}>
        <p data-report-date={date} data-report-status={statusKey(found.row.status)} className="text-sm text-zinc-600">
          This report could not be displayed
        </p>
      </PublicPage>
    );
  }
  const facts = parsed.data;
  const generated = new Date(facts.generatedAt);
  const asOf = generated;
  const archive = await getDb().select({day:reports.reportDate}).from(reports)
    .where(and(eq(reports.kind,REPORT_KIND), ne(reports.status,"building"), isNotNull(reports.factPack)))
    .orderBy(desc(reports.reportDate)).limit(10).catch(()=>[]);

  return (
    <PublicPage title="Pre-open report" width="wide" asOf={asOf}>
      <article data-report-date={facts.sessionDate} data-report-status={statusKey(found.row.status)} data-build-mode={facts.buildMode}>
        <div className="report-heading">
          <h2>{formatSessionDate(facts.sessionDate)}</h2>
          <a data-pdf-link href={`/reports/${facts.sessionDate}/pdf`} download={`Anchorline-${facts.sessionDate}.pdf`}>
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M10 2v11m-5-5 5 5 5-5M3 13v4h14v-4"/>
            </svg>Download PDF
          </a>
        </div>
        {facts.buildMode === "script" ? (
          <p className="mt-3 rounded border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-900">Built manually, not by the scheduled run</p>
        ) : null}
        <p className="mt-2 text-sm text-zinc-600">Generated {formatEtIst(generated).both}.</p>
        <p className="mt-1 text-sm text-zinc-600" data-delivery={statusKey(found.row.status)}>
          Delivery: {DELIVERY_LABELS[found.row.status] ?? "Unknown"}
        </p>
        {archive.length>1 && <nav className="report-days" aria-label="Recent reports">
          {archive.map(({day})=><Link key={day} aria-current={day===date?"page":undefined} href={`/reports/${day}`}>{formatSessionDate(day).replace(/,? \d{4}$/,"")}</Link>)}
        </nav>}
        <ReportSections facts={facts} />
      </article>
    </PublicPage>
  );
}

function statusKey(s: string): string {
  return s in DELIVERY_LABELS ? s : "unknown";
}
