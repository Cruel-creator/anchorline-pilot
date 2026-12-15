// Alpaca spike (paper account only, through the guarded client).
//
//   npm run spike:alpaca                          read-only account and safety readback
//   npm run spike:alpaca -- --ensure-config       read-only check of margin multiplier 1 / no shorting
//   npm run alpaca:configure -- --apply           CHANGES account settings: PATCH margin 1 + no-shorting, then readback
//   npm run spike:alpaca -- --market-window       read-only clock check; exit 3 when not safely open
//
// Modes live in a registry so later plans add --place-order, --close-only and
// --news without restructuring. Output never includes keys, account number or id.
import { existsSync } from "node:fs";
import { ensureSafetyConfig, isSafetyConfigOk, readSafetyState } from "../src/lib/alpaca/account";
import { getAlpaca } from "../src/lib/alpaca/client";
import { safeErrorText } from "../src/lib/redact";

if (existsSync(".env.local")) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    console.log("note: .env.local could not be loaded");
  }
}

interface Mode {
  flag: string | null; // null = default mode
  run: (args: string[]) => Promise<number>;
}

const fmt = (v: unknown) => (v === undefined ? "unknown" : String(v));

async function readAccount(): Promise<number> {
  const s = await readSafetyState(getAlpaca());
  console.log(
    `account-status=${fmt(s.status)} multiplier=${fmt(s.multiplier)} maxMarginMultiplier=${fmt(
      s.maxMarginMultiplier,
    )} noShorting=${fmt(s.noShorting)} tradingBlocked=${fmt(s.tradingBlocked)}`,
  );
  console.log("PASS read-account");
  return 0;
}

async function ensureConfig(args: string[]): Promise<number> {
  const apply = args.includes("--apply");
  const alpaca = getAlpaca();
  if (!apply) {
    // Read-only: report the current settings and what applying would do.
    const s = await readSafetyState(alpaca);
    const marginOk = s.maxMarginMultiplier === "1";
    const shortOk = s.noShorting === true;
    console.log(`maxMarginMultiplier=${fmt(s.maxMarginMultiplier)} noShorting=${fmt(s.noShorting)} multiplier=${fmt(s.multiplier)}`);
    console.log(`${marginOk ? "PASS" : "FAIL"} margin-multiplier-1`);
    console.log(`${shortOk ? "PASS" : "FAIL"} no-shorting`);
    if (!isSafetyConfigOk(s)) {
      console.log("note: not applied (read-only). To change the paper account settings run: npm run alpaca:configure -- --apply");
      return 1;
    }
    return 0;
  }
  const { changed, state } = await ensureSafetyConfig(alpaca);
  console.log(`${state.maxMarginMultiplier === "1" ? "PASS" : "FAIL"} margin-multiplier-1`);
  console.log(`${state.noShorting === true ? "PASS" : "FAIL"} no-shorting`);
  console.log(`changed=${changed}`);
  return isSafetyConfigOk(state) ? 0 : 1;
}

function hhmm(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

async function marketWindow(): Promise<number> {
  const clock = await getAlpaca().trading.clock.legacyClock();
  if (!clock.isOpen) {
    const next = clock.nextOpen;
    console.log(`WAIT market-closed nextOpenEt=${hhmm(next, "America/New_York")} ET nextOpenIst=${hhmm(next, "Asia/Kolkata")} IST`);
    return 3;
  }
  const minutes = Math.floor((clock.nextClose.getTime() - clock.timestamp.getTime()) / 60000);
  if (minutes < 30) {
    console.log(`WAIT near-close minutesToClose=${minutes}`);
    return 3;
  }
  console.log(`PASS market-open minutesToClose=${minutes}`);
  return 0;
}

const MODES: Mode[] = [
  { flag: "--ensure-config", run: ensureConfig },
  { flag: "--market-window", run: marketWindow },
  { flag: null, run: readAccount },
];

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const mode = MODES.find((m) => m.flag !== null && args.includes(m.flag)) ?? MODES.find((m) => m.flag === null)!;
  try {
    process.exitCode = await mode.run(args);
  } catch (err) {
    console.log(`FAIL ${mode.flag?.replace(/^--/, "") ?? "read-account"} ${safeErrorText(err)}`);
    process.exitCode = 1;
  }
}

void main();
