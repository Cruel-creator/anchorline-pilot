// Account safety readback and tightening-only configuration (D-09, FND-05).
// Money stays as strings (decimal arithmetic is done elsewhere with decimal.js).
// Nothing here touches /v2/orders or /v2/positions.
import type { AlpacaClient } from "./client";

export interface SafetyState {
  /** account.multiplier: buying power multiplier the account currently runs at. */
  multiplier: string | undefined;
  /** configurations.max_margin_multiplier: the user-set ceiling. */
  maxMarginMultiplier: string | undefined;
  noShorting: boolean | undefined;
  shortingEnabled: boolean | undefined;
  cash: string | undefined;
  equity: string | undefined;
  buyingPower: string | undefined;
  status: string | undefined;
  tradingBlocked: boolean | undefined;
}

export async function readSafetyState(alpaca: AlpacaClient): Promise<SafetyState> {
  const [account, config] = await Promise.all([
    alpaca.trading.account.getAccount(),
    alpaca.trading.accountConfigurations.getAccountConfig(),
  ]);
  return {
    multiplier: account.multiplier,
    maxMarginMultiplier: config.maxMarginMultiplier,
    noShorting: config.noShorting,
    shortingEnabled: account.shortingEnabled,
    cash: account.cash,
    equity: account.equity,
    buyingPower: account.buyingPower,
    status: account.status === undefined ? undefined : String(account.status),
    tradingBlocked: account.tradingBlocked,
  };
}

export function isSafetyConfigOk(state: Pick<SafetyState, "maxMarginMultiplier" | "noShorting">): boolean {
  return state.maxMarginMultiplier === "1" && state.noShorting === true;
}

/** Sends at most one PATCH (only when the current config differs), then reads back. */
export async function ensureSafetyConfig(alpaca: AlpacaClient): Promise<{ changed: boolean; state: SafetyState }> {
  const before = await readSafetyState(alpaca);
  if (isSafetyConfigOk(before)) return { changed: false, state: before };
  await alpaca.trading.accountConfigurations.patchAccountConfig({
    accountConfigurations: { maxMarginMultiplier: "1", noShorting: true },
  });
  const after = await readSafetyState(alpaca);
  if (!isSafetyConfigOk(after)) throw new Error("SAFETY_CONFIG_NOT_APPLIED");
  return { changed: true, state: after };
}
