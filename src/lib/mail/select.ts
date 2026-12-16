import { getAgentMailEnv } from "@/lib/env";
import { createAgentMailReportMailer } from "./agentmail";
import { createGmailReportMailer, type ReportMailer } from "./mailer";

/** AgentMail when both AGENTMAIL_API_KEY and AGENTMAIL_INBOX are set, otherwise Gmail. */
export function createReportMailer(read: () => { AGENTMAIL_API_KEY?: string; AGENTMAIL_INBOX?: string } = () => getAgentMailEnv()): ReportMailer {
  let e: { AGENTMAIL_API_KEY?: string; AGENTMAIL_INBOX?: string } = {};
  try {
    e = read();
  } catch {
    // Invalid optional values: fall back to Gmail.
  }
  return e.AGENTMAIL_API_KEY && e.AGENTMAIL_INBOX ? createAgentMailReportMailer() : createGmailReportMailer();
}
