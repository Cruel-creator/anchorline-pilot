import { expect, it } from "vitest";
import { articleUrl, leadImage } from "./articleImage";
const page = "https://www.abcbourse.com/marches/stmicroelectronics-bondit-apres-un-nouveau-contrat-dans-l-ia-avec-aws_707719";
it("resolves a relative lead image and skips navigation", () => {
  const title = "STMicroelectronics bondit après un nouveau contrat dans l'IA avec AWS";
  expect(leadImage(`<nav><img src="/icon.jpg"></nav><h1>${title}</h1><img alt="${title}" src="/imgabc/696-c.jpg">`,page)).toBe("https://www.abcbourse.com/imgabc/696-c.jpg");
});
it("does not use a social thumbnail absent from the body", () => {
  expect(leadImage('<meta property="og:image" content="/unrelated.jpg"><h1>News</h1>',page)).toBeNull();
});
it("selects only one article image", () => {
  expect(leadImage('<article><figure><img src="/logo.jpg"><img data-src="/one.jpg"><img src="/two.jpg"></figure></article>',page)).toBe("https://www.abcbourse.com/one.jpg");
});
it("rejects unsupported pages and unsafe sources", () => {
  expect(articleUrl(page)).toBe(page);
  expect(articleUrl("https://www.businesswire.com/newsroom/industry/health")).toBeNull();
  expect(articleUrl("https://localhost/news/123")).toBeNull();
  expect(leadImage('<article><figure><img src="javascript:test"></figure></article>',page)).toBeNull();
});
