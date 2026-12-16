import { describe, expect, it } from "vitest";
import { cursors, newsItems } from "@/db/tables";
import type { NewsArticle } from "@/lib/alpaca/news";
import { fixedClock } from "@/lib/clock";
import { SNAPSHOT_MAX_CHARS, contentHash, ingestNews, mapArticle, nextWatermark, pollWindow, type IngestDeps } from "./ingest";

const T0 = new Date("2026-12-15T15:00:00Z");

function article(over: Partial<NewsArticle> = {}): NewsArticle {
  return {
    id: -1,
    headline: "ZZTEST beats estimates",
    summary: "Quarterly revenue rose.",
    author: "Some Author",
    source: "benzinga",
    url: "https://example.test/a",
    symbols: ["zztest"],
    createdAt: new Date("2026-12-15T14:50:00Z"),
    updatedAt: new Date("2026-12-15T14:52:00Z"),
    content: "<p>Body &amp; more</p>",
    ...over,
  };
}

describe("mapArticle", () => {
  it("turns a blank author into null and keeps the other fields", () => {
    const m = mapArticle(article({ author: "   " }), T0)!;
    expect(m.author).toBeNull();
    expect(m.source).toBe("benzinga");
    expect(m.symbols).toEqual(["ZZTEST"]);
    expect(m.status).toBe("new");
    expect(m.publishedAt).toEqual(new Date("2026-12-15T14:50:00Z"));
    expect(m.sourceUpdatedAt).toEqual(new Date("2026-12-15T14:52:00Z"));
  });
  it("strips HTML and truncates the snapshot to 20,000 characters", () => {
    expect(mapArticle(article(), T0)!.contentSnapshot).toBe("Body & more");
    const long = mapArticle(article({ content: `<p>${"x".repeat(30_000)}</p>` }), T0)!;
    expect(long.contentSnapshot!.length).toBe(SNAPSHOT_MAX_CHARS);
  });
  it("gives the same hash for the same headline and summary with other spacing and case", () => {
    expect(contentHash("Foo  Bar", "Baz\nQux")).toBe(contentHash("foo bar", "  baz qux "));
    expect(contentHash("Foo Bar", "x")).not.toBe(contentHash("Foo Baz", "x"));
  });
  it("skips an article with an empty headline", () => {
    expect(mapArticle(article({ headline: "   " }), T0)).toBeNull();
  });
  it("keeps raw without the content field", () => {
    const m = mapArticle(article(), T0)!;
    expect(JSON.stringify(m.raw)).not.toContain("Body");
    expect(m.url).toBe("https://example.test/a");
  });
  it("stores a null url when the article has none", () => {
    expect(mapArticle(article({ url: null }), T0)!.url).toBeNull();
  });
});

describe("window and watermark", () => {
  it("starts 180 minutes back with no cursor and 10 minutes before the cursor otherwise", () => {
    expect(pollWindow(null, T0).start).toEqual(new Date("2026-12-15T12:00:00Z"));
    expect(pollWindow(new Date("2026-12-15T14:00:00Z"), T0).start).toEqual(new Date("2026-12-15T13:50:00Z"));
    expect(pollWindow(null, T0).end).toEqual(T0);
  });
  it("never moves backwards", () => {
    const cur = new Date("2026-12-15T14:00:00Z");
    expect(nextWatermark(cur, [new Date("2026-12-15T13:00:00Z")])).toEqual(cur);
    expect(nextWatermark(cur, [new Date("2026-12-15T14:30:00Z")])).toEqual(new Date("2026-12-15T14:30:00Z"));
    expect(nextWatermark(null, [])).toBeNull();
  });
});

function fakeDeps(batches: NewsArticle[][]) {
  const ids = new Set<number>();
  let cursor: unknown = null;
  const calls: Array<{ start: Date; end: Date; sort?: string; limit: number }> = [];
  const tx = {
    insert: (table: unknown) => ({
      values: (v: unknown) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            expect(table).toBe(newsItems);
            const fresh = (v as Array<{ alpacaNewsId: number }>).filter((r) => !ids.has(r.alpacaNewsId));
            fresh.forEach((r) => ids.add(r.alpacaNewsId));
            return fresh.map((r) => ({ id: String(r.alpacaNewsId) }));
          },
        }),
        onConflictDoUpdate: async () => {
          expect(table).toBe(cursors);
          cursor = (v as { value: unknown }).value;
        },
      }),
    }),
  };
  let call = 0;
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => (cursor ? [{ name: "n", value: cursor }] : []) }) }) }),
    transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx),
  };
  const deps = {
    db,
    alpaca: {} as never,
    clock: fixedClock(T0.toISOString()),
    fetch: async (_a: unknown, o: { start: Date; end: Date; sort?: string; limit: number }) => {
      calls.push(o);
      return batches[Math.min(call++, batches.length - 1)];
    },
  } as unknown as IngestDeps;
  return { deps, calls, ids, getCursor: () => cursor };
}

describe("ingestNews", () => {
  it("stores each article once, polls ascending and sets the watermark to the max updatedAt", async () => {
    const f = fakeDeps([[article({ id: -1 }), article({ id: -2, updatedAt: new Date("2026-12-15T14:55:00Z") })]]);
    const r = await ingestNews(f.deps, { maxArticles: 100, cursorName: "n" });
    expect(r).toMatchObject({ fetched: 2, inserted: 2, duplicates: 0, watermark: "2026-12-15T14:55:00.000Z" });
    expect(f.calls[0].sort).toBe("desc");
    expect(f.calls[0].limit).toBe(100);
    expect(f.ids.size).toBe(2);
  });
  it("re-polling the same batch inserts nothing and the cursor does not move back", async () => {
    const batch = [article({ id: -1 }), article({ id: -2, updatedAt: new Date("2026-12-15T14:55:00Z") })];
    const f = fakeDeps([batch, [article({ id: -1 })]]);
    await ingestNews(f.deps, { maxArticles: 100, cursorName: "n" });
    const second = await ingestNews(f.deps, { maxArticles: 100, cursorName: "n" });
    expect(second.inserted).toBe(0);
    expect(second.duplicates).toBe(1);
    expect(second.watermark).toBe("2026-12-15T14:55:00.000Z");
    expect(f.getCursor()).toEqual({ updatedAt: "2026-12-15T14:55:00.000Z" });
    expect(f.calls[1].start).toEqual(new Date("2026-12-15T14:45:00Z"));
  });
  it("skips an empty-headline article without failing the batch", async () => {
    const f = fakeDeps([[article({ id: -1, headline: "" }), article({ id: -2 })]]);
    const r = await ingestNews(f.deps, { maxArticles: 100, cursorName: "n" });
    expect(r).toMatchObject({ fetched: 2, inserted: 1 });
  });
});
