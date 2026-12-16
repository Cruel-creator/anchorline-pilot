import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getDb } from "@/db/client";
import { ModelSections } from "@/components/public/ModelView";
import { PublicPage } from "@/components/public/PublicPage";
import { formatEtIst, formatSessionDate } from "@/lib/public/format";
import { publicUrl } from "@/lib/publicUrl";
import { WeeklyFactsSchema } from "@/lib/reports/weekly";
import { buildWeeklyModel } from "@/lib/reports/weeklyEmail";
import { loadWeeklyRow } from "@/lib/reports/weeklyStore";

// Public, read-only weekly summary (week ending Friday). Rendered from the validated fact pack only.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Anchorline Pilot - Weekly summary", robots: { index: false } };

const DELIVERY: Record<string, string> = {
  sent: "Emailed to the investment head and the owner",
  skipped_unconfigured: "Not emailed: mail is not configured",
  ready: "Built, not yet emailed",
  sending: "Being emailed",
  failed: "Email delivery failed",
  building: "Being built",
};

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export default async function WeeklyPage({ params }: { params: Promise<{ weekEnd: string }> }) {
  const { weekEnd } = await params;
  if (!isDate(weekEnd)) notFound();
  const readAt = new Date();
  let row;
  try {
    row = await loadWeeklyRow(getDb(), weekEnd);
  } catch {
    return (
      <PublicPage title="Weekly summary" asOf={readAt}>
        <p className="text-sm text-zinc-600">Report data is temporarily unavailable.</p>
      </PublicPage>
    );
  }
  if (!row) notFound();
  const parsed = WeeklyFactsSchema.safeParse(row.factPack);
  if (!parsed.success) {
    return (
      <PublicPage title="Weekly summary" asOf={readAt}>
        <p className="text-sm text-zinc-600">This summary could not be displayed</p>
      </PublicPage>
    );
  }
  const facts = parsed.data;
  let base: string;
  try {
    base = publicUrl("/").replace(/\/+$/, "");
  } catch {
    base = "";
  }
  const model = buildWeeklyModel(facts, { baseUrl: base || "https://invalid.example" });
  const generated = new Date(facts.generatedAt);
  return (
    <PublicPage title="Weekly summary" width="wide" asOf={generated.getTime() > readAt.getTime() ? generated : readAt}>
      <article data-weekly-end={facts.weekEnd} data-report-status={row.status in DELIVERY ? row.status : "unknown"}>
        <h2 className="text-2xl font-semibold tracking-tight">Week ending {formatSessionDate(facts.weekEnd)}</h2>
        <p className="mt-2 text-sm text-zinc-600">Generated {formatEtIst(generated).both}.</p>
        <p className="mt-1 text-sm text-zinc-600">Delivery: {DELIVERY[row.status] ?? "Unknown"}</p>
        <p className="mt-1 text-sm">
          <a data-pdf-link href={`/reports/weekly/${facts.weekEnd}/pdf`} className="text-teal-700 underline underline-offset-2">
            Download PDF
          </a>
        </p>
        <ModelSections model={model} />
      </article>
    </PublicPage>
  );
}
