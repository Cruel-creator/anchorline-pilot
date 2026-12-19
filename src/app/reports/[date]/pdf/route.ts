import { getDb } from "@/db/client";
import { publicUrl } from "@/lib/publicUrl";
import { dailyReportPdf } from "@/lib/reports/dailyPdf";
import { ReportFactsSchema } from "@/lib/reports/facts";
import { notFound, pdfEtag, pdfResponse } from "@/lib/reports/pdfResponse";
import { loadReportRow } from "@/lib/reports/store";

// Public, read-only PDF of one pre-open report (RPT-01 archive, spec 12.6). No auth. Generated from the stored
// fact pack, cached per report version.
export const dynamic = "force-dynamic";

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function baseFor(request: Request): string {
  try {
    return publicUrl("/").replace(/\/+$/, "");
  } catch {
    return new URL(request.url).origin;
  }
}

export async function GET(request: Request, ctx: { params: Promise<{ date: string }> }): Promise<Response> {
  const { date } = await ctx.params;
  if (!isRealDate(date)) return notFound();
  let facts;
  try {
    const row = await loadReportRow(getDb(), date);
    const parsed = row ? ReportFactsSchema.safeParse(row.factPack) : null;
    if (!parsed?.success) return notFound();
    facts = parsed.data;
  } catch {
    return new Response("Report data is temporarily unavailable.", { status: 503, headers: { "cache-control": "no-store" } });
  }
  const bytes = await dailyReportPdf(facts, baseFor(request));
  return pdfResponse({ bytes, date, etag: pdfEtag("pre_open-v2", date, facts.generatedAt), request });
}
