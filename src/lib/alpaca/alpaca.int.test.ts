import { describe, expect, it } from "vitest";
import { getAlpaca } from "./client";

// Real paper account, read-only. Never prints values.
describe("alpaca paper account (read-only)", () => {
  it("reads the account through the guarded client", async () => {
    const account = await getAlpaca().trading.account.getAccount();
    expect(typeof account.status).toBe("string");
    expect(typeof account.cash).toBe("string");
    expect(Number.isFinite(Number(account.cash))).toBe(true);
  });

  it("reads the market clock", async () => {
    const clock = await getAlpaca().trading.clock.legacyClock();
    expect(typeof clock.isOpen).toBe("boolean");
  });
});
