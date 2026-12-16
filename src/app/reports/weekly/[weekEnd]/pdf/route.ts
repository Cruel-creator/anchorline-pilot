import { getDb } from "@/db/client";
import { publicUrl } from "@/lib/publicUrl";
import { notFound, pdfEtag, pdfResponse } from "@/lib/reports/pdfResponse";
import { weeklyReportPdf } from "@/lib/reports/weeklyPdf";
import { WeeklyFactsSchema } from "@/lib/reports/weekly";
import { loadWeeklyRow } from "@/lib/reports/weeklyStore";

// Public, read-only PDF of one weekly summary. No auth; cached per report version.
export const dynamic = "force-dynamic";

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export async function GET(request: Request, ctx: { params: Promise<{ weekEnd: string }> }): Promise<Response> {
  const { weekEnd } = await ctx.params;
  if (!isDate(weekEnd)) return notFound();
  let facts;
  try {
    const row = await loadWeeklyRow(getDb(), weekEnd);
    const parsed = row ? WeeklyFactsSchema.safeParse(row.factPack) : null;
    if (!parsed?.success) return notFound();
    facts = parsed.data;
  } catch {
    return new Response("Report data is temporarily unavailable.", { status: 503, headers: { "cache-control": "no-store" } });
  }
  let base: string;
  try {
    base = publicUrl("/").replace(/\/+$/, "");
  } catch {
    base = new URL(request.url).origin;
  }
  const bytes = await weeklyReportPdf(facts, base);
  return pdfResponse({ bytes, date: weekEnd, etag: pdfEtag("weekly", weekEnd, facts.generatedAt), request, filenamePrefix: "anchorline-weekly" });
}
