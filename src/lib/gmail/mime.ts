import MailComposer from "nodemailer/lib/mail-composer";

// RFC 822 builder (nodemailer is used only to compose the message, never to send) and the
// Phase 1 recipient guard (D-03).

export interface RawMessageInput {
  from: string;
  to: string | string[];
  cc?: string | string[];
  subject: string;
  text: string;
  html?: string;
}

/** Composes the message and returns it base64url-encoded, ready for gmail.users.messages.send. */
export async function buildRawMessage(input: RawMessageInput): Promise<string> {
  const buffer = await new MailComposer({
    from: input.from,
    to: input.to,
    ...(input.cc ? { cc: input.cc } : {}),
    subject: input.subject,
    text: input.text,
    ...(input.html ? { html: input.html } : {}),
  })
    .compile()
    .build();
  return buffer.toString("base64url");
}

/**
 * Phase 1 test mail may go only to the owner's own address and never to the pilot sender.
 * Throws PHASE1_RECIPIENT_BLOCKED (no addresses in the message).
 */
export function assertPhase1Recipients(
  recipients: readonly string[],
  opts: { ownerCc: string; pilotSender: string },
): void {
  const owner = opts.ownerCc.trim().toLowerCase();
  const pilot = opts.pilotSender.trim().toLowerCase();
  if (recipients.length === 0) throw new Error("PHASE1_RECIPIENT_BLOCKED");
  for (const r of recipients) {
    const addr = r.trim().toLowerCase();
    if (addr === pilot || addr !== owner) throw new Error("PHASE1_RECIPIENT_BLOCKED");
  }
}
