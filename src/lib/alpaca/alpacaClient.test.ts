import { describe, expect, it } from "vitest";
import { createAlpaca } from "./client";
import { ensureSafetyConfig, isSafetyConfigOk, readSafetyState } from "./account";

const PK = "P" + "K" + "FAKETESTKEY0000000000";
const SECRET = "fake" + "-secret-" + "value-0123456789";

interface StubState {
  maxMarginMultiplier: string;
  noShorting: boolean;
  /** When true the PATCH is accepted but not applied (readback unchanged). */
  ignorePatch?: boolean;
}

function stub(state: StubState) {
  const calls: Array<{ method: string; path: string }> = [];
  const json = (b: unknown) =>
    new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  const fetchApi = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, path: u.pathname });
    if (u.pathname === "/v2/account") {
      return json({
        status: "ACTIVE",
        multiplier: state.maxMarginMultiplier,
        cash: "100000.5",
        equity: "100000.5",
        buying_power: "100000.5",
        shorting_enabled: !state.noShorting,
        trading_blocked: false,
      });
    }
    if (u.pathname === "/v2/account/configurations") {
      if (method === "PATCH" && !state.ignorePatch) {
        const body = JSON.parse(String(init?.body)) as { max_margin_multiplier?: string; no_shorting?: boolean };
        if (body.max_margin_multiplier !== undefined) state.maxMarginMultiplier = body.max_margin_multiplier;
        if (body.no_shorting !== undefined) state.noShorting = body.no_shorting;
      }
      return json({ max_margin_multiplier: state.maxMarginMultiplier, no_shorting: state.noShorting });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const alpaca = createAlpaca({ keyId: PK, secret: SECRET, writesEnabled: false, fetchApi });
  return { alpaca, calls };
}

const patches = (calls: Array<{ method: string; path: string }>) => calls.filter((c) => c.method === "PATCH");

describe("account safety", () => {
  it("readSafetyState maps account and config with money kept as strings", async () => {
    const { alpaca } = stub({ maxMarginMultiplier: "2", noShorting: false });
    const s = await readSafetyState(alpaca);
    expect(s).toEqual({
      multiplier: "2",
      maxMarginMultiplier: "2",
      noShorting: false,
      shortingEnabled: true,
      cash: "100000.5",
      equity: "100000.5",
      buyingPower: "100000.5",
      status: "ACTIVE",
      tradingBlocked: false,
    });
    expect(typeof s.cash).toBe("string");
  });

  it("isSafetyConfigOk is true only for margin 1 and no-shorting", () => {
    expect(isSafetyConfigOk({ maxMarginMultiplier: "1", noShorting: true })).toBe(true);
    expect(isSafetyConfigOk({ maxMarginMultiplier: "2", noShorting: true })).toBe(false);
    expect(isSafetyConfigOk({ maxMarginMultiplier: "1", noShorting: false })).toBe(false);
    expect(isSafetyConfigOk({ maxMarginMultiplier: undefined, noShorting: true })).toBe(false);
    expect(isSafetyConfigOk({ maxMarginMultiplier: "1", noShorting: undefined })).toBe(false);
  });

  it("ensureSafetyConfig sends exactly one PATCH when the config differs", async () => {
    const { alpaca, calls } = stub({ maxMarginMultiplier: "4", noShorting: false });
    const r = await ensureSafetyConfig(alpaca);
    expect(r.changed).toBe(true);
    expect(isSafetyConfigOk(r.state)).toBe(true);
    expect(patches(calls)).toEqual([{ method: "PATCH", path: "/v2/account/configurations" }]);
  });

  it("ensureSafetyConfig sends no PATCH when the config already matches", async () => {
    const { alpaca, calls } = stub({ maxMarginMultiplier: "1", noShorting: true });
    const r = await ensureSafetyConfig(alpaca);
    expect(r.changed).toBe(false);
    expect(patches(calls)).toHaveLength(0);
  });

  it("ensureSafetyConfig throws SAFETY_CONFIG_NOT_APPLIED when the readback still differs", async () => {
    const { alpaca, calls } = stub({ maxMarginMultiplier: "2", noShorting: false, ignorePatch: true });
    await expect(ensureSafetyConfig(alpaca)).rejects.toThrow("SAFETY_CONFIG_NOT_APPLIED");
    expect(patches(calls)).toHaveLength(1);
  });

  it("never requests /v2/orders or /v2/positions", async () => {
    const { alpaca, calls } = stub({ maxMarginMultiplier: "2", noShorting: false });
    await ensureSafetyConfig(alpaca);
    await readSafetyState(alpaca);
    expect(calls.filter((c) => /^\/v2\/(orders|positions)/.test(c.path))).toEqual([]);
  });
});
