import { getDb } from "@/db/client";
import { recordAccessCheck } from "@/lib/access/record";
import { readSafetyState } from "@/lib/alpaca/account";
import { getAlpaca } from "@/lib/alpaca/client";
import { jobOptsFor } from "@/lib/jobs/schedules";
import { withJob } from "@/lib/jobs/withJob";
import { getAgentMailEnv, getGeminiEnv, getMailEnv } from "@/lib/env";
import { systemFlags } from "@/db/tables";
import { eq } from "drizzle-orm";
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

/** Token-free AgentMail check: reads the inbox (no email sent). Records go/no-go under the mail kind. */
async function checkAgentMail(): Promise<string> {
  let result: string;
  let detail = "";
  try {
    const env = getAgentMailEnv();
    if (!env.AGENTMAIL_API_KEY || !env.AGENTMAIL_INBOX) {
      result = "not-configured";
    } else {
      const res = await fetch(`https://api.agentmail.to/v0/inboxes/${encodeURIComponent(env.AGENTMAIL_INBOX.trim())}`, {
        headers: { Authorization: `Bearer ${env.AGENTMAIL_API_KEY.trim()}` },
        signal: AbortSignal.timeout(10_000),
      });
      result = res.ok ? "ok" : res.status === 401 || res.status === 403 ? "auth" : res.status === 404 ? "inbox-not-found" : "error";
      if (!res.ok) detail = `HTTP ${res.status}`;
    }
  } catch (err) {
    result = "error";
    detail = err instanceof Error ? err.message.slice(0, 200) : "";
  }
  if (result !== "not-configured") {
    try {
      await recordAccessCheck(getDb(), { kind: "gmail", verdict: result === "ok" ? "go" : "no-go", details: { source: "heartbeat", provider: "agentmail", result, detail } });
    } catch {
      // best effort
    }
  }
  return result;
}

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The heartbeat doubles as the account safety readback (D-09): the public status page renders
// from this row instead of calling Alpaca per page request (D-13). Strings and booleans only;
// Alpaca money stays as its numeric strings.
/**
 * One-shot email test. Runs only when someone has set system_flags "mail_test_requested"; the flag is deleted
 * first, so it sends at most once. Sends to OWNER_CC_EMAIL only, never to the pilot address.
 */
async function maybeSendOwnerTestEmail(): Promise<string> {
  let claimed = false;
  try {
    const rows = await getDb().delete(systemFlags).where(eq(systemFlags.key, "mail_test_requested")).returning({ key: systemFlags.key });
    claimed = rows.length > 0;
  } catch {
    return "flag-unreadable";
  }
  if (!claimed) return "not-requested";
  let result: string;
  let detail = "";
  try {
    const am = getAgentMailEnv();
    const owner = getMailEnv().OWNER_CC_EMAIL.trim();
    if (!am.AGENTMAIL_API_KEY || !am.AGENTMAIL_INBOX) {
      result = "not-configured";
    } else {
      const sentAt = new Date().toISOString();
      const res = await fetch(`https://api.agentmail.to/v0/inboxes/${encodeURIComponent(am.AGENTMAIL_INBOX.trim())}/messages/send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${am.AGENTMAIL_API_KEY.trim()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          to: owner,
          subject: "Anchorline pilot: email test",
          text: `This is a one-off test from the Anchorline paper-trading pilot, sent at ${sentAt} to the owner address only.\n\nIf you can read this, the bot's mailbox can send. The daily pre-open report goes to the pilot address with you on CC.\n\nPaper trading only. No real money moves.`,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      result = res.ok ? "sent" : `HTTP ${res.status}`;
      if (!res.ok) detail = (await res.text().catch(() => "")).replace(/[\w.+-]+@[\w.-]+/g, "[address]").slice(0, 200);
    }
  } catch (err) {
    result = "error";
    detail = err instanceof Error ? err.message.slice(0, 200) : "";
  }
  try {
    await recordAccessCheck(getDb(), { kind: "gmail", verdict: result === "sent" ? "go" : "no-go", details: { source: "mail-test", provider: "agentmail", result, detail } });
  } catch {
    // best effort
  }
  return result;
}

export const GET = withJob(
  "heartbeat",
  async () => {
    const [s, gemini, mail, mailTest] = await Promise.all([readSafetyState(getAlpaca()), checkGemini(), checkAgentMail(), maybeSendOwnerTestEmail()]);
    return {
      multiplier: s.multiplier,
      maxMarginMultiplier: s.maxMarginMultiplier,
      noShorting: s.noShorting,
      cash: s.cash,
      equity: s.equity,
      status: s.status,
      tradingBlocked: s.tradingBlocked,
      gemini,
      mail,
      mailTest,
    };
  },
  jobOptsFor("heartbeat"),
);
