// Secret redaction for any text that is stored or printed (D-07).
// Two passes: (1) exact values of known secret env vars, (2) secret-shaped strings.

export const SECRET_ENV_NAMES = [
  "CRON_SECRET",
  "ALPACA_KEY_ID",
  "ALPACA_SECRET_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "PGPASSWORD",
] as const;

const MIN_SECRET_LENGTH = 8;
const MAX_ERROR_CHARS = 500;

// Mirrors CONTENT_RULES in scripts/check-hygiene.mjs (that script runs on import
// and cannot be imported here). Keep the two lists in sync.
const SHAPE_RULES: { id: string; re: RegExp }[] = [
  { id: "google-api-key", re: /AIza[0-9A-Za-z_-]{35}/g },
  { id: "google-oauth-client-secret", re: /GOCSPX-[A-Za-z0-9_-]{20,}/g },
  { id: "google-refresh-token", re: /1\/\/0[A-Za-z0-9_-]{20,}/g },
  { id: "private-key-block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { id: "postgres-url-with-password", re: /postgres(?:ql)?:\/\/[^\s:@/]+:[^\s@/]+@/g },
  { id: "alpaca-key-id", re: /\b[PA]K[A-Z0-9]{16,}\b/g },
];

type Source = Record<string, string | undefined>;

export function redactSecrets(text: string, source: Source = process.env): string {
  let out = text;
  // Longest values first so a value that contains another is replaced whole.
  const entries = SECRET_ENV_NAMES.map((name) => ({ name, value: source[name] }))
    .filter((e): e is { name: (typeof SECRET_ENV_NAMES)[number]; value: string } =>
      typeof e.value === "string" && e.value.length >= MIN_SECRET_LENGTH,
    )
    .sort((a, b) => b.value.length - a.value.length);
  for (const { name, value } of entries) {
    out = out.split(value).join(`[redacted:${name}]`);
  }
  for (const rule of SHAPE_RULES) {
    out = out.replace(rule.re, `[redacted:${rule.id}]`);
  }
  return out;
}

export function safeErrorText(err: unknown, source: Source = process.env): string {
  const name = err instanceof Error ? err.name : "Error";
  const message = err instanceof Error ? err.message : String(err);
  return redactSecrets(`${name}: ${message}`, source).slice(0, MAX_ERROR_CHARS);
}
