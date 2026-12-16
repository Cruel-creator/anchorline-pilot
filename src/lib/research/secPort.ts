import { eq } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { secCache } from "@/db/tables";
import { safeErrorText } from "@/lib/redact";
import { summariseCompanyFacts, type CompanyFacts, type SecSummary } from "./secFacts";

// SEC EDGAR access (spec 12.1, 12.6). Rules: a descriptive User-Agent with a contact address read from
// SEC_CONTACT_EMAIL (never hard-coded; without it nothing is fetched), at most 10 requests a second, ticker to CIK
// from company_tickers.json, and a 24 hour cache per key in the database. Any failure degrades to "unavailable".

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert">;

export type SecResult = { status: "ok"; summary: SecSummary; cached: boolean } | { status: "unavailable"; reason: string };
export interface SecPort {
  getSummary(symbol: string): Promise<SecResult>;
}

const TTL_MS = 24 * 3_600_000;
const MIN_GAP_MS = 110; // < 10 requests per second
const TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const facts = (cik: string) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik.padStart(10, "0")}.json`;

export interface SecDeps {
  db: Db;
  /** SEC_CONTACT_EMAIL. Missing means SEC data is unavailable and no request is made. */
  email: string | undefined;
  now: () => Date;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function createSecPort(deps: SecDeps): SecPort {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastAt = 0;

  async function get(url: string): Promise<Response> {
    const wait = lastAt + MIN_GAP_MS - Date.now();
    lastAt = Math.max(Date.now(), lastAt + MIN_GAP_MS);
    if (wait > 0) await sleep(wait);
    return doFetch(url, {
      headers: { "User-Agent": `AnchorlinePilot/1.0 (${deps.email})`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  }

  async function cached<T>(key: string): Promise<T | null> {
    const [row] = await deps.db.select().from(secCache).where(eq(secCache.key, key)).limit(1);
    if (!row || deps.now().getTime() - row.fetchedAt.getTime() > TTL_MS) return null;
    return row.payload as T;
  }
  async function store(key: string, payload: unknown): Promise<void> {
    const at = deps.now();
    await deps.db.insert(secCache).values({ key, payload: payload as never, fetchedAt: at }).onConflictDoUpdate({
      target: secCache.key,
      set: { payload: payload as never, fetchedAt: at },
    });
  }

  async function tickerMap(): Promise<Record<string, number>> {
    const hit = await cached<Record<string, number>>("tickers");
    if (hit) return hit;
    const res = await get(TICKERS_URL);
    if (!res.ok) throw new Error(`SEC tickers HTTP ${res.status}`);
    const raw = (await res.json()) as Record<string, { cik_str: number; ticker: string }>;
    const map: Record<string, number> = {};
    for (const v of Object.values(raw)) map[String(v.ticker).toUpperCase()] = Number(v.cik_str);
    await store("tickers", map);
    return map;
  }

  return {
    async getSummary(symbol) {
      if (!deps.email) return { status: "unavailable", reason: "no_sec_contact_email" };
      try {
        const cik = (await tickerMap())[symbol.toUpperCase().replace(/\./g, "-")] ?? (await tickerMap())[symbol.toUpperCase()];
        if (!cik) return { status: "unavailable", reason: "no_cik_for_ticker" };
        const key = `cik:${cik}`;
        const hit = await cached<SecSummary>(key);
        if (hit) return { status: "ok", summary: hit, cached: true };
        const res = await get(facts(String(cik)));
        if (res.status === 404) return { status: "unavailable", reason: "no_company_facts" };
        if (!res.ok) return { status: "unavailable", reason: `sec_http_${res.status}` };
        const summary = summariseCompanyFacts(String(cik), (await res.json()) as CompanyFacts);
        await store(key, summary);
        return { status: "ok", summary, cached: false };
      } catch (err) {
        return { status: "unavailable", reason: `sec_error: ${safeErrorText(err).slice(0, 100)}` };
      }
    },
  };
}
