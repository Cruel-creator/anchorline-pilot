import { PreSendError, type MailConfigCheck, type OutboundEmail, type ReportMailer } from "./mailer";

// Test double for the report mailer. Records every send; nothing ever leaves the process.

export interface FakeMailerOpts {
  configured?: boolean;
  to?: string;
  cc?: string | null;
  from?: string;
  /** Throws this on send (once per entry, in order); an empty queue sends normally. */
  failures?: unknown[];
  delayMs?: number;
}

export interface FakeMailer extends ReportMailer {
  readonly sent: OutboundEmail[];
  calls: number;
  setConfigured(v: boolean): void;
}

export function createFakeMailer(opts: FakeMailerOpts = {}): FakeMailer {
  let configured = opts.configured ?? true;
  const failures = [...(opts.failures ?? [])];
  const sent: OutboundEmail[] = [];
  const mailer: FakeMailer = {
    sent,
    calls: 0,
    setConfigured(v) {
      configured = v;
    },
    check(): MailConfigCheck {
      return configured
        ? { ok: true, from: opts.from ?? "bot@fake.test", to: opts.to ?? "pilot@fake.test", cc: opts.cc === undefined ? "owner@fake.test" : opts.cc }
        : { ok: false, reason: "GMAIL_REFRESH_TOKEN, BOT_EMAIL" };
    },
    async send(msg) {
      mailer.calls += 1;
      if (!configured) throw new PreSendError("MAIL_NOT_CONFIGURED");
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (failures.length > 0) throw failures.shift();
      sent.push(msg);
      return { messageId: `fake-${sent.length}` };
    },
  };
  return mailer;
}
