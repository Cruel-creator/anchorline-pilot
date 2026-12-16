import { describe, expect, it, vi } from "vitest";
import { createEarningsSource, createFinnhubEarningsSource } from "./finnhubEarnings";
import { newsHeuristicEarnings } from "./earnings";

// Wed 2026-12-16 10:00 ET (15:00Z): session open.
const open = new Date("2026-12-16T15:00:00Z");
// Wed 2026-12-16 07:00 ET: before the open.
const pre = new Date("2026-12-16T12:00:00Z");
const noNews: never[] = [];

function fake(rows: unknown[], status = 200) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ earningsCalendar: rows }), { status }));
}
const run = (f: ReturnType<typeof fake>, symbol: string, now = open, news: Parameters<ReturnType<typeof createFinnhubEarningsSource>["check"]>[0]["news"] = noNews) =>
  createFinnhubEarningsSource({ apiKey: "test-key", fetch: f as unknown as typeof fetch }).check({ symbol, now, news });

describe("finnhub earnings source", () => {
  it("sends from/to/symbol and the token in a header, not the URL", async () => {
    const f = fake([]);
    await run(f, "ACME");
    const [url, init] = f.mock.calls[0];
    const u = new URL(String(url));
    expect(u.origin + u.pathname).toBe("https://finnhub.io/api/v1/calendar/earnings");
    expect(u.searchParams.get("symbol")).toBe("ACME");
    expect(u.searchParams.get("from")).toBe("2026-12-16");
    expect(u.searchParams.get("to")).toBe("2026-12-21");
    expect(String(url)).not.toContain("test-key");
    expect(u.searchParams.has("token")).toBe(false);
    expect((init?.headers as Record<string, string>)["X-Finnhub-Token"]).toBe("test-key");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("blocks earnings inside the window and not outside it", async () => {
    const inside = await run(fake([{ date: "2026-12-18", symbol: "ACME", hour: "amc" }]), "ACME");
    expect(inside).toMatchObject({ status: "ok", soon: true, source: "finnhub" });
    expect(inside.evidence).toContain("2026-12-18");
    expect((await run(fake([{ date: "2026-12-30", symbol: "ACME", hour: "amc" }]), "ACME")).soon).toBe(false);
    expect((await run(fake([{ date: "2026-12-10", symbol: "ACME", hour: "amc" }]), "ACME")).soon).toBe(false);
    expect((await run(fake([{ date: "2026-12-18", symbol: "OTHER", hour: "amc" }]), "ACME")).soon).toBe(false);
    expect((await run(fake([]), "ACME")).soon).toBe(false);
  });

  it("treats today's AMC as upcoming, today's BMO as already reported once the session is open", async () => {
    expect((await run(fake([{ date: "2026-12-16", symbol: "ACME", hour: "amc" }]), "ACME")).soon).toBe(true);
    expect((await run(fake([{ date: "2026-12-16", symbol: "ACME", hour: "bmo" }]), "ACME", open)).soon).toBe(false);
    expect((await run(fake([{ date: "2026-12-16", symbol: "ACME", hour: "bmo" }]), "ACME", pre)).soon).toBe(true);
    expect((await run(fake([{ date: "2026-12-17", symbol: "ACME", hour: "bmo" }]), "ACME")).soon).toBe(true);
  });

  it("caches per symbol within the source", async () => {
    const f = fake([]);
    const src = createFinnhubEarningsSource({ apiKey: "k", fetch: f as unknown as typeof fetch });
    await src.check({ symbol: "ACME", now: open, news: noNews });
    await src.check({ symbol: "ACME", now: open, news: noNews });
    await src.check({ symbol: "BETA", now: open, news: noNews });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("falls back to the headline heuristic on HTTP error, bad shape, throw and timeout", async () => {
    const news = [{ headline: "ACME to report earnings Thursday", summary: null, publishedAt: new Date(open.getTime() - 3_600_000) }];
    const bad = vi.fn(async () => new Response(JSON.stringify({ nope: 1 }), { status: 200 }));
    const boom = vi.fn(async () => {
      throw new Error("network down");
    });
    const hang = vi.fn<typeof fetch>((_u, init) => new Promise<Response>((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted")))));
    for (const f of [fake([], 500), bad, boom, hang]) {
      const src = createFinnhubEarningsSource({ apiKey: "k", fetch: f as unknown as typeof fetch, timeoutMs: 20 });
      const r = await src.check({ symbol: "ACME", now: open, news });
      expect(r.soon).toBe(true);
      expect(r.source).toContain("finnhub_unavailable");
      expect(r.evidence).toContain("ACME to report");
      const none = await src.check({ symbol: "ACME", now: open, news: noNews });
      expect(none.soon).toBe(false);
      expect(none.source).toContain("finnhub_unavailable");
    }
  });

  it("picks Finnhub only when FINNHUB_API_KEY is set", async () => {
    const prev = process.env.FINNHUB_API_KEY;
    try {
      delete process.env.FINNHUB_API_KEY;
      expect(createEarningsSource()).toBe(newsHeuristicEarnings);
      process.env.FINNHUB_API_KEY = "test-key";
      const f = fake([]);
      const src = createEarningsSource({ fetch: f as unknown as typeof fetch });
      expect(src).not.toBe(newsHeuristicEarnings);
      await src.check({ symbol: "ACME", now: open, news: noNews });
      expect(f).toHaveBeenCalledTimes(1);
    } finally {
      if (prev === undefined) delete process.env.FINNHUB_API_KEY;
      else process.env.FINNHUB_API_KEY = prev;
    }
  });
});
