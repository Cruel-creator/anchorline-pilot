import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, createScriptDb } from "@/db/client";
import { judgements, llmUsage, newsItems, ruleVersions, signals } from "@/db/tables";
import type { NewsArticle } from "@/lib/alpaca/news";
import type { StructuredResult } from "@/lib/llm/client";
import type { Judgement } from "@/lib/llm/judgement";
import { DEFAULT_RULES, loadActiveRules } from "@/lib/trading/rules";
import type { CallStructured } from "./judge";
import { executeResearchTick } from "./researchTick";

// Real Neon through .env.local, fake news source and fake Gemini (no Alpaca or Gemini network).
// Every test runs inside one transaction that is ROLLED BACK, so the shared database is never
// written to and nothing is deleted (D-24). Negative alpaca_news_id, symbol ZZTEST, test cursor name.
const script = createScriptDb();
type Db = ReturnType<typeof createScriptDb>["db"];

class Rollback extends Error {}
async function inRollbackTx(fn: (tx: Db) => Promise<void>): Promise<void> {
  try {
    await script.db.transaction(async (tx) => {
      await fn(tx as unknown as Db);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

afterAll(async () => {
  const left = await script.db.execute(sql`select count(*)::int as n from news_items where alpaca_news_id < 0`);
  expect(left.rows[0]).toEqual({ n: 0 }); // the rollback left nothing behind
  await script.close();
  await closeDb();
});

const ctx = () => ({ now: new Date(), deadline: AbortSignal.timeout(60_000) });
const QUOTE = "now expects revenue growth of 12 percent";

function article(i: number, marker: string, over: Partial<NewsArticle> = {}): NewsArticle {
  const t = Date.now();
  return {
    id: -9100000 - i,
    headline: `ZZTEST ${marker}`,
    summary: "The company lifted its outlook.",
    author: "Test Author",
    source: "benzinga",
    url: `https://example.test/${marker}`,
    symbols: ["ZZTEST"],
    createdAt: new Date(t - 5 * 60_000),
    updatedAt: new Date(t - 4 * 60_000),
    content: `<p>ZZTEST said it ${QUOTE}.</p>`,
    ...over,
  };
}

function harness(db: Db, articles: NewsArticle[]) {
  const calls: Record<string, number> = {};
  const behaviours: Record<string, (r: Judgement) => Partial<Judgement> | "bad-schema"> = {
    "case-a": () => ({}),
    "case-c1": () => ({ ticker: "AAPL" }),
    "case-c2": () => ({ evidence_quote: "expects growth of roughly twelve percent" }),
    "case-c3": () => "bad-schema",
    "case-c4": () => ({ reason: "" }),
    "case-d": () => ({ conviction: 0.5 }),
  };
  const callStructured: CallStructured = async (req) => {
    const marker = /HEADLINE: ZZTEST (\S+)/.exec(req.input)?.[1] ?? "?";
    calls[marker] = (calls[marker] ?? 0) + 1;
    const base: Judgement = {
      decision: "BUY",
      ticker: "ZZTEST",
      conviction: 0.9,
      catalyst_type: "guidance",
      evidence_quote: QUOTE,
      reason: "Guidance was raised for the full year.",
    };
    const b = behaviours[marker]?.(base) ?? {};
    const rows = await db
      .insert(llmUsage)
      .values({
        callKind: req.callKind,
        model: req.model,
        promptTokens: 100,
        outputTokens: 20,
        costUsd: "0.000100000",
        refType: "test",
        refId: req.refId ?? null,
        ok: b !== "bad-schema",
      })
      .returning({ id: llmUsage.id });
    const common = {
      usage: { input: 100, output: 20, thought: 0, cached: 0, total: 120 },
      reported: { input: true, output: true, thought: true, total: true },
      latencyMs: 1,
      finishReason: "completed",
      schemaTarget: "default" as const,
      usageRowId: rows[0].id,
      costUsd: "0.000100000",
    };
    if (b === "bad-schema") return { ...common, ok: false, invalidReason: "schema:decision:invalid_value" } as StructuredResult<Judgement>;
    return { ...common, ok: true, data: { ...base, ...b } } as StructuredResult<Judgement>;
  };
  const opts = {
    db,
    alpaca: {} as never,
    fetch: async () => articles,
    callStructured,
    model: "test-model-zz",
    cursorName: "test:news_watermark",
    allowNegativeIds: true,
    concurrency: 1,
  };
  return { calls, opts };
}

async function counts(db: Db, ids: number[]) {
  const items = await db.select().from(newsItems).where(inArray(newsItems.alpacaNewsId, ids));
  const itemIds = items.map((i) => i.id);
  const j = itemIds.length ? await db.select().from(judgements).where(inArray(judgements.newsItemId, itemIds)) : [];
  const s = itemIds.length ? await db.select().from(signals).where(inArray(signals.newsItemId, itemIds)) : [];
  return { items, judgements: j, signals: s };
}

describe("research tick on Neon with fakes (rolled back)", () => {
  it("(a) a valid BUY queues one signal on the active rule version, judgement linked to its usage row", async () => {
    await inRollbackTx(async (db) => {
      const a = article(1, "case-a");
      const h = harness(db, [a]);
      const active = await loadActiveRules(db, new Date());
      const run = await executeResearchTick(ctx(), h.opts);
      expect(run.errors).toEqual([]);
      const c = await counts(db, [a.id]);
      expect(c.signals).toHaveLength(1);
      expect(c.signals[0].status).toBe("queued");
      expect(c.signals[0].symbol).toBe("ZZTEST");
      expect(c.signals[0].ruleVersionId).toBe(active.id);
      expect(Number(c.signals[0].score)).toBeCloseTo(0.9, 6);
      expect(c.signals[0].thresholdUsed).toBe("0.650000");
      expect(c.signals[0].targetNotional).toBeNull();
      expect(c.judgements).toHaveLength(1);
      expect(c.judgements[0].valid).toBe(true);
      const usage = await db.select().from(llmUsage).where(eq(llmUsage.id, c.judgements[0].llmUsageId!));
      expect(usage[0].refType).toBe("test");
      expect(c.items[0].status).toBe("judged");
      expect(c.items[0].contentSnapshot).toContain(QUOTE);
      expect(run.stats).toMatchObject({ shadow: true, rule_version: active.version });
    });
  });

  it("(b) running the whole tick again creates no second news row, judgement, signal or call", async () => {
    await inRollbackTx(async (db) => {
      const a = article(2, "case-a");
      const h = harness(db, [a]);
      await executeResearchTick(ctx(), h.opts);
      const before = await counts(db, [a.id]);
      const second = await executeResearchTick(ctx(), h.opts);
      expect(second.ingest).toMatchObject({ inserted: 0, duplicates: 1 });
      const after = await counts(db, [a.id]);
      expect(after.items).toHaveLength(1);
      expect(after.judgements).toHaveLength(before.judgements.length);
      expect(after.signals).toHaveLength(1);
      expect(h.calls["case-a"]).toBe(1);
    });
  });

  it("(c) wrong ticker, paraphrased quote, bad schema and empty reason are invalid SKIPs with no signal", async () => {
    await inRollbackTx(async (db) => {
      const arts = [article(3, "case-c1"), article(4, "case-c2"), article(5, "case-c3"), article(6, "case-c4")];
      const h = harness(db, arts);
      await executeResearchTick(ctx(), h.opts);
      const c = await counts(db, arts.map((a) => a.id));
      expect(c.signals).toHaveLength(0);
      expect(c.judgements).toHaveLength(4);
      for (const j of c.judgements) {
        expect(j.valid).toBe(false);
        expect(j.decision).toBe("SKIP");
        expect(j.invalidReason).toBeTruthy();
      }
      for (const i of c.items) {
        expect(i.status).toBe("skipped");
        expect(i.reasonCode).toBe("invalid_judgement");
      }
    });
  });

  it("(d) conviction 0.5 creates no signal and the reason is below_min_score", async () => {
    await inRollbackTx(async (db) => {
      const a = article(7, "case-d");
      await executeResearchTick(ctx(), harness(db, [a]).opts);
      const c = await counts(db, [a.id]);
      expect(c.signals).toHaveLength(0);
      expect(c.items[0]).toMatchObject({ status: "skipped", reasonCode: "below_min_score" });
      expect(c.judgements[0].valid).toBe(true);
    });
  });

  it("(e) an article without a URL never reaches the model", async () => {
    await inRollbackTx(async (db) => {
      const a = article(8, "case-a", { url: null });
      const h = harness(db, [a]);
      await executeResearchTick(ctx(), h.opts);
      const c = await counts(db, [a.id]);
      expect(h.calls["case-a"]).toBeUndefined();
      expect(c.judgements).toHaveLength(0);
      expect(c.items[0]).toMatchObject({ status: "skipped", reasonCode: "no_url" });
    });
  });

  it("(f) the seeded rule version 1 equals DEFAULT_RULES", async () => {
    const rows = await script.db.select().from(ruleVersions).where(eq(ruleVersions.version, 1));
    expect(rows).toHaveLength(1);
    expect(rows[0].config).toEqual(DEFAULT_RULES);
    expect(rows[0].createdBy).toBe("seed:v1");
  });

  it("an LLM outage is recorded as an error, never as a judgement, and the circuit opens", async () => {
    await inRollbackTx(async (db) => {
      const arts = [10, 11, 12, 13, 14].map((i) => article(i, "case-a"));
      const h = harness(db, arts);
      const run = await executeResearchTick(ctx(), {
        ...h.opts,
        callStructured: async () => {
          throw new Error("API key blocked");
        },
      });
      const c = await counts(db, arts.map((a) => a.id));
      expect(c.judgements).toHaveLength(0);
      expect(c.signals).toHaveLength(0);
      expect(run.errors.join(" ")).toContain("llm");
      expect(run.judged?.circuit_open).toBe(true);
      expect(c.items.every((i) => i.status === "new")).toBe(true);
    });
  });

  it("an ingest failure (bad Alpaca credential) is recorded and judging of stored rows still runs", async () => {
    await inRollbackTx(async (db) => {
      const run = await executeResearchTick(ctx(), {
        ...harness(db, []).opts,
        fetch: async () => {
          throw new Error("PAPER_GUARD: not a paper key");
        },
      });
      expect(run.errors.some((e) => e.startsWith("ingest:"))).toBe(true);
      expect(run.judged).not.toBeNull();
    });
  });
});
