import { safeHttpUrl } from "@/lib/public/format";
import { escapeHtml } from "@/lib/reports/render";
import { lintText } from "./lint";
import { unknownNumbers } from "./numbers";

// One block model for every written email (daily, weekly, acknowledgement). Plain text first, light HTML second:
// one column, system font, a table where a table helps, no images. Authored prose is linted and number-checked;
// quoted runs (a headline) are shown but never linted.

export interface Run {
  t: string;
  href?: string;
  /** Text that is not ours (a headline): shown as given, never linted. */
  quoted?: boolean;
}
export type Para = Run[];

export interface Section {
  heading: string;
  paras: Para[];
  table?: { head: string[]; rows: string[][] };
}

export interface EmailModel {
  subject: string;
  greeting?: string;
  lead?: Para;
  sections: Section[];
  closing?: Para;
  /** Small print: links to the online copy. Not linted. */
  footer?: Para;
  /** Allowed only on acknowledgement emails; the one place a dash is fine. */
  signoff?: string;
}

export const txt = (t: string): Run => ({ t });
export const quote = (t: string): Run => ({ t, quoted: true });
export function link(t: string, url: string | null | undefined): Run {
  const href = safeHttpUrl(url);
  return href ? { t, href } : { t: `${t} (no link stored)` };
}

/** Prose as the linter sees it: quoted runs become a placeholder, link addresses are dropped. */
export function authoredOf(p: Para): string {
  return p.map((r) => (r.quoted ? "X" : r.t)).join("");
}

export function authoredParas(m: EmailModel): Para[] {
  return [...(m.lead ? [m.lead] : []), ...m.sections.flatMap((s) => s.paras), ...(m.closing ? [m.closing] : [])];
}

/** Lint codes and unknown numbers for every authored paragraph. */
export function checkModel(m: EmailModel, allowed: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const p of authoredParas(m)) {
    const text = authoredOf(p);
    out.push(...lintText(text));
    const bad = unknownNumbers(text, allowed);
    if (bad.length > 0) out.push("number:not-in-fact-pack");
  }
  out.push(...lintText(m.sections.map((s) => s.heading).join(". ")).filter((c) => c.startsWith("char:") || c.startsWith("banned:")));
  return [...new Set(out)];
}

const runText = (r: Run): string => (r.href ? `${r.t} <${r.href}>` : r.t);
const paraText = (p: Para): string => p.map(runText).join("");

function padRow(cells: string[], widths: number[]): string {
  return cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
}

export function renderModelText(m: EmailModel): string {
  const out: string[] = [];
  if (m.greeting) out.push(m.greeting, "");
  if (m.lead) out.push(paraText(m.lead), "");
  for (const s of m.sections) {
    out.push(s.heading);
    for (const p of s.paras) out.push(paraText(p));
    if (s.table) {
      const all = [s.table.head, ...s.table.rows];
      const widths = s.table.head.map((_, i) => Math.max(...all.map((r) => (r[i] ?? "").length)));
      out.push(padRow(s.table.head, widths));
      for (const r of s.table.rows) out.push(padRow(r, widths));
    }
    out.push("");
  }
  if (m.closing) out.push(paraText(m.closing), "");
  if (m.footer) out.push(paraText(m.footer), "");
  if (m.signoff) out.push(m.signoff);
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

const runHtml = (r: Run): string => (r.href ? `<a href="${escapeHtml(r.href)}" style="color:#0f766e">${escapeHtml(r.t)}</a>` : escapeHtml(r.t));
const paraHtml = (p: Para): string => p.map(runHtml).join("");

export function renderModelHtml(m: EmailModel): string {
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const body: string[] = [];
  if (m.greeting) body.push(`<p style="margin:0 0 12px">${escapeHtml(m.greeting)}</p>`);
  if (m.lead) body.push(`<p style="margin:0 0 16px;font-size:16px"><strong>${paraHtml(m.lead)}</strong></p>`);
  for (const s of m.sections) {
    body.push(`<h2 style="font-size:15px;margin:20px 0 6px;padding-bottom:3px;border-bottom:1px solid #d4d4d8">${escapeHtml(s.heading)}</h2>`);
    for (const p of s.paras) body.push(`<p style="margin:0 0 8px">${paraHtml(p)}</p>`);
    if (s.table) {
      const th = s.table.head
        .map((h) => `<th align="left" style="padding:4px 10px 4px 0;border-bottom:1px solid #d4d4d8;font-weight:600">${escapeHtml(h)}</th>`)
        .join("");
      const rows = s.table.rows
        .map((r) => `<tr>${r.map((c) => `<td style="padding:4px 10px 4px 0">${escapeHtml(c)}</td>`).join("")}</tr>`)
        .join("");
      body.push(`<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:4px 0 8px;font-size:13px"><tr>${th}</tr>${rows}</table>`);
    }
  }
  if (m.closing) body.push(`<p style="margin:20px 0 8px">${paraHtml(m.closing)}</p>`);
  if (m.footer) body.push(`<p style="margin:16px 0 0;color:#52525b;font-size:12px">${paraHtml(m.footer)}</p>`);
  if (m.signoff) body.push(`<p style="margin:16px 0 0">${escapeHtml(m.signoff)}</p>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(m.subject)}</title></head><body style="margin:0;padding:16px;background:#ffffff;color:#171717;font-family:${font};font-size:14px;line-height:1.5"><div style="max-width:640px;margin:0 auto">${body.join("")}</div></body></html>`;
}

export function modelToEmail(m: EmailModel): { subject: string; text: string; html: string } {
  return { subject: m.subject.replace(/[\r\n]+/g, " "), text: renderModelText(m), html: renderModelHtml(m) };
}
