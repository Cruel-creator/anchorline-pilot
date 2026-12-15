// The only module that imports the Google API packages (FND-01, D-04). OAuth refresh-token client
// with exactly two scopes: send and read-only.
import { gmail as createGmail, type gmail_v1 } from "@googleapis/gmail";
import { OAuth2Client } from "google-auth-library";
import { getGmailEnv } from "@/lib/env";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
] as const;

export interface GmailHandle {
  gmail: gmail_v1.Gmail;
  auth: OAuth2Client;
}

/** Builds the Gmail client from the refresh token in the environment (auto-refreshes access tokens). */
export function getGmail(): GmailHandle {
  const env = getGmailEnv();
  const auth = new OAuth2Client({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET });
  auth.setCredentials({ refresh_token: env.GMAIL_REFRESH_TOKEN });
  return { gmail: createGmail({ version: "v1", auth }), auth };
}

/** Sends a base64url RFC 822 message and returns the Gmail message id. */
export async function sendRaw(g: Pick<GmailHandle, "gmail">, raw: string): Promise<string> {
  const res = await g.gmail.users.messages.send({ userId: "me", requestBody: { raw } });
  const id = res.data.id;
  if (!id) throw new Error("GMAIL_SEND_NO_ID");
  return id;
}

export interface MessageMetadata {
  id: string;
  threadId: string | null;
  labelIds: string[];
  subject: string | undefined;
  from: string | undefined;
  messageId: string | undefined;
  /** First Authentication-Results header: the one the receiving Gmail server prepends. */
  authenticationResults: string | undefined;
}

const METADATA_HEADERS = ["From", "Subject", "Message-ID", "Authentication-Results"];

export async function getMessageMetadata(g: Pick<GmailHandle, "gmail">, id: string): Promise<MessageMetadata> {
  const res = await g.gmail.users.messages.get({ userId: "me", id, format: "metadata", metadataHeaders: METADATA_HEADERS });
  const headers = res.data.payload?.headers ?? [];
  const first = (name: string) => headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? undefined;
  return {
    id,
    threadId: res.data.threadId ?? null,
    labelIds: res.data.labelIds ?? [],
    subject: first("Subject"),
    from: first("From"),
    messageId: first("Message-ID"),
    authenticationResults: first("Authentication-Results"),
  };
}

/** Message ids matching a mailbox query (the bot only ever passes pilotQuery output). */
export async function listPilotMessages(g: Pick<GmailHandle, "gmail">, query: string, max = 5): Promise<string[]> {
  const res = await g.gmail.users.messages.list({ userId: "me", q: query, maxResults: max });
  return (res.data.messages ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
}

export async function getProfileEmail(g: Pick<GmailHandle, "gmail">): Promise<string> {
  const res = await g.gmail.users.getProfile({ userId: "me" });
  const email = res.data.emailAddress;
  if (!email) throw new Error("GMAIL_PROFILE_NO_EMAIL");
  return email;
}
