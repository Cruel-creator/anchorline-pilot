import { unstable_cache } from "next/cache";
import { articleUrl, leadImage } from "@/lib/public/articleImage";
import { StoryImage } from "./StoryImage";

const readImage = unstable_cache(async (url: string) => {
  const response = await fetch(url, {
    headers: { Accept: "text/html" }, redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(4500),
  });
  if (!response.ok || !response.headers.get("content-type")?.toLowerCase().includes("text/html") || !response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = "", bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2_000_000) break;
      html += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel(); }
  return leadImage(html + decoder.decode(), url);
}, ["publisher-image-v1"], { revalidate: 21600 });

export async function TradePhoto({ url }: { url: string | null }) {
  const page = url && articleUrl(url);
  if (!page) return null;
  const src = await readImage(page).catch(() => null);
  return src ? <a href={page} target="_blank" rel="noopener noreferrer" aria-label="Open original article">
    <StoryImage src={src} />
  </a> : null;
}
