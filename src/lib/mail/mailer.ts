import { EnvError, getGmailEnv, getMailEnv } from "@/lib/env";
import { safeErrorText } from "@/lib/redact";

// Outbound report mail (RPT-01, D-02, D-10). A port with a Gmail adapter and a fake, the recipient guard, and the
// classification that decides whether a failed send may ever be tried again. Addresses come only from the
// environment and are never printed, stored in error text or put on a public page.

export interface OutboundEmail {
  subject: string;
  text: string;
  html: string;
}

export type MailConfigCheck =
  | { ok: true; from: string; to: string; cc: string | null }
  | { ok: false; reason: string };

export interface ReportMailer {
  /** Pure configuration check: no network. A failure reason lists variable names only. */
  check(): MailConfigCheck;
  send(msg: OutboundEmail): Promise<{ messageId: string | null }>;
}

/** Thrown for a fault before any request leaves the process: the email cannot have been delivered. */
export class PreSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreSendError";
  }
}

const ADDRESS_RE = /^[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const ADDRESS_IN_TEXT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** A single plain address: no whitespace, separators, brackets, quotes or control characters; at most 254 characters. */
export function isSingleAddress(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 254 && ADDRESS_RE.test(value);
}

/** Removes anything that looks like an address from text that will be stored or logged. */
export function scrubAddresses(text: string): string {
  return text.replace(ADDRESS_IN_TEXT_RE, "[address]");
}

export interface RecipientEnv {
  pilotSender: string;
  ownerCc: string;
  botEmail: string;
}

/** To is exactly the pilot sender, CC exactly the owner (dropped when it equals To). Throws RECIPIENTS_INVALID without any address. */
export function assertReportRecipients(env: RecipientEnv): { from: string; to: string; cc: string | null } {
  const { pilotSender, ownerCc, botEmail } = env;
  if (!isSingleAddress(pilotSender) || !isSingleAddress(ownerCc) || !isSingleAddress(botEmail)) {
    throw new Error("RECIPIENTS_INVALID");
  }
  const same = pilotSender.toLowerCase() === ownerCc.toLowerCase();
  return { from: botEmail, to: pilotSender, cc: same ? null : ownerCc };
}

export type SendErrorClass = "definite" | "ambiguous";

/**
 * A definite failure means the provider rejected the request, so the email did not go out and a later run may try again.
 * Everything else (408, 5xx, timeouts, aborts, network errors, no status at all) is ambiguous: the first email may
 * have been delivered, so it is never sent again automatically.
 */
export function classifySendError(err: unknown): SendErrorClass {
  if (err instanceof PreSendError) return "definite";
  if (typeof err !== "object" || err === null) return "ambiguous";
  const e = err as { name?: unknown; code?: unknown; status?: unknown; response?: { status?: unknown } };
  if (e.name === "AbortError" || e.name === "TimeoutError") return "ambiguous";
  const candidates = [e.code, e.status, e.response?.status];
  for (const c of candidates) {
    const n = typeof c === "number" ? c : typeof c === "string" && /^\d{3}$/.test(c) ? Number(c) : null;
    if (n !== null && n >= 400 && n <= 499 && n !== 408) return "definite";
  }
  return "ambiguous";
}

export interface GmailMailerDeps {
  mailEnv?: () => { PILOT_SENDER_EMAIL: string; OWNER_CC_EMAIL: string };
  gmailEnv?: () => { BOT_EMAIL: string };
  /** Loads the Google client and sender only when a send happens. */
  loadSender?: () => Promise<{ send(raw: string): Promise<string> }>;
  loadBuilder?: () => Promise<{
    build(input: { from: string; to: string; cc?: string; subject: string; text: string; html: string }): Promise<string>;
  }>;
}

const names = (err: EnvError) => err.missing.join(", ");

export function createGmailReportMailer(deps: GmailMailerDeps = {}): ReportMailer {
  const mailEnv = deps.mailEnv ?? (() => getMailEnv());
  const gmailEnv = deps.gmailEnv ?? (() => getGmailEnv());

  function check(): MailConfigCheck {
    try {
      const m = mailEnv();
      const g = gmailEnv();
      try {
        const r = assertReportRecipients({ pilotSender: m.PILOT_SENDER_EMAIL, ownerCc: m.OWNER_CC_EMAIL, botEmail: g.BOT_EMAIL });
        return { ok: true, ...r };
      } catch {
        return { ok: false, reason: "recipient configuration invalid" };
      }
    } catch (err) {
      if (err instanceof EnvError) return { ok: false, reason: names(err) };
      return { ok: false, reason: "mail configuration unreadable" };
    }
  }

  return {
    check,
    async send(msg) {
      const c = check();
      if (!c.ok) throw new PreSendError("MAIL_NOT_CONFIGURED");
      let raw: string;
      let sender: { send(raw: string): Promise<string> };
      try {
        const builder = deps.loadBuilder
          ? await deps.loadBuilder()
          : await import("@/lib/gmail/mime").then((m) => ({ build: m.buildRawMessage }));
        raw = await builder.build({
          from: c.from,
          to: c.to,
          ...(c.cc ? { cc: c.cc } : {}),
          subject: msg.subject.replace(/[\r\n]+/g, " ").trim(),
          text: msg.text,
          html: msg.html,
        });
        sender = deps.loadSender
          ? await deps.loadSender()
          : await import("@/lib/gmail/client").then((m) => {
              const g = m.getGmail();
              return { send: (r: string) => m.sendRaw(g, r) };
            });
      } catch (err) {
        throw new PreSendError(scrubAddresses(safeErrorText(err)));
      }
      const messageId = await sender.send(raw);
      return { messageId: messageId || null };
    },
  };
}
