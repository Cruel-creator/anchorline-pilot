import { createHash } from "node:crypto";

// HTTP side of the PDF download: a fixed attachment filename, no auth, read-only, cached per report version.
// The version is the fact pack's generation time, so the cache turns over exactly when a report is rebuilt.

export const PDF_CACHE_CONTROL = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";

export function pdfFilename(date: string, prefix = "anchorline-report"): string {
  return `${prefix}-${date}.pdf`;
}

export function pdfEtag(kind: string, date: string, version: string): string {
  return `"${createHash("sha256").update(`${kind}|${date}|${version}`).digest("hex").slice(0, 32)}"`;
}

export function pdfResponse(args: { bytes: Uint8Array; date: string; etag: string; request: Request; filenamePrefix?: string }): Response {
  const headers: Record<string, string> = {
    "content-type": "application/pdf",
    "content-disposition": `attachment; filename="${pdfFilename(args.date, args.filenamePrefix)}"`,
    "cache-control": PDF_CACHE_CONTROL,
    etag: args.etag,
    "x-content-type-options": "nosniff",
  };
  if (args.request.headers.get("if-none-match") === args.etag) return new Response(null, { status: 304, headers: { etag: args.etag, "cache-control": PDF_CACHE_CONTROL } });
  return new Response(args.bytes as BodyInit, { status: 200, headers });
}

export const notFound = (): Response => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
