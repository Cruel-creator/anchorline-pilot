import { formatEtIst } from "@/lib/public/format";
import { lintText } from "./lint";
import { authoredOf, modelToEmail, quote, txt, type EmailModel, type Para, type Section } from "./emailModel";
import { plural } from "./fmt";

// Acknowledgement email for a rule-change request (build prompt 12.4, 5.7). Quotes the request in one line, lists
// each item as applied, clamped (to what and why) or rejected (why), then the new effective rules and when they
// apply. The caller supplies the facts; this module only phrases them and checks the hard style rules.

export type AckOutcome = "applied" | "clamped" | "rejected";

export interface AckItem {
  /** Plain label of the rule, such as "per-stock cap". */
  label: string;
  outcome: AckOutcome;
  /** One plain sentence: what changed, what it was clamped to and why, or why it was rejected. */
  detail: string;
}

export interface AckInput {
  /** The sender's request text. Untrusted: whitespace is collapsed and it is cut to one line. */
  request: string;
  items: AckItem[];
  effective: { label: string; value: string }[];
  effectiveFrom: Date | null;
}

const QUOTE_MAX = 140;

/** One line, no control characters, cut at QUOTE_MAX. */
export function oneLine(raw: string): string {
  const t = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length <= QUOTE_MAX ? t : `${t.slice(0, QUOTE_MAX - 3).trimEnd()}...`;
}

const WORD: Record<AckOutcome, string> = { applied: "Applied", clamped: "Clamped", rejected: "Rejected" };

export function buildAckModel(input: AckInput): EmailModel {
  const count = (o: AckOutcome) => input.items.filter((i) => i.outcome === o).length;
  const summary = (["applied", "clamped", "rejected"] as const)
    .filter((o) => count(o) > 0)
    .map((o) => `${count(o)} ${o}`)
    .join(", ");

  const sections: Section[] = [];
  const request: Para = [txt("You wrote: "), quote(`"${oneLine(input.request)}"`)];
  sections.push({ heading: "Your request", paras: [request] });

  sections.push({
    heading: "What happened to each change",
    paras: input.items.length
      ? input.items.map((i) => [txt(`${WORD[i.outcome]}: ${i.label}. ${i.detail.trim()}`)])
      : [[txt("Nothing in the message was a rule change, so no rule was touched.")]],
  });

  const when = input.effectiveFrom ? formatEtIst(input.effectiveFrom).et : null;
  sections.push({
    heading: "Rules now in force",
    paras: [[txt(when ? `These rules apply from ${when}.` : "These rules apply from the next job run.")]],
    table: { head: ["Rule", "Value"], rows: input.effective.map((e) => [e.label, e.value]) },
  });

  return {
    subject: input.items.length ? `Rule change received: ${summary || plural(input.items.length, "item")}` : "Message received: no rule change",
    greeting: "Hi Karthik,",
    sections,
    signoff: "— Anchorline Pilot",
  };
}

export function renderAckEmail(input: AckInput): { subject: string; text: string; html: string; issues: string[] } {
  const model = buildAckModel(input);
  const prose = [...model.sections.flatMap((s) => s.paras)].map(authoredOf).join("\n");
  const issues = lintText(prose);
  return { ...modelToEmail(model), issues };
}
