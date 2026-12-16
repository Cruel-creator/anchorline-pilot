import { EnvError, getAgentMailEnv, getMailEnv } from "@/lib/env";
import { PreSendError, assertReportRecipients, scrubAddresses, type MailConfigCheck, type ReportMailer } from "./mailer";

// AgentMail sender. POST https://api.agentmail.to/v0/inboxes/{inbox_id}/messages/send, Bearer auth.
// Docs: https://docs.agentmail.to/api-reference/inboxes/messages/send

const BASE_URL = "https://api.agentmail.to";
const TIMEOUT_MS = 15_000;

/** Carries the HTTP status so classifySendError treats 4xx as definite and 5xx as ambiguous. */
export class AgentMailHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`AgentMail request failed with status ${status}`);
    this.name = "AgentMailHttpError";
    this.status = status;
  }
}

export interface AgentMailDeps {
  fetch?: typeof fetch;
  mailEnv?: () => { PILOT_SENDER_EMAIL: string; OWNER_CC_EMAIL: string };
  agentMailEnv?: () => { AGENTMAIL_API_KEY?: string; AGENTMAIL_INBOX?: string };
  timeoutMs?: number;
}

export function createAgentMailReportMailer(deps: AgentMailDeps = {}): ReportMailer {
  const mailEnv = deps.mailEnv ?? (() => getMailEnv());
  const amEnv = deps.agentMailEnv ?? (() => getAgentMailEnv());

  function read(): { key: string; inbox: string } | { missing: string } {
    let e: { AGENTMAIL_API_KEY?: string; AGENTMAIL_INBOX?: string };
    try {
      e = amEnv();
    } catch (err) {
      return { missing: err instanceof EnvError ? err.missing.join(", ") : "AGENTMAIL_API_KEY, AGENTMAIL_INBOX" };
    }
    const missing = [!e.AGENTMAIL_API_KEY && "AGENTMAIL_API_KEY", !e.AGENTMAIL_INBOX && "AGENTMAIL_INBOX"].filter(Boolean);
    if (missing.length || !e.AGENTMAIL_API_KEY || !e.AGENTMAIL_INBOX) return { missing: missing.join(", ") };
    return { key: e.AGENTMAIL_API_KEY, inbox: e.AGENTMAIL_INBOX };
  }

  function check(): MailConfigCheck {
    const a = read();
    if ("missing" in a) return { ok: false, reason: a.missing };
    try {
      const m = mailEnv();
      try {
        return { ok: true, ...assertReportRecipients({ pilotSender: m.PILOT_SENDER_EMAIL, ownerCc: m.OWNER_CC_EMAIL, botEmail: a.inbox }) };
      } catch {
        return { ok: false, reason: "recipient configuration invalid" };
      }
    } catch (err) {
      if (err instanceof EnvError) return { ok: false, reason: err.missing.join(", ") };
      return { ok: false, reason: "mail configuration unreadable" };
    }
  }

  return {
    check,
    async send(msg) {
      const c = check();
      const a = read();
      if (!c.ok || "missing" in a) throw new PreSendError("MAIL_NOT_CONFIGURED");
      const doFetch = deps.fetch ?? fetch;
      const res = await doFetch(`${BASE_URL}/v0/inboxes/${encodeURIComponent(a.inbox)}/messages/send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${a.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          to: c.to,
          ...(c.cc ? { cc: c.cc } : {}),
          subject: msg.subject.replace(/[\r\n]+/g, " ").trim(),
          text: msg.text,
          html: msg.html,
        }),
        signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
      });
      if (!res.ok) throw new AgentMailHttpError(res.status);
      let messageId: string | null = null;
      try {
        const j = (await res.json()) as { message_id?: unknown };
        if (typeof j.message_id === "string") messageId = scrubAddresses(j.message_id);
      } catch {
        // Accepted by the provider; an unreadable body only loses the id.
      }
      return { messageId };
    },
  };
}
