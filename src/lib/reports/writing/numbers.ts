import Decimal from "decimal.js";

// Number check for writer output (build prompt 12.4): every number in authored text must appear in the fact pack.
// The allowed set holds each numeric value in the pack plus its natural roundings, its percent form (for fractions)
// and every digit run found in the pack's strings (dates, headlines, rationales).

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const NUMBER_RE = /[+-]?\$?\d[\d,]*(?:\.\d+)?%?/g;

/** Canonical form of a number token: no sign, currency, commas or percent, no trailing zeros. Null when not numeric. */
export function canon(token: string): string | null {
  const t = token.replace(/[$,%+\s]/g, "").replace(/^-/, "");
  if (!/^\d+(?:\.\d+)?$/.test(t)) return null;
  const d = new D(t);
  return d.isFinite() ? d.toFixed() : null;
}

/** Every number token in the text, as written. */
export function extractNumbers(text: string): string[] {
  return (text.match(NUMBER_RE) ?? []).map((s) => s.replace(/[.,]+$/, ""));
}

function addVariants(set: Set<string>, value: Decimal): void {
  const abs = value.abs();
  for (const v of [abs, abs.times(100)]) {
    set.add(v.toFixed());
    for (const dp of [0, 1, 2, 3]) set.add(v.toDecimalPlaces(dp).toFixed());
  }
}

function walk(node: unknown, set: Set<string>): void {
  if (node === null || node === undefined) return;
  if (typeof node === "number") {
    if (Number.isFinite(node)) addVariants(set, new D(node));
    return;
  }
  if (typeof node === "string") {
    if (/^-?\d+(?:\.\d+)?$/.test(node.trim())) addVariants(set, new D(node.trim()));
    for (const tok of extractNumbers(node)) {
      const c = canon(tok);
      if (c !== null) {
        set.add(c);
        // Leading zeros in dates ("2026-11-03") read as 3 as well.
        set.add(new D(c).toFixed());
      }
    }
    // Dates: every digit run on its own.
    for (const run of node.match(/\d+/g) ?? []) set.add(new D(run).toFixed());
    return;
  }
  if (Array.isArray(node)) {
    for (const x of node) walk(x, set);
    return;
  }
  if (typeof node === "object") for (const x of Object.values(node as Record<string, unknown>)) walk(x, set);
}

/** Allowed numbers for a fact pack. `extra` adds derived values (counts, the hold length). */
export function allowedNumbers(pack: unknown, extra: readonly number[] = []): Set<string> {
  const set = new Set<string>();
  walk(pack, set);
  for (const n of extra) addVariants(set, new D(n));
  return set;
}

/** The number tokens in the text that are not in the allowed set. Empty when clean. */
export function unknownNumbers(text: string, allowed: ReadonlySet<string>): string[] {
  const bad: string[] = [];
  for (const tok of extractNumbers(text)) {
    const c = canon(tok);
    if (c !== null && !allowed.has(c)) bad.push(tok);
  }
  return bad;
}
