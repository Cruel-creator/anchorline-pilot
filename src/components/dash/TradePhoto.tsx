import { unstable_cache } from "next/cache";
import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { newsItems, trades } from "@/db/tables";
import { getAlpaca } from "@/lib/alpaca/client";
import { StoryImage } from "./StoryImage";

type Candidate = { size?: string; url?: string };

export function selectImage(items: Candidate[]) {
  for (const size of ["large", "small", "thumb", undefined]) {
    for (const item of items) {
      if (!item || item.size !== size || typeof item.url !== "string") continue;
      try {
        const url = new URL(item.url);
        if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
            url.hostname.includes(".") && !url.hostname.endsWith(".local") &&
            !/^[0-9.]+$/.test(url.hostname)) return url.href;
      } catch { continue; }
    }
  }
  return null;
}

const lookup = unstable_cache(async (id: number, symbol: string, published: number) => {
  const { news } = await getAlpaca().marketData.news.news({
    symbols: symbol, start: new Date(published - 60000), end: new Date(published + 60000),
    limit: 50, includeContent: false,
  }, { signal: AbortSignal.timeout(3500) });
  const article = news.find(n => String(n.id) === String(id));
  return article?.images ? selectImage(Array.from(article.images)) : null;
}, ["trade-story-image-v1"], { revalidate: 21600 });

export async function TradePhoto({ tradeId }: { tradeId: string }) {
  try {
    // Only request the matching article's image metadata. Keep broker identifiers on the server.
    const [story] = await getDb().select({
      id: newsItems.alpacaNewsId, symbol: trades.symbol, published: newsItems.publishedAt,
      images: sql<Candidate[] | null>`${newsItems.raw}->'images'`,
    }).from(trades).innerJoin(newsItems, eq(newsItems.id, trades.newsItemId))
      .where(eq(trades.id, tradeId)).limit(1);
    if (!story || story.id <= 0) return null;
    const src = (Array.isArray(story.images) && selectImage(story.images)) ||
      await lookup(story.id, story.symbol, story.published.getTime());
    return src ? <StoryImage src={src} /> : null;
  } catch { return null; }
}
