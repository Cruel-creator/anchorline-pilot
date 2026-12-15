import type { getDb } from "@/db/client";
import { accessChecks } from "@/db/schema/ops";
import { redactSecrets } from "@/lib/redact";

// Go/no-go evidence writer (D-13, D-07). Spike scripts call recordAccessCheck so that
// access_checks.details can never hold a secret-shaped key, a nested object or an unredacted string.

/** Display order of the public Access checks panel. */
export const ACCESS_KINDS = ["alpaca", "alpaca-news", "gmail", "gemini", "schedules"] as const;
export type AccessKind = (typeof ACCESS_KINDS)[number];
export type AccessVerdict = "go" | "no-go" | "partial";

type Scalar = string | number | boolean | null;
export type AccessDetails = Record<string, Scalar | Scalar[]>;

const MAX_STRING_CHARS = 300;
const MAX_ARRAY_ITEMS = 50;
const UNSAFE_KEY = /secret|token|key|password|authorization|cookie/i;

function cleanScalar(value: unknown, where: string): Scalar {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`unsafe access detail value: ${where} is not finite`);
    return value;
  }
  if (typeof value === "string") return redactSecrets(value).slice(0, MAX_STRING_CHARS);
  throw new Error(`unsafe access detail value: ${where} is not a flat value`);
}

/** Flat object of strings, numbers, booleans, null (or arrays of those, max 50). Throws on anything else. */
export function sanitizeDetails(details: Record<string, unknown>): AccessDetails {
  const out: AccessDetails = {};
  for (const [key, value] of Object.entries(details)) {
    if (UNSAFE_KEY.test(key)) throw new Error(`unsafe access detail key: ${key}`);
    if (Array.isArray(value)) {
      if (value.length > MAX_ARRAY_ITEMS) throw new Error(`unsafe access detail value: ${key} has more than ${MAX_ARRAY_ITEMS} items`);
      out[key] = value.map((item, i) => cleanScalar(item, `${key}[${i}]`));
    } else {
      out[key] = cleanScalar(value, key);
    }
  }
  return out;
}

type Db = Pick<ReturnType<typeof getDb>, "insert">;

/** Inserts one sanitised access_checks row and returns its id. */
export async function recordAccessCheck(
  db: Db,
  input: { kind: AccessKind; verdict: AccessVerdict; details?: Record<string, unknown> },
): Promise<string> {
  const details = sanitizeDetails(input.details ?? {});
  const rows = await db
    .insert(accessChecks)
    .values({ kind: input.kind, verdict: input.verdict, details })
    .returning({ id: accessChecks.id });
  return rows[0].id;
}
