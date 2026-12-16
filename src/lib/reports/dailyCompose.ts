import { ReportFactsSchema } from "./facts";
import type { ComposedEmail, DeliveryRow } from "./deliver";
import { writeDailyEmail, type WriterLlm } from "./writing/writer";

// Compose callback for the daily report: validate the stored fact pack, then write the email (Gemini phrasing with
// a checked fallback to the plain template).
export function createDailyCompose(opts: { baseUrl: string; llm?: WriterLlm | null }) {
  return async (row: DeliveryRow, ctx: { delayed: boolean }): Promise<ComposedEmail> => {
    const facts = ReportFactsSchema.parse(row.factPack);
    const w = await writeDailyEmail(facts, { baseUrl: opts.baseUrl, delayed: ctx.delayed, llm: opts.llm });
    return { subject: w.subject, text: w.text, html: w.html, usageId: w.usageId, writer: w.writer };
  };
}
