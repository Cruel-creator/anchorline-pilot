import { parse, type DefaultTreeAdapterMap } from "parse5";

type Element = DefaultTreeAdapterMap["element"];
type Node = DefaultTreeAdapterMap["node"];

// Only these publisher article paths may be requested server-side. Never follow redirects.
const sources: Record<string, RegExp> = {
  "www.abcbourse.com": /^\/marches\/.+_\d+$/,
  "www.marketscreener.com": /^\/news\/.+/,
  "www.newswire.ca": /^\/news-releases\/.+\.html$/,
  "www.globenewswire.com": /^\/news-release\/.+\.html$/,
  "spacemedia.jp": /^\/news\/\d+/,
  "www.businesswire.com": /^\/news\/home\/.+/,
};

export function articleUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        !Object.hasOwn(sources, url.hostname) || !sources[url.hostname].test(url.pathname)) return null;
    url.hash = "";
    return url.href;
  } catch { return null; }
}

function imageUrl(raw: string, base: string) {
  if (!raw.trim()) return null;
  try {
    const u = new URL(raw, base);
    if (u.protocol !== "https:" || u.username || u.password || u.port ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) || /\.(local|internal|localhost)$/i.test(u.hostname) ||
        /logo|avatar|favicon|pixel|placeholder|sprite|tracking|\.svg$/i.test(u.pathname)) return null;
    return u.href;
  } catch { return null; }
}

const normalize = (s:string) => s.trim().replace(/\s+/g," ").toLowerCase();
export function leadImage(html:string, base:string): string | null {
  const stack: [Node,boolean,boolean][] = [[parse(html),false,false]];
  const candidates: { src:string; alt:string; article:boolean; figure:boolean }[] = [];
  const covers = new Set<string>();
  let title = "";
  let heading = false;
  while (stack.length) {
    const [node,inside,inFigure] = stack.pop()!;
    const el = "tagName" in node ? node as Element : null;
    const tag = el?.tagName;
    const attr = (name:string) => el?.attrs.find(a=>a.name===name)?.value ?? "";
    if (tag && ["nav","aside","footer","script","style","noscript","template"].includes(tag)) continue;
    if (tag==="meta" && /^(og:image(:url|:secure_url)?|twitter:image(:src)?)$/i.test(attr("property") || attr("name"))) {
      const cover=imageUrl(attr("content"),base);
      if (cover) covers.add(cover);
    }
    if (tag==="h1" && !heading) {
      heading=true;
      title=normalize(el!.childNodes.map(n=>"value" in n ? n.value : "").join(""));
    }
    const article=inside || tag==="article" || attr("itemprop")==="articleBody";
    const figure=inFigure || tag==="figure";
    if (tag==="img" && (heading || article)) {
      const width=Number(attr("width"));
      const src=imageUrl(attr("data-src") || attr("data-original") || attr("src"),base);
      if (src && (!width || width>=200)) candidates.push({src,alt:normalize(attr("alt")),article,figure});
    }
    if ("childNodes" in node) {
      for(let i=node.childNodes.length-1;i>=0;i--) stack.push([node.childNodes[i],article,figure]);
    }
  }
  // Metadata can rank a visible image, never supply an unrelated social thumbnail.
  return (candidates.find(c=>title.length>10 && c.alt===title) ??
    candidates.find(c=>covers.has(c.src)) ??
    candidates.find(c=>c.article && c.figure) ??
    candidates.find(c=>c.article && c.alt.length>10))?.src ?? null;
}
