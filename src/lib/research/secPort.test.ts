import { describe, expect, it, vi } from "vitest";
import { createSecPort } from "./secPort";

// The sec_cache table access the port performs: no cached rows, writes accepted. The real table is covered by the int test.
const emptyDb = {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
  insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined }) }),
} as never;

describe("createSecPort", () => {
  it("makes no request and reports unavailable without a contact email", async () => {
    const f = vi.fn();
    const port = createSecPort({ db: emptyDb, email: undefined, now: () => new Date(), fetch: f as never });
    expect(await port.getSummary("AAPL")).toEqual({ status: "unavailable", reason: "no_sec_contact_email" });
    expect(f).not.toHaveBeenCalled();
  });

  it("sends the AnchorlinePilot user agent and spaces requests under 10 per second", async () => {
    const calls: { url: string; ua: string; at: number }[] = [];
    const t = 0;
    const sleeps: number[] = [];
    const f = vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, ua: init.headers["User-Agent"], at: t });
      if (url.includes("company_tickers")) return new Response(JSON.stringify({ "0": { cik_str: 1, ticker: "AAA", title: "A" } }), { status: 200 });
      return new Response(JSON.stringify({ entityName: "A Corp", facts: {} }), { status: 200 });
    });
    const port = createSecPort({ db: emptyDb, email: "pilot@example.test", now: () => new Date(), fetch: f as never, sleep: async (ms) => void sleeps.push(ms) });
    const r = await port.getSummary("AAA");
    expect(r.status).toBe("ok");
    expect(calls.length).toBe(2);
    expect(calls.every((c) => c.ua === "AnchorlinePilot/1.0 (pilot@example.test)")).toBe(true);
    expect(calls[1].url).toContain("CIK0000000001.json");
    expect(sleeps.some((ms) => ms > 0 && ms <= 110)).toBe(true);
  });

  it("degrades to unavailable on HTTP errors, unknown tickers and thrown errors", async () => {
    const mk = (f: unknown) => createSecPort({ db: emptyDb, email: "pilot@example.test", now: () => new Date(), fetch: f as never, sleep: async () => undefined });
    const tickers = JSON.stringify({ "0": { cik_str: 7, ticker: "AAA", title: "A" } });
    expect(await mk(vi.fn(async () => new Response("no", { status: 503 }))).getSummary("AAA")).toMatchObject({ status: "unavailable" });
    expect(await mk(vi.fn(async () => new Response(tickers, { status: 200 }))).getSummary("ZZZ")).toEqual({ status: "unavailable", reason: "no_cik_for_ticker" });
    let n = 0;
    expect(await mk(vi.fn(async () => (n++ === 0 ? new Response(tickers, { status: 200 }) : new Response("x", { status: 404 })))).getSummary("AAA")).toEqual({ status: "unavailable", reason: "no_company_facts" });
    expect(await mk(vi.fn(async () => { throw new Error("boom"); })).getSummary("AAA")).toMatchObject({ status: "unavailable" });
  });
});
