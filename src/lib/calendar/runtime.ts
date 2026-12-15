import { createAlpaca } from "@/lib/alpaca/client";
import { assertPaperOnly } from "@/lib/alpaca/guard";
import { getAlpacaEnv } from "@/lib/env";
import { systemClock, type Clock } from "@/lib/clock";

// Trading runtime (FND-06): the injectable clock plus a guarded Alpaca client. ordersEnabled defaults
// to false, so every order and position write is blocked before the network is touched. Phase 1 code
// never passes ordersEnabled true outside the spike script (plan 01-14).
export type TradingRuntime = {
  clock: Clock;
  ordersEnabled: boolean;
  alpaca: ReturnType<typeof createAlpaca>;
};

export function createTradingRuntime(
  opts: {
    clock?: Clock;
    ordersEnabled?: boolean;
    /** Test seam: explicit credentials and fetch, skipping the environment. */
    alpacaOptions?: { keyId: string; secret: string; fetchApi?: typeof fetch };
  } = {},
): TradingRuntime {
  const clock = opts.clock ?? systemClock;
  const ordersEnabled = opts.ordersEnabled ?? false;
  let creds: { keyId: string; secret: string; fetchApi?: typeof fetch };
  if (opts.alpacaOptions) {
    creds = opts.alpacaOptions;
  } else {
    const env = getAlpacaEnv();
    assertPaperOnly(env);
    creds = { keyId: env.ALPACA_KEY_ID, secret: env.ALPACA_SECRET_KEY };
  }
  const alpaca = createAlpaca({ ...creds, writesEnabled: ordersEnabled });
  return { clock, ordersEnabled, alpaca };
}
