import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { resolve } from "node:path";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { dailyReportPdf } from "./dailyPdf";
import { pdfEtag, pdfFilename, pdfResponse } from "./pdfResponse";
import { BASE, busyFacts, line, quietFacts } from "./writing/fixtures";

/** All text shown, recovered from the page content streams (pdf-lib writes built-in-font text as hex strings). */
function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  let out = "";
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let body: string;
    try {
      body = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1");
    } catch {
      continue;
    }
    for (const t of body.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) out += `${Buffer.from(t[1], "hex").toString("latin1")}\n`;
  }
  return out;
}

async function linkCount(bytes: Uint8Array): Promise<{ pages: number; links: string[]; size: [number, number] }> {
  const doc = await PDFDocument.load(bytes);
  const links: string[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i += 1) {
      const a = annots.lookup(i, PDFDict);
      const action = a.lookup(PDFName.of("A"), PDFDict);
      links.push(String(action.get(PDFName.of("URI"))));
    }
  }
  const { width, height } = doc.getPage(0).getSize();
  return { pages: doc.getPageCount(), links, size: [Math.round(width), Math.round(height)] };
}

describe("daily report PDF", () => {
  it("is an A4 PDF with the %PDF header and clickable links", async () => {
    const bytes = await dailyReportPdf(busyFacts(), BASE);
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
    const info = await linkCount(bytes);
    expect(info.size).toEqual([595, 842]);
    expect(info.links.some((l) => l.includes("https://news.example.test/a1"))).toBe(true);
    expect(info.links.some((l) => l.includes(`${BASE}/reports/2026-11-03`))).toBe(true);
    expect(info.links.some((l) => l.includes(`${BASE}/reports/2026-11-03/pdf`))).toBe(true);
  });

  it("is deterministic for the same fact pack, so it can be cached per version", async () => {
    const a = await dailyReportPdf(busyFacts(), BASE);
    const b = await dailyReportPdf(busyFacts(), BASE);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it("carries the header, badge, sections, and footer text", async () => {
    const raw = pdfText(await dailyReportPdf(busyFacts(), BASE));
    expect(raw).toContain("PAPER TRADING");
    expect(raw).toContain("Generated Tue 3 Nov 2026, 08:30 ET");
    expect(raw).toContain("Open positions");
    expect(raw).toContain("What happened to earlier trades");
  });

  it("paginates a long report and survives characters the font cannot encode", async () => {
    const many = Array.from({ length: 24 }, (_, i) => line((i % 20) + 1, { tradeId: `00000000-0000-4000-8000-${String(i + 100).padStart(12, "0")}`, headline: `Caf\u00e9 \u4e2d\u6587 \u2192 headline ${i} with a rather long wording that has to wrap across more than one line of the page` }));
    const bytes = await dailyReportPdf(busyFacts({ bought: many }), BASE);
    const info = await linkCount(bytes);
    expect(info.pages).toBeGreaterThan(1);
  });

  it("renders a quiet day and a failed account read without throwing", async () => {
    await expect(dailyReportPdf(quietFacts(), BASE)).resolves.toBeInstanceOf(Uint8Array);
    await expect(dailyReportPdf(busyFacts({ account: null, degraded: ["account"] }), BASE)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("never links a non-http address", async () => {
    const bytes = await dailyReportPdf(busyFacts({ bought: [line(1, { newsUrl: "javascript:alert(1)" })] }), BASE);
    const info = await linkCount(bytes);
    expect(info.links.every((l) => /https?:\/\//.test(l))).toBe(true);
  });
});

describe("pdfResponse", () => {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
  const req = (h: Record<string, string> = {}) => new Request("https://x.test/reports/2026-11-03/pdf", { headers: h });
  const etag = pdfEtag("pre_open", "2026-11-03", "2026-11-03T13:30:00.000Z");

  it("sends an attachment with the fixed filename, the right type and a cache policy", async () => {
    const r = pdfResponse({ bytes, date: "2026-11-03", etag, request: req() });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/pdf");
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="anchorline-report-2026-11-03.pdf"');
    expect(r.headers.get("cache-control")).toContain("public");
    expect(r.headers.get("etag")).toBe(etag);
    expect(Buffer.from(await r.arrayBuffer()).toString("latin1").startsWith("%PDF")).toBe(true);
  });
  it("answers a matching If-None-Match with 304", () => {
    expect(pdfResponse({ bytes, date: "2026-11-03", etag, request: req({ "if-none-match": etag }) }).status).toBe(304);
  });
  it("the etag changes with the report version", () => {
    expect(pdfEtag("pre_open", "2026-11-03", "a")).not.toBe(pdfEtag("pre_open", "2026-11-03", "b"));
    expect(pdfFilename("2026-11-03")).toBe("anchorline-report-2026-11-03.pdf");
  });
});

describe("pdf route and page wiring", () => {
  const root = process.cwd();
  it("the route is public, dynamic and has no auth import", () => {
    const src = readFileSync(resolve(root, "src/app/reports/[date]/pdf/route.ts"), "utf8");
    expect(src).toMatch(/export async function GET/);
    expect(src).toMatch(/export const dynamic\s*=\s*"force-dynamic"/);
    expect(src).not.toMatch(/CRON_SECRET|authorization/i);
  });
  it("the report page links to the PDF", () => {
    const src = readFileSync(resolve(root, "src/app/reports/[date]/page.tsx"), "utf8");
    expect(src).toContain("Download PDF");
    expect(src).toContain("/pdf");
  });
});
