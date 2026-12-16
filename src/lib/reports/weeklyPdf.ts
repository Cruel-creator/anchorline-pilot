import { formatSessionDate } from "@/lib/public/format";
import { renderReportPdf } from "./pdf";
import type { WeeklyFacts } from "./weekly";
import { buildWeeklyModel } from "./weeklyEmail";

export async function weeklyReportPdf(facts: WeeklyFacts, baseUrl: string): Promise<Uint8Array> {
  const model = buildWeeklyModel(facts, { baseUrl });
  return renderReportPdf({
    title: "Weekly summary",
    subtitle: `Week ending ${formatSessionDate(facts.weekEnd)}`,
    model: { ...model, greeting: undefined },
    generatedAt: new Date(facts.generatedAt),
  });
}
