// USER-RUN ONLY. Agents (including Claude) must not run this script: it mints a long-lived Gmail
// refresh token and writes it to .env.local, and anything it printed would enter an agent transcript (D-07).
//
//   npm run gmail:auth
//
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.local (Desktop app OAuth client).
// Loopback redirect on 127.0.0.1 with PKCE S256 and a random state. Requests exactly the gmail.send and
// gmail.readonly scopes and refuses to save a token whose granted scopes differ. Publish the consent
// screen (Internal, or External "In production") BEFORE running this: a Testing-mode token dies in 7 days.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { upsertEnvLine } from "../src/lib/gmail/envFile";
import { GMAIL_SCOPES } from "../src/lib/gmail/client";

const ENV_PATH = ".env.local";
const TIMEOUT_MS = 5 * 60 * 1000;

function failWith(name: string, detail = ""): never {
  console.log(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
  process.exit(1);
}

function openBrowser(url: string): void {
  try {
    if (process.platform === "win32") spawn("rundll32", ["url.dll,FileProtocolHandler", url], { stdio: "ignore", detached: true }).unref();
    else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref();
  } catch {
    // The URL is printed too; opening is best effort.
  }
}

async function main(): Promise<void> {
  if (!existsSync(ENV_PATH)) failWith("env-file", `${ENV_PATH} not found`);
  try {
    process.loadEnvFile(ENV_PATH);
  } catch {
    failWith("env-file", `${ENV_PATH} could not be loaded`);
  }
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) failWith("env", "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in .env.local");

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}`;

  const client = new OAuth2Client({ clientId, clientSecret, redirectUri });
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const state = randomBytes(24).toString("hex");
  const authUrl = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [...GMAIL_SCOPES],
    state,
    code_challenge: codeChallenge,
    code_challenge_method: CodeChallengeMethod.S256,
  });

  console.log("Open this URL and approve access as the bot mailbox account:");
  console.log(authUrl);
  openBrowser(authUrl);

  const code = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout waiting for the consent redirect")), TIMEOUT_MS);
    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", redirectUri);
      if (url.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get("error");
      const gotState = url.searchParams.get("state");
      const gotCode = url.searchParams.get("code");
      res.writeHead(200, { "content-type": "text/plain" });
      if (error) {
        res.end("Authorisation failed. You can close this tab and read the terminal.");
        clearTimeout(timer);
        reject(new Error(`consent-error:${error.replace(/[^a-z0-9_-]/gi, "").slice(0, 60)}`));
      } else if (gotState !== state || !gotCode) {
        res.end("Invalid request.");
        clearTimeout(timer);
        reject(new Error("state-mismatch"));
      } else {
        res.end("Done. You can close this tab and return to the terminal.");
        clearTimeout(timer);
        resolve(gotCode);
      }
    });
  }).finally(() => server.close());

  const { tokens } = await client.getToken({ code, codeVerifier });
  if (!tokens.refresh_token) failWith("refresh-token", "Google returned no refresh token (revoke the app's access in your Google account and retry)");
  const granted = new Set((tokens.scope ?? "").split(/\s+/).filter(Boolean));
  const wanted = new Set<string>(GMAIL_SCOPES);
  const exact = granted.size === wanted.size && [...wanted].every((s) => granted.has(s));
  if (!exact) failWith("scopes", "granted scopes differ from gmail.send + gmail.readonly; nothing was saved");

  const before = readFileSync(ENV_PATH, "utf8");
  const tmp = `${ENV_PATH}.tmp`;
  writeFileSync(tmp, upsertEnvLine(before, "GMAIL_REFRESH_TOKEN", tokens.refresh_token), { mode: 0o600 });
  renameSync(tmp, ENV_PATH);
  console.log("Saved GMAIL_REFRESH_TOKEN to .env.local (value not shown)");
  console.log("Next: add the same value to Vercel with `vercel env add GMAIL_REFRESH_TOKEN production --sensitive` and paste at the prompt.");
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "unknown";
  // Reason codes only: a Google error body could echo request parameters.
  failWith("gmail-auth", message.startsWith("consent-error:") || message === "state-mismatch" || message.startsWith("timeout") ? message : "token exchange failed");
});
