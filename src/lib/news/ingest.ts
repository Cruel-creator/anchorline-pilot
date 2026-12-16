import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { cursors, newsItems } from "@/db/tables";
import type { Clock } from "@/lib/clock";
import { fetchNews, type NewsArticle, type NewsSource } from "@/lib/alpaca/news";
import { stripHtmlText } from "@/lib/llm/judgement";

export const NEWS_CURSOR_NAME = "news_watermark";
export const SNAPSHOT_MAX_CHARS = 20_000;
const CURSOR_OVERLAP_MS = 10 * 60_000;
const FIRST_LOOKBACK_MS = 180 * 60_000;

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "transaction">;
export type NewsItemInsert = typeof newsItems.$inferInsert;

export interface IngestDeps {
  db: Db;
  alpaca: NewsSource;
  clock: Clock;
  /** Test seam: defaults to fetchNews. */
  fetch?: typeof fetchNews;
}

export interface IngestResult {
  fetched: number;
  inserted: number;
  duplicates: number;
  /** The cursor after this run (ISO), or null when there is none yet. */
  watermark: string | null;
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** Same headline and summary give the same hash whatever the spacing or case. */
export function contentHash(headline: string, summary: string): string {
  return createHash("sha256").update(`${collapse(headline)}\u0000${collapse(summary)}`).digest("hex");
}

const orNull = (s: string | null | undefined): string | null => {
  const t = (s ?? "").trim();
  return t === "" ? null : t;
};

/** Maps one Alpaca article to a news_items row. Null when the article cannot be stored (no headline, bad dates). */
export function mapArticle(a: NewsArticle, fetchedAt: Date): NewsItemInsert | null {
  const headline = (a.headline ?? "").trim();
  if (headline === "") return null;
  if (!(a.createdAt instanceof Date) || Number.isNaN(a.createdAt.getTime())) return null;
  const updated = a.updatedAt instanceof Date && !Number.isNaN(a.updatedAt.getTime()) ? a.updatedAt : a.createdAt;
  const summary = (a.summary ?? "").trim();
  const snapshot = stripHtmlText(a.content ?? "").slice(0, SNAPSHOT_MAX_CHARS);
  return {
    alpacaNewsId: a.id,
    headline,
    summary: summary === "" ? null : summary,
    contentSnapshot: snapshot === "" ? null : snapshot,
    url: orNull(a.url),
    source: orNull(a.source),
    author: orNull(a.author),
    symbols: a.symbols.map((s) => s.trim().toUpperCase()).filter((s) => s !== ""),
    publishedAt: a.createdAt,
    sourceUpdatedAt: updated,
    fetchedAt,
    contentHash: contentHash(headline, summary),
    status: "new",
    raw: {
      id: a.id,
      headline: a.headline,
      summary: a.summary,
      author: a.author,
      source: a.source,
      url: a.url,
      symbols: a.symbols,
      createdAt: a.createdAt.toISOString(),
      updatedAt: updated.toISOString(),
    },
  };
}

function cursorTime(value: unknown): Date | null {
  const raw = typeof value === "string" ? value : (value as { updatedAt?: unknown } | null)?.updatedAt;
  if (typeof raw !== "string") return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The poll window: cursor minus 10 minutes, or 180 minutes back with no cursor. */
export function pollWindow(cursor: Date | null, now: Date): { start: Date; end: Date } {
  const start = cursor ? new Date(cursor.getTime() - CURSOR_OVERLAP_MS) : new Date(now.getTime() - FIRST_LOOKBACK_MS);
  return { start, end: now };
}

/** The cursor never moves backwards. */
export function nextWatermark(current: Date | null, seen: Date[]): Date | null {
  let best = current;
  for (const d of seen) if (!best || d.getTime() > best.getTime()) best = d;
  return best;
}

/**
 * Polls Alpaca newest-first from the stored cursor, stores each article once (ON CONFLICT DO NOTHING on
 * alpaca_news_id) and advances the cursor, all in one transaction (NEWS-01, NEWS-04).
 */
export async function ingestNews(
  deps: IngestDeps,
  opts: { maxArticles: number; cursorName?: string },
): Promise<IngestResult> {
  const name = opts.cursorName ?? NEWS_CURSOR_NAME;
  const now = deps.clock.now();
  const rows = await deps.db.select().from(cursors).where(eq(cursors.name, name)).limit(1);
  const current = rows[0] ? cursorTime(rows[0].value) : null;
  const { start, end } = pollWindow(current, now);

  const articles = await (deps.fetch ?? fetchNews)(deps.alpaca, {
    start,
    end,
    limit: opts.maxArticles,
    includeContent: true,
    // Newest first. Ascending order with a 100-article cap got stuck: when more than 100 older articles
    // were re-updated inside the window, every poll returned the same already-stored 100 and the cursor
    // never moved past them, so fresh news was never seen. Descending always reaches the latest articles.
    sort: "desc",
  });

  const mapped: NewsItemInsert[] = [];
  const updatedSeen: Date[] = [];
  for (const a of articles) {
    const m = mapArticle(a, now);
    if (!m) continue;
    mapped.push(m);
    if (m.sourceUpdatedAt) updatedSeen.push(m.sourceUpdatedAt);
  }
  const watermark = nextWatermark(current, updatedSeen);

  let inserted = 0;
  await deps.db.transaction(async (tx) => {
    if (mapped.length > 0) {
      const res = await tx.insert(newsItems).values(mapped).onConflictDoNothing({ target: newsItems.alpacaNewsId }).returning({ id: newsItems.id });
      inserted = res.length;
    }
    if (watermark && (!current || watermark.getTime() > current.getTime())) {
      await tx
        .insert(cursors)
        .values({ name, value: { updatedAt: watermark.toISOString() } })
        .onConflictDoUpdate({
          target: cursors.name,
          set: { value: { updatedAt: watermark.toISOString() }, updatedAt: sql`now()` },
        });
    }
  });

  return {
    fetched: articles.length,
    inserted,
    duplicates: mapped.length - inserted,
    watermark: watermark ? watermark.toISOString() : null,
  };
}
