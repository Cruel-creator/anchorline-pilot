// The only module that constructs the Alpaca SDK client (FND-05).
// paper is a literal (never read from env); a middleware allow-lists hosts and,
// while writes are disabled, blocks every non-GET request before the network is
// touched. The single exemption is an account-configuration PATCH that can only
// tighten safety (margin 1x, no shorting).
import { Alpaca } from "@alpacahq/alpaca-trade-api";
import { getAlpacaEnv } from "@/lib/env";
import { ALLOWED_HOSTS, PaperGuardError, assertPaperOnly } from "./guard";

export class OrdersDisabledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrdersDisabledError";
  }
}

const CONFIG_PATH = "/v2/account/configurations";
const CONFIG_BLOCKED = "ORDERS_DISABLED: account configuration change blocked";

/** True only for a JSON body whose keys are a non-empty subset of the two tightening settings. */
function isTighteningConfigBody(body: unknown): boolean {
  if (typeof body !== "string") return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) return false;
  for (const [key, value] of entries) {
    if (key === "max_margin_multiplier") {
      if (value !== "1") return false;
    } else if (key === "no_shorting") {
      if (value !== true) return false;
    } else {
      return false;
    }
  }
  return true;
}

export function paperMiddleware(opts: { writesEnabled: boolean }) {
  return {
    async pre({ url, init }: { url: string; init: RequestInit }): Promise<void> {
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        throw new PaperGuardError("PAPER_GUARD: blocked host");
      }
      if (u.protocol !== "https:" || !ALLOWED_HOSTS.has(u.hostname)) {
        throw new PaperGuardError("PAPER_GUARD: blocked host");
      }
      if (opts.writesEnabled) return;
      const method = (init.method ?? "GET").toUpperCase();
      if (method === "GET") return;
      if (method === "PATCH" && u.pathname === CONFIG_PATH) {
        if (isTighteningConfigBody(init.body)) return;
        throw new OrdersDisabledError(CONFIG_BLOCKED);
      }
      throw new OrdersDisabledError("ORDERS_DISABLED: broker write blocked");
    },
  };
}

export function createAlpaca(opts: {
  keyId: string;
  secret: string;
  writesEnabled: boolean;
  fetchApi?: typeof fetch;
}) {
  return new Alpaca({
    keyId: opts.keyId,
    secret: opts.secret,
    paper: true, // literal: never read from configuration
    middleware: [paperMiddleware({ writesEnabled: opts.writesEnabled })],
    ...(opts.fetchApi ? { fetchApi: opts.fetchApi } : {}),
  });
}

export type AlpacaClient = ReturnType<typeof createAlpaca>;

let cached: AlpacaClient | undefined;

/** Cached read-only client. Re-asserts paper-only on first construction. */
export function getAlpaca(): AlpacaClient {
  if (cached) return cached;
  const env = getAlpacaEnv();
  assertPaperOnly(env);
  cached = createAlpaca({ keyId: env.ALPACA_KEY_ID, secret: env.ALPACA_SECRET_KEY, writesEnabled: false });
  return cached;
}

export function resetAlpacaCache(): void {
  cached = undefined;
}
