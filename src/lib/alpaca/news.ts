import { stripHtmlText } from "@/lib/llm/judgement";

// Alpaca news fetch (read-only GET on the market-data host). The caller passes the guarded
// client from getAlpaca(), so the paper guard and host allow-list still apply.

export interface NewsArticle {
  id: number;
  headline: string;
  summary: string;
  author: string;
  source: string;
  url: string | null;
  symbols: string[];
  createdAt: Date;
  updatedAt: Date;
  content: string;
}

interface RawNews {
  id: number;
  headline: string;
  summary: string;
  author: string;
  source: string;
  url?: string | null;
  symbols: string[];
  createdAt: Date;
  updatedAt: Date;
  content: string;
}

/** The slice of the SDK client this module needs (lets tests pass a fake). */
export interface NewsSource {
  marketData: {
    news: {
      news(req: {
        start?: Date;
        end?: Date;
        sort?: "asc" | "desc";
        symbols?: string;
        limit?: number;
        includeContent?: boolean;
        pageToken?: string;
      }): Promise<{ news: RawNews[]; nextPageToken: string | null }>;
    };
  };
}

export const stripHtml = stripHtmlText;

export interface FetchNewsOptions {
  start: Date;
  end: Date;
  symbols?: string[];
  /** Number of articles (with at least one symbol) to collect. */
  limit: number;
  includeContent?: boolean;
  /** Alpaca sorts by updated time. Default unchanged (the API default, newest first). */
  sort?: "asc" | "desc";
}

const MAX_PAGES = 20;
const PAGE_SIZE = 50;

/** Collects up to `limit` recent articles that carry at least one symbol. Plain objects only. */
export async function fetchNews(alpaca: NewsSource, opts: FetchNewsOptions): Promise<NewsArticle[]> {
  const out: NewsArticle[] = [];
  const seen = new Set<number>();
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES && out.length < opts.limit; page++) {
    const resp = await alpaca.marketData.news.news({
      start: opts.start,
      end: opts.end,
      ...(opts.symbols && opts.symbols.length > 0 ? { symbols: opts.symbols.join(",") } : {}),
      ...(opts.sort ? { sort: opts.sort } : {}),
      limit: PAGE_SIZE,
      includeContent: opts.includeContent ?? true,
      ...(pageToken ? { pageToken } : {}),
    });
    for (const n of resp.news) {
      if (out.length >= opts.limit) break;
      if (seen.has(n.id) || !Array.isArray(n.symbols) || n.symbols.length === 0) continue;
      seen.add(n.id);
      out.push({
        id: n.id,
        headline: n.headline,
        summary: n.summary ?? "",
        author: n.author ?? "",
        source: n.source ?? "",
        url: n.url ?? null,
        symbols: [...n.symbols],
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        content: n.content ?? "",
      });
    }
    if (!resp.nextPageToken) break;
    pageToken = resp.nextPageToken;
  }
  return out;
}
