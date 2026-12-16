// Splits text around the first case-insensitive occurrence of a verbatim quote so the caller can wrap the match in
// <mark>. Pure string work: the pieces are rendered through React escaping, never as HTML.
export function splitAroundQuote(text: string | null | undefined, quote: string | null | undefined): { before: string; match: string; after: string } | null {
  const t = text ?? "";
  const q = (quote ?? "").trim();
  if (q.length < 8 || t.length === 0) return null;
  const i = t.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return null;
  return { before: t.slice(0, i), match: t.slice(i, i + q.length), after: t.slice(i + q.length) };
}
