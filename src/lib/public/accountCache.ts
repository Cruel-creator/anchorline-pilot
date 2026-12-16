import { systemClock, type Clock } from "@/lib/clock";
import { createAlpacaBroker } from "@/lib/trading/broker";
import { createBrokerAccountReader, type AccountReader, type AccountSnapshot } from "@/lib/public/account";

// Cached read-only account reader (D-18). Anonymous page views must not exhaust Alpaca rate limits: one value per
// instance, 60 seconds fresh, concurrent callers share one fetch, and a good value is served stale for up to 15
// minutes when the broker errors. Read calls only.

export interface CacheOpts {
  ttlMs?: number;
  maxStaleMs?: number;
  clock?: Clock;
}

export function createCachedAccountReader(inner: AccountReader, opts: CacheOpts = {}): AccountReader {
  const ttlMs = opts.ttlMs ?? 60_000;
  const maxStaleMs = opts.maxStaleMs ?? 900_000;
  const clock = opts.clock ?? systemClock;
  let value: { snap: AccountSnapshot; at: number } | null = null;
  let inflight: Promise<AccountSnapshot> | null = null;

  return {
    async getAccountSnapshot() {
      const now = clock.now().getTime();
      if (value && now - value.at < ttlMs) return value.snap;
      if (inflight) return inflight;
      inflight = (async () => {
        try {
          const snap = await inner.getAccountSnapshot();
          value = { snap, at: clock.now().getTime() };
          return snap;
        } catch (err) {
          if (value && clock.now().getTime() - value.at < maxStaleMs) return value.snap;
          throw err;
        } finally {
          inflight = null;
        }
      })();
      return inflight;
    },
  };
}

let shared: AccountReader | null = null;

/** The process-wide cached reader over a read-only Alpaca broker. Built lazily so a missing key never breaks a build. */
export function getPublicAccountReader(): AccountReader {
  if (!shared) {
    shared = createCachedAccountReader({
      async getAccountSnapshot() {
        return createBrokerAccountReader(createAlpacaBroker({ writesAllowed: false })).getAccountSnapshot();
      },
    });
  }
  return shared;
}

/** The account snapshot, or null when the broker is unreachable or unconfigured. Never throws. */
export async function readAccountSafely(reader: AccountReader = getPublicAccountReader()): Promise<AccountSnapshot | null> {
  try {
    const snap = await Promise.race([
      reader.getAccountSnapshot(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("ACCOUNT_TIMEOUT")), 8000)),
    ]);
    return snap;
  } catch {
    return null;
  }
}
