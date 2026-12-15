import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALLOWED_HOSTS, PAPER_HOST, PaperGuardError, assertPaperOnly } from "./guard";
import { OrdersDisabledError, createAlpaca, paperMiddleware } from "./client";

// Fake keys are built by concatenation: the hygiene scanner flags key-shaped literals.
const PK = "P" + "K" + "FAKETESTKEY0000000000";
const AK = "A" + "K" + "FAKETESTKEY0000000000";
const SECRET = "fake" + "-secret-" + "value-0123456789";
const PAPER_URL = "https://" + "paper-api.alpaca.markets";
const LIVE_URL = "https://" + "api.alpaca.markets";

function guardMessage(env: { ALPACA_BASE_URL?: string; ALPACA_KEY_ID?: string }): string | null {
  try {
    assertPaperOnly(env);
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(PaperGuardError);
    return (err as Error).message;
  }
}

describe("assertPaperOnly", () => {
  it("accepts the paper URL with and without /v2", () => {
    for (const url of [PAPER_URL, PAPER_URL + "/", PAPER_URL + "/v2", PAPER_URL + "/v2/"]) {
      expect(guardMessage({ ALPACA_BASE_URL: url, ALPACA_KEY_ID: PK })).toBeNull();
    }
  });

  const rejects: Array<[string, string | undefined, string | undefined]> = [
    ["live trading host", LIVE_URL, PK],
    ["http scheme", "http://paper-api.alpaca.markets", PK],
    ["lookalike suffix host", "https://paper-api.alpaca.markets.evil.example", PK],
    ["lookalike prefix host", "https://evilpaper-api.alpaca.markets", PK],
    ["explicit port", PAPER_URL + ":8443", PK],
    ["credentials in url", "https://user:" + "pw" + "@paper-api.alpaca.markets", PK],
    ["unexpected path", PAPER_URL + "/v2/orders", PK],
    ["empty url", "", PK],
    ["undefined url", undefined, PK],
    ["not a url", "paper-api.alpaca.markets", PK],
    ["AK-prefixed key", PAPER_URL, AK],
    ["empty key", PAPER_URL, ""],
    ["undefined key", PAPER_URL, undefined],
  ];
  for (const [label, url, key] of rejects) {
    it(`rejects ${label}`, () => {
      const msg = guardMessage({ ALPACA_BASE_URL: url, ALPACA_KEY_ID: key });
      expect(msg).toMatch(/^PAPER_GUARD: /);
    });
  }

  it("never echoes the supplied key or url", () => {
    const urls = [LIVE_URL, "https://user:" + "pw" + "@paper-api.alpaca.markets", "http://x.example:99"];
    for (const url of urls) {
      const msg = guardMessage({ ALPACA_BASE_URL: url, ALPACA_KEY_ID: AK }) ?? "";
      expect(msg).not.toContain(url);
      expect(msg).not.toContain(AK);
      expect(msg).not.toContain("pw");
    }
    const keyMsg = guardMessage({ ALPACA_BASE_URL: PAPER_URL, ALPACA_KEY_ID: AK }) ?? "";
    expect(keyMsg).not.toContain(AK);
    expect(keyMsg).toContain("ALPACA_KEY_ID");
  });

  it("exposes the allowed hosts", () => {
    expect(PAPER_HOST).toBe("paper-api.alpaca.markets");
    expect([...ALLOWED_HOSTS].sort()).toEqual(["data.alpaca.markets", "paper-api.alpaca.markets"]);
  });
});

async function runPre(
  mw: ReturnType<typeof paperMiddleware>,
  url: string,
  method: string,
  body?: unknown,
): Promise<{ ok: true } | { ok: false; error: Error }> {
  try {
    await mw.pre({ url, init: { method, body: body === undefined ? undefined : JSON.stringify(body) } });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err as Error };
  }
}

describe("paperMiddleware", () => {
  const off = paperMiddleware({ writesEnabled: false });
  const on = paperMiddleware({ writesEnabled: true });

  it("blocks a host outside the allow-list even for GET", async () => {
    const r = await runPre(off, LIVE_URL + "/v2/account", "GET");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBeInstanceOf(PaperGuardError);
      expect(r.error.message).toBe("PAPER_GUARD: blocked host");
    }
    const r2 = await runPre(on, "https://evil.example/v2/account", "GET");
    expect(r2.ok).toBe(false);
  });

  it("blocks order, position and watchlist writes while writes are disabled", async () => {
    for (const [method, path] of [
      ["POST", "/v2/orders"],
      ["DELETE", "/v2/positions/SPY"],
      ["POST", "/v2/watchlists"],
    ]) {
      const r = await runPre(off, PAPER_URL + path, method, {});
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error).toBeInstanceOf(OrdersDisabledError);
        expect(r.error.message).toBe("ORDERS_DISABLED: broker write blocked");
      }
    }
  });

  it("allows GET requests to the paper and data hosts", async () => {
    expect((await runPre(off, PAPER_URL + "/v2/orders", "GET")).ok).toBe(true);
    expect((await runPre(off, "https://data.alpaca.markets/v1beta1/news", "GET")).ok).toBe(true);
  });

  it("allows writes only when writes are enabled (and still only on allowed hosts)", async () => {
    expect((await runPre(on, PAPER_URL + "/v2/orders", "POST", {})).ok).toBe(true);
  });

  it("allows the tightening account-configuration PATCH", async () => {
    const path = PAPER_URL + "/v2/account/configurations";
    expect((await runPre(off, path, "PATCH", { max_margin_multiplier: "1", no_shorting: true })).ok).toBe(true);
    expect((await runPre(off, path, "PATCH", { max_margin_multiplier: "1" })).ok).toBe(true);
    expect((await runPre(off, path, "PATCH", { no_shorting: true })).ok).toBe(true);
  });

  it("blocks account-configuration PATCH bodies that loosen settings or carry other keys", async () => {
    const path = PAPER_URL + "/v2/account/configurations";
    const bad: unknown[] = [
      { max_margin_multiplier: "4" },
      { max_margin_multiplier: "2", no_shorting: true },
      { max_margin_multiplier: 1 },
      { no_shorting: false },
      { max_margin_multiplier: "1", suspend_trade: true },
      { fractional_trading: true },
      {},
      [],
      null,
    ];
    for (const body of bad) {
      const r = await runPre(off, path, "PATCH", body);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error).toBeInstanceOf(OrdersDisabledError);
        expect(r.error.message).toBe("ORDERS_DISABLED: account configuration change blocked");
      }
    }
  });

  it("blocks an account-configuration PATCH with an unparseable or missing body", async () => {
    const path = PAPER_URL + "/v2/account/configurations";
    const unparseable = await off.pre({ url: path, init: { method: "PATCH", body: "{not json" } }).then(
      () => "passed",
      (e: Error) => e.message,
    );
    expect(unparseable).toBe("ORDERS_DISABLED: account configuration change blocked");
    const missing = await off.pre({ url: path, init: { method: "PATCH" } }).then(
      () => "passed",
      (e: Error) => e.message,
    );
    expect(missing).toBe("ORDERS_DISABLED: account configuration change blocked");
  });

  it("does not extend the exemption to other methods or paths", async () => {
    const body = { max_margin_multiplier: "1" };
    expect((await runPre(off, PAPER_URL + "/v2/account/configurations", "POST", body)).ok).toBe(false);
    expect((await runPre(off, PAPER_URL + "/v2/orders", "PATCH", body)).ok).toBe(false);
  });
});

function recordingFetch(calls: string[]): typeof fetch {
  return (async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

describe("createAlpaca through the SDK", () => {
  it("routes account reads only to the paper host", async () => {
    const calls: string[] = [];
    const alpaca = createAlpaca({ keyId: PK, secret: SECRET, writesEnabled: false, fetchApi: recordingFetch(calls) });
    await alpaca.trading.account.getAccount();
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(new URL(c).hostname).toBe(PAPER_HOST);
  });

  it("rejects an order with ORDERS_DISABLED before any network call", async () => {
    const calls: string[] = [];
    const alpaca = createAlpaca({ keyId: PK, secret: SECRET, writesEnabled: false, fetchApi: recordingFetch(calls) });
    await expect(alpaca.trading.orders.market({ symbol: "SPY", side: "buy", qty: 1 })).rejects.toThrow(
      /ORDERS_DISABLED/,
    );
    expect(calls).toHaveLength(0);
  });

  it("ten clients built in parallel each reach only allowed hosts", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const calls: string[] = [];
        const alpaca = createAlpaca({ keyId: PK, secret: SECRET, writesEnabled: false, fetchApi: recordingFetch(calls) });
        await alpaca.trading.account.getAccount();
        await alpaca.trading.orders.market({ symbol: "SPY", side: "buy", qty: 1 }).catch(() => undefined);
        return calls;
      }),
    );
    for (const calls of results) {
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) expect(ALLOWED_HOSTS.has(new URL(c).hostname)).toBe(true);
    }
  });
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe("repo scan", () => {
  const files = walk("src");

  it("no source file sets the paper flag to false", () => {
    // Regex assembled from pieces so this file cannot match itself.
    const re = new RegExp("pap" + "er\\s*[:=]\\s*fal" + "se");
    const offenders = files.filter((f) => re.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("only client.ts imports the SDK at runtime", () => {
    const pkg = "@alpacahq/" + "alpaca-trade-api";
    const importRe = new RegExp("^\\s*import\\s+(?!type\\b)[^;]*?from\\s+[\"']" + pkg.replace(/[/-]/g, "\\$&"), "m");
    const offenders = files
      .filter((f) => importRe.test(readFileSync(f, "utf8")))
      .map((f) => f.replace(/\\/g, "/"));
    expect(offenders).toEqual(["src/lib/alpaca/client.ts"]);
  });
});
