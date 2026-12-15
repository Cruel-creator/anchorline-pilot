// Gmail spike (D-01 to D-04). Prints PASS/FAIL names and counts only: never the token, the client
// secret, message bodies or email addresses (addresses are referred to by variable name).
//
//   npm run spike:gmail -- --dry-run                       offline: recipient guard and query checks (no Google calls)
//   npm run spike:gmail -- --path mesa|bot                 live: refresh, profile, send to OWNER_CC_EMAIL, read own message, list pilot query
//   npm run spike:gmail -- --refresh-only --minted YYYY-MM-DD   token refresh + profile only (the day-8 check)
//
// Optional live details recorded in access_checks: --audience internal|external, --status internal|in-production.
import { existsSync } from "node:fs";
import { closeDb, getDb } from "../src/db/client";
import { recordAccessCheck } from "../src/lib/access/record";
import { getGmailEnv, getMailEnv } from "../src/lib/env";
import {
  GMAIL_SCOPES,
  getGmail,
  getMessageMetadata,
  getProfileEmail,
  listPilotMessages,
  sendRaw,
} from "../src/lib/gmail/client";
import { assertPhase1Recipients, buildRawMessage } from "../src/lib/gmail/mime";
import { isFromPilotSender, pilotQuery } from "../src/lib/gmail/sender";
import { safeErrorText } from "../src/lib/redact";

if (existsSync(".env.local")) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.log("note: .env.local could not be loaded");
  }
}

let failures = 0;
function pass(name: string, detail = "") {
  console.log(`PASS ${name}${detail ? ` ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  failures += 1;
  console.log(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function blocked(fn: () => void): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    return err instanceof Error && err.message === "PHASE1_RECIPIENT_BLOCKED";
  }
}

async function dryRun(): Promise<number> {
  const mail = getMailEnv();
  const opts = { ownerCc: mail.OWNER_CC_EMAIL, pilotSender: mail.PILOT_SENDER_EMAIL };
  await buildRawMessage({ from: "bot@example.invalid", to: mail.OWNER_CC_EMAIL, subject: "Anchorline pilot: dry run", text: "dry run" });
  if (!blocked(() => assertPhase1Recipients([mail.OWNER_CC_EMAIL], opts))) pass("recipient-guard", "OWNER_CC_EMAIL allowed");
  else fail("recipient-guard", "OWNER_CC_EMAIL was blocked");
  if (blocked(() => assertPhase1Recipients([mail.PILOT_SENDER_EMAIL], opts))) pass("pilot-sender-blocked", "PILOT_SENDER_EMAIL blocked");
  else fail("pilot-sender-blocked", "PILOT_SENDER_EMAIL was allowed");
  if (blocked(() => assertPhase1Recipients([mail.OWNER_CC_EMAIL, mail.PILOT_SENDER_EMAIL], opts))) pass("mixed-recipients-blocked");
  else fail("mixed-recipients-blocked");
  const q = pilotQuery(mail.PILOT_SENDER_EMAIL);
  if (q.startsWith("label:anchorline from:") && q.endsWith(mail.PILOT_SENDER_EMAIL.toLowerCase())) pass("pilot-query", "label:anchorline from:<PILOT_SENDER_EMAIL>");
  else fail("pilot-query");
  console.log(`scopes=${GMAIL_SCOPES.length} (gmail.send, gmail.readonly)`);
  return failures === 0 ? 0 : 1;
}

async function liveRun(args: string[], refreshOnly: boolean): Promise<number> {
  const path = argValue(args, "--path");
  if (!refreshOnly && path !== "mesa" && path !== "bot") {
    fail("args", "--path mesa|bot is required (the path recorded in D-01)");
    return 2;
  }
  const env = getGmailEnv();
  const mail = getMailEnv();
  const g = getGmail();

  let tokenOk = false;
  try {
    const token = await g.auth.getAccessToken();
    tokenOk = typeof token.token === "string" && token.token.length > 0;
  } catch (err) {
    console.log(`reason=${safeErrorText(err).slice(0, 160)}`);
  }
  if (tokenOk) pass("token-refresh");
  else fail("token-refresh");

  let profileOk = false;
  if (tokenOk) {
    const profile = await getProfileEmail(g);
    profileOk = profile.toLowerCase() === env.BOT_EMAIL.toLowerCase();
    if (profileOk) pass("profile-matches-bot");
    else fail("profile-matches-bot", "getProfile address differs from BOT_EMAIL");
  }

  const db = getDb();
  if (refreshOnly) {
    const minted = argValue(args, "--minted");
    const ageDays = minted ? Math.floor((Date.now() - Date.parse(`${minted}T00:00:00Z`)) / 86_400_000) : null;
    await recordAccessCheck(db, {
      kind: "gmail",
      verdict: tokenOk && profileOk ? "go" : "no-go",
      details: { check: "refresh-only", tokenAgeDays: ageDays },
    });
    console.log(`tokenAgeDays=${ageDays === null ? "unknown" : ageDays}${ageDays !== null && ageDays < 8 ? " (run again on or after day 8)" : ""}`);
    return failures === 0 ? 0 : 1;
  }

  let sent = false;
  let readOwn = false;
  let pilotListed = false;
  let pilotVerified = 0;
  let pilotRejected = 0;
  if (tokenOk && profileOk) {
    const subject = `Anchorline pilot: Gmail access check ${new Date().toISOString()}`;
    const recipients = [mail.OWNER_CC_EMAIL];
    assertPhase1Recipients(recipients, { ownerCc: mail.OWNER_CC_EMAIL, pilotSender: mail.PILOT_SENDER_EMAIL });
    const raw = await buildRawMessage({
      from: env.BOT_EMAIL,
      to: mail.OWNER_CC_EMAIL,
      subject,
      text: "This is the Phase 1 Gmail access check for the Anchorline pilot.\nNo action needed.",
    });
    const id = await sendRaw(g, raw);
    sent = true;
    pass("send");
    const meta = await getMessageMetadata(g, id);
    readOwn = meta.subject === subject;
    if (readOwn) pass("read-own-message");
    else fail("read-own-message", "subject did not match");

    const ids = await listPilotMessages(g, pilotQuery(mail.PILOT_SENDER_EMAIL));
    pilotListed = true;
    pass("list-pilot-query", `count=${ids.length}`);
    const reasonCounts = new Map<string, number>();
    for (const mid of ids) {
      const m = await getMessageMetadata(g, mid);
      const verdict = isFromPilotSender({ from: m.from, authenticationResults: m.authenticationResults }, mail.PILOT_SENDER_EMAIL);
      if (verdict.ok) pilotVerified += 1;
      else {
        pilotRejected += 1;
        for (const r of verdict.reasons) reasonCounts.set(r, (reasonCounts.get(r) ?? 0) + 1);
      }
    }
    console.log(`verified=${pilotVerified} rejected=${pilotRejected}${[...reasonCounts].map(([r, n]) => ` ${r}=${n}`).join("")}`);
  }

  const verdict = failures === 0 && tokenOk && profileOk && sent && readOwn && pilotListed ? "go" : "no-go";
  await recordAccessCheck(db, {
    kind: "gmail",
    verdict,
    details: {
      path: path ?? "unknown",
      audience: argValue(args, "--audience") ?? "unrecorded",
      publishingStatus: argValue(args, "--status") ?? "unrecorded",
      scopesOk: true,
      sent,
      readOwn,
      pilotListed,
      pilotVerified,
    },
  });
  console.log(`gmail-verdict=${verdict} path=${path}`);
  return failures === 0 ? 0 : 1;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes("--dry-run")) return dryRun();
  return liveRun(args, args.includes("--refresh-only"));
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.log(`FAIL spike-gmail ${safeErrorText(err)}`);
    await closeDb().catch(() => undefined);
    process.exit(1);
  });
