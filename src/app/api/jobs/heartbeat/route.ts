import { getDb } from "@/db/client";
import { recordAccessCheck } from "@/lib/access/record";
import { readSafetyState } from "@/lib/alpaca/account";
import { getAlpaca } from "@/lib/alpaca/client";
import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";
import { getGeminiEnv } from "@/lib/env";
import { createGeminiDeps, probeModel } from "@/lib/llm/client";

/** Token-free Gemini key check (models.get). Records go/no-go for the Access panel; never throws. */
async function checkGemini(): Promise<string> {
  let model = "unknown";
  let reason: string;
  let detail = "";
  try {
    model = getGeminiEnv().CLASSIFIER_MODEL;
    const deps = createGeminiDeps();
    const probe = await probeModel(model, deps);
    reason = probe.available ? "ok" : probe.reason;
    if (!probe.available) {
      try {
        await deps.ai.models.get({ model });
      } catch (err) {
        const e = err as { status?: unknown; message?: unknown };
        detail = `${String(e.status ?? "")} ${String(e.message ?? "")}`.replace(/AIza[\w-]+/g, "[key]").slice(0, 280);
      }
    }
  } catch (err) {
    reason = "not-configured";
    detail = err instanceof Error ? err.message.slice(0, 200) : "";
  }
  try {
    await recordAccessCheck(getDb(), {
      kind: "gemini",
      verdict: reason === "ok" ? "go" : "no-go",
      details: { source: "heartbeat", model, result: reason, detail },
    });
  } catch {
    // Evidence row is best effort; the heartbeat result still carries the outcome.
  }
  return reason;
}

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The heartbeat doubles as the account safety readback (D-09): the public status page renders
// from this row instead of calling Alpaca per page request (D-13). Strings and booleans only;
// Alpaca money stays as its numeric strings.
export const GET = withJob(
  "heartbeat",
  async () => {
    const [s, gemini] = await Promise.all([readSafetyState(getAlpaca()), checkGemini()]);
    return {
      multiplier: s.multiplier,
      maxMarginMultiplier: s.maxMarginMultiplier,
      noShorting: s.noShorting,
      cash: s.cash,
      equity: s.equity,
      status: s.status,
      tradingBlocked: s.tradingBlocked,
      gemini,
    };
  },
  jobOptsFor("heartbeat"),
);
