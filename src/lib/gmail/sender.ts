// Pilot sender verification (D-02). Email content is untrusted: a message counts as coming from the
// pilot sender only when the parsed From address matches exactly AND the receiving server's
// Authentication-Results show dmarc=pass and a dkim=pass aligned to the sender's domain.

const EMAIL_RE = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;
const ANGLE_RE = /<([^<>]*)>/g;
const BARE_RE = /[^\s@<>,;"']+@[^\s@<>,;"']+/g;

/** Every address in a From-style header. Angle-bracket addresses win over text in a display name. */
function extractAddresses(header: string): string[] {
  const angles = [...header.matchAll(ANGLE_RE)].map((m) => m[1].trim());
  const candidates = angles.length > 0 ? angles : (header.match(BARE_RE) ?? []);
  return candidates.map((a) => a.toLowerCase()).filter((a) => EMAIL_RE.test(a));
}

/** The single lower-cased address in a From header, or null when it holds zero or several. */
export function parseAddress(fromHeader: string): string | null {
  const all = extractAddresses(fromHeader);
  return all.length === 1 ? all[0] : null;
}

/** The only mailbox query the bot runs on the pilot's behalf (D-02). */
export function pilotQuery(pilotSender: string): string {
  return `label:anchorline from:${pilotSender.trim().toLowerCase()}`;
}

export type SenderRejection = "from-mismatch" | "multiple-from" | "dmarc-not-pass" | "dkim-not-aligned";

interface AuthResult {
  method: string;
  result: string;
  props: Map<string, string>;
}

/** Splits "authserv-id; dkim=pass header.d=x; dmarc=pass ..." into method results. */
function parseAuthResults(header: string): AuthResult[] {
  const out: AuthResult[] = [];
  for (const raw of header.split(";").slice(1)) {
    const segment = raw.replace(/\([^)]*\)/g, " ").trim(); // drop comments
    const head = /^([a-z0-9-]+)=([a-z]+)/i.exec(segment);
    if (!head) continue;
    const props = new Map<string, string>();
    for (const m of segment.matchAll(/([a-z]+\.[a-z-]+)=("?)([^\s;"]+)\2/gi)) {
      props.set(m[1].toLowerCase(), m[3].toLowerCase());
    }
    out.push({ method: head[1].toLowerCase(), result: head[2].toLowerCase(), props });
  }
  return out;
}

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

/**
 * Accepts a message only when From is exactly the pilot sender and the first Authentication-Results
 * header (the one the receiving Gmail server prepends) reports dmarc=pass and an aligned dkim=pass.
 * Reasons are codes only.
 */
export function isFromPilotSender(
  msg: { from: string | undefined; authenticationResults: string | string[] | undefined },
  pilotSender: string,
): { ok: boolean; reasons: SenderRejection[] } {
  const reasons: SenderRejection[] = [];
  const pilot = pilotSender.trim().toLowerCase();
  const addresses = extractAddresses(msg.from ?? "");
  if (addresses.length > 1) reasons.push("multiple-from");
  else if (addresses[0] !== pilot) reasons.push("from-mismatch");

  const header = Array.isArray(msg.authenticationResults) ? msg.authenticationResults[0] : msg.authenticationResults;
  const results = header ? parseAuthResults(header) : [];
  if (!results.some((r) => r.method === "dmarc" && r.result === "pass")) reasons.push("dmarc-not-pass");

  const pilotDomain = domainOf(pilot);
  const aligned = results.some((r) => {
    if (r.method !== "dkim" || r.result !== "pass") return false;
    const d = r.props.get("header.d");
    const i = r.props.get("header.i");
    const iDomain = i ? i.slice(i.lastIndexOf("@") + 1).replace(/^@/, "") : undefined;
    return d === pilotDomain || iDomain === pilotDomain;
  });
  if (!aligned) reasons.push("dkim-not-aligned");
  return { ok: reasons.length === 0, reasons };
}
