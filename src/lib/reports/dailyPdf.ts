import { formatSessionDate } from "@/lib/public/format";
import type { ReportFacts } from "./facts";
import { renderReportPdf } from "./pdf";
import { buildDailyModel } from "./writing/dailyEmail";

/** The pre-open report as a PDF, from the stored fact pack only (the plain template, never a Gemini call). */
export async function dailyReportPdf(facts: ReportFacts, baseUrl: string): Promise<Uint8Array> {
  const model = buildDailyModel(facts, { baseUrl });
  return renderReportPdf({
    summary: facts,
    title: "Pre-open report",
    subtitle: formatSessionDate(facts.sessionDate),
    model: { ...model, greeting: undefined },
    generatedAt: new Date(facts.generatedAt),
  });
}
