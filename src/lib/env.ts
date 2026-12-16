import { z } from "zod";

// Single env contract. Each section is validated lazily at call time, so build
// and unit tests need no secrets. Errors list variable NAMES only (D-07).

export type EnvSource = Record<string, string | undefined>;

export class EnvError extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super(`Missing or invalid environment variables: ${missing.join(", ")}`);
    this.name = "EnvError";
    this.missing = missing;
  }
}

// `vercel env pull` writes this placeholder for Sensitive values it cannot download.
const VERCEL_PLACEHOLDER = "[SENSITIVE]";
const notPlaceholder = (v: string) => v.trim() !== VERCEL_PLACEHOLDER;
const placeholderMsg = { message: "is a vercel env pull placeholder, not a real value" };

const nonEmpty = z.string().min(1).refine(notPlaceholder, placeholderMsg);
const email = z.email();
// CRON_SECRET: Vercel rejects values with whitespace/newlines; refuse them here too.
const cronSecret = z
  .string()
  .min(16)
  .refine((v) => !/\s/.test(v), { message: "must not contain whitespace" })
  .refine(notPlaceholder, placeholderMsg);
const publicUrl = z
  .url()
  .refine(
    (v) => {
      try {
        const u = new URL(v);
        return u.protocol === "https:" && (u.pathname === "" || u.pathname === "/") && !u.search && !u.hash;
      } catch {
        return false;
      }
    },
    { message: "must be an https origin with no path" },
  );

const sections = {
  db: z.object({
    DATABASE_URL: nonEmpty,
    DATABASE_URL_UNPOOLED: nonEmpty.optional(),
  }),
  cron: z.object({ CRON_SECRET: cronSecret }),
  alpaca: z.object({
    ALPACA_KEY_ID: nonEmpty,
    ALPACA_SECRET_KEY: nonEmpty,
    ALPACA_BASE_URL: nonEmpty,
  }),
  gemini: z.object({
    GEMINI_API_KEY: nonEmpty,
    CLASSIFIER_MODEL: nonEmpty.default("gemini-3.5-flash-lite"),
    WRITER_MODEL: nonEmpty.default("gemini-4-hydrogen"),
  }),
  gmail: z.object({
    GOOGLE_CLIENT_ID: nonEmpty,
    GOOGLE_CLIENT_SECRET: nonEmpty,
    GMAIL_REFRESH_TOKEN: nonEmpty,
    BOT_EMAIL: email,
  }),
  mail: z.object({
    OWNER_CC_EMAIL: email,
    PILOT_SENDER_EMAIL: email,
  }),
  // Optional: when both are set, report mail goes through AgentMail instead of Gmail.
  agentmail: z.object({ AGENTMAIL_API_KEY: nonEmpty.optional(), AGENTMAIL_INBOX: nonEmpty.optional() }),
  public: z.object({ PUBLIC_BASE_URL: publicUrl }),
  // Optional: SEC EDGAR needs a contact address in the User-Agent. Without it SEC data is marked unavailable.
  sec: z.object({ SEC_CONTACT_EMAIL: email.optional() }),
  // Optional: Finnhub free earnings calendar for the pre-earnings block. Without it the news heuristic is used.
  finnhub: z.object({ FINNHUB_API_KEY: nonEmpty.optional() }),
} as const;

export type SectionName = keyof typeof sections;
export type DbEnv = z.infer<typeof sections.db>;
export type CronEnv = z.infer<typeof sections.cron>;
export type AlpacaEnv = z.infer<typeof sections.alpaca>;
export type GeminiEnv = z.infer<typeof sections.gemini>;
export type GmailEnv = z.infer<typeof sections.gmail>;
export type MailEnv = z.infer<typeof sections.mail>;
export type AgentMailEnv = z.infer<typeof sections.agentmail>;
export type PublicEnv = z.infer<typeof sections.public>;
export type SecEnv = z.infer<typeof sections.sec>;
export type FinnhubEnv = z.infer<typeof sections.finnhub>;

function parseSection<S extends SectionName>(name: S, source: EnvSource): z.infer<(typeof sections)[S]> {
  const schema = sections[name];
  // Parse only this section's own keys; empty strings count as absent.
  const input: Record<string, string | undefined> = {};
  for (const key of Object.keys(schema.shape)) {
    const v = source[key];
    input[key] = v === "" ? undefined : v;
  }
  const result = schema.safeParse(input);
  if (!result.success) {
    // Names only: built from issue paths, never from input values.
    const names = new Set<string>();
    for (const issue of result.error.issues) {
      names.add(String(issue.path[0] ?? name));
    }
    throw new EnvError([...names]);
  }
  return result.data as z.infer<(typeof sections)[S]>;
}

export const getDbEnv = (source: EnvSource = process.env): DbEnv => parseSection("db", source);
export const getCronEnv = (source: EnvSource = process.env): CronEnv => parseSection("cron", source);
export const getAlpacaEnv = (source: EnvSource = process.env): AlpacaEnv => parseSection("alpaca", source);
export const getGeminiEnv = (source: EnvSource = process.env): GeminiEnv => parseSection("gemini", source);
export const getGmailEnv = (source: EnvSource = process.env): GmailEnv => parseSection("gmail", source);
export const getMailEnv = (source: EnvSource = process.env): MailEnv => parseSection("mail", source);
export const getAgentMailEnv = (source: EnvSource = process.env): AgentMailEnv => parseSection("agentmail", source);
export const getSecEnv = (source: EnvSource = process.env): SecEnv => parseSection("sec", source);
export const getFinnhubEnv = (source: EnvSource = process.env): FinnhubEnv => parseSection("finnhub", source);
export const getPublicEnv = (source: EnvSource = process.env): PublicEnv => parseSection("public", source);

export type VarState = "present" | "missing" | "invalid";
export interface VarReport {
  name: string;
  state: VarState;
}

const ALIASES: Record<string, SectionName[]> = {
  core: ["db", "cron", "alpaca", "gemini", "mail", "public"],
  all: ["db", "cron", "alpaca", "gemini", "mail", "public", "gmail", "sec", "finnhub"],
};

export const SECTION_NAMES: string[] = [...Object.keys(sections), ...Object.keys(ALIASES)];

/** Names-only presence report for a section or alias ("core", "all"). Never returns values. */
export function checkEnvSection(section: string, source: EnvSource = process.env): VarReport[] {
  const names = ALIASES[section] ?? (section in sections ? [section as SectionName] : null);
  if (!names) throw new Error(`Unknown env section: ${section}`);
  const out: VarReport[] = [];
  for (const sectionName of names) {
    const schema = sections[sectionName];
    for (const key of Object.keys(schema.shape)) {
      const raw = source[key];
      if (raw === undefined || raw === "") {
        // Optional variables and defaulted variables are fine when absent.
        const field = (schema.shape as Record<string, z.ZodType>)[key];
        out.push({ name: key, state: field.safeParse(undefined).success ? "present" : "missing" });
        continue;
      }
      const field = (schema.shape as Record<string, z.ZodType>)[key];
      out.push({ name: key, state: field.safeParse(raw).success ? "present" : "invalid" });
    }
  }
  return out;
}
