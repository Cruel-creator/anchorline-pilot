// Anti-slop lint (build prompt 12.4). Pure: it checks text WE author (template lines and Gemini phrasing), never
// quoted headlines. Reasons are codes only, so a failure never echoes the text back.

export const MAX_SENTENCE_WORDS = 30;
export const MAX_AVG_SENTENCE_WORDS = 20;

const BANNED: { id: string; re: RegExp }[] = [
  { id: "delve", re: /\bdelv(?:e|es|ed|ing)\b/i },
  { id: "leverage", re: /\bleverag(?:e|es|ed|ing)\b/i },
  { id: "robust", re: /\brobust(?:ly|ness)?\b/i },
  { id: "seamless", re: /\bseamless(?:ly)?\b/i },
  { id: "exciting", re: /\bexcit(?:ing|ed|ement)\b/i },
  { id: "hope-finds-well", re: /\bhope\s+this\s+(?:email\s+|message\s+)?finds\s+you\b/i },
  { id: "in-conclusion", re: /\bin\s+conclusion\b/i },
  { id: "worth-noting", re: /\bit(?:'|’)?s\s+worth\s+noting\b|\bit\s+is\s+worth\s+noting\b/i },
  { id: "navigate", re: /\bnavigat(?:e|es|ed|ing|ion)\b/i },
  { id: "landscape", re: /\blandscape\b/i },
  { id: "tapestry", re: /\btapestry\b/i },
  { id: "game-changer", re: /\bgame[\s-]?chang(?:er|ers|ing)\b/i },
  { id: "unlock", re: /\bunlock(?:s|ed|ing)?\b/i },
  { id: "elevate", re: /\belevat(?:e|es|ed|ing)\b/i },
  { id: "connector-start", re: /(?:^|[.?]\s+)(?:Moreover|Furthermore|Additionally)\b/ },
  { id: "hedge-stack", re: /\b(?:may|might|could|can)\s+(?:potentially|possibly|perhaps)\b|\bpotentially\s+(?:may|might|could)\b/i },
  { id: "filler", re: /\b(?:dive\s+into|at\s+the\s+end\s+of\s+the\s+day|cutting-edge|testament\s+to|stay\s+tuned)\b/i },
];

const EMOJI_RE = /\p{Extended_Pictographic}/u;

export type LintCode = string;

// Abbreviations whose full stop must not end a sentence.
const ABBREVIATIONS = /\b(?:Mr|Mrs|Ms|Dr|vs|Inc|Corp|Ltd|Co|No|U\.S|e\.g|i\.e|approx)\./g;
const DOT = "\u0001";

export function splitSentences(text: string): string[] {
  const protectedText = text
    .replace(ABBREVIATIONS, (m) => m.replace(/\./g, DOT))
    .replace(/(\d)\.(\d)/g, `$1${DOT}$2`);
  return protectedText
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.split(DOT).join(".").trim())
    .filter((s) => s.length > 0);
}

export const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** Lint one piece of authored prose. Empty result means clean. */
export function lintText(text: string): LintCode[] {
  const issues = new Set<LintCode>();
  if (text.includes("—")) issues.add("char:em-dash");
  if (text.includes("!")) issues.add("char:exclamation");
  if (EMOJI_RE.test(text)) issues.add("char:emoji");
  for (const b of BANNED) if (b.re.test(text)) issues.add(`banned:${b.id}`);
  const sentences = splitSentences(text);
  const counts = sentences.map(wordCount);
  if (counts.some((n) => n > MAX_SENTENCE_WORDS)) issues.add("sentence:too-long");
  if (counts.length >= 2 && counts.reduce((a, b) => a + b, 0) / counts.length >= MAX_AVG_SENTENCE_WORDS) issues.add("sentence:average-long");
  return [...issues];
}

/** Rewrites the three hard characters in text we only quote (a headline): em dash, exclamation mark, emoji. */
export function sanitiseQuoted(text: string): string {
  return text
    .replace(/\s*—\s*/g, " - ")
    .replace(/!/g, "")
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}
