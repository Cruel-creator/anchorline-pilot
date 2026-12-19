import { formatUsd, formatPct, formatSignedUsd } from "@/lib/public/format";
import type { ReportFacts } from "./facts";
import { PDFDocument, PDFFont, PDFPage, PDFString, StandardFonts, rgb } from "pdf-lib";
import { formatEtIst } from "@/lib/public/format";
import { safeHref } from "@/lib/reports/render";
import type { EmailModel, Para } from "./writing/emailModel";

// A4 PDF of a report, drawn from the same block model as the email (and so from the same fact pack). No native
// dependencies: pdf-lib with the built-in Helvetica faces. Links are real URI annotations; only http and https
// addresses are ever linked. Output is deterministic for a given input (the creation date is fixed to the
// generation time of the fact pack), which is what lets it be cached per report version.

const PAGE = { w: 595.28, h: 841.89 };
const M = { l: 48, r: 48, t: 56, b: 64 };
const TEAL = rgb(0.04, 0.31, 0.24);
const INK = rgb(0.09, 0.09, 0.09);
const MUTED = rgb(0.32, 0.32, 0.35);
const RULE = rgb(0.83, 0.83, 0.85);
const AMBER = rgb(0.57, 0.31, 0.03);

export interface PdfInput {
  /** Header title, such as "Pre-open report". */
  summary?: Pick<ReportFacts,"account"|"sold"|"truncated">;
  title: string;
  /** Header sub line, such as "Tue 3 Nov 2026". */
  subtitle: string;
  model: EmailModel;
  /** When the underlying fact pack was generated; printed as "Generated <time> ET". */
  generatedAt: Date;
}

interface Word {
  text: string;
  href?: string;
  quoted?: boolean;
}

function wordsOf(p: Para): Word[] {
  const out: Word[] = [];
  for (const r of p) {
    const href = r.href ? (safeHref(r.href) ?? undefined) : undefined;
    for (const piece of r.t.split(/(\s+)/)) {
      if (piece === "") continue;
      out.push({ text: piece, href, quoted: r.quoted });
    }
  }
  return out;
}

class Writer {
  page!: PDFPage;
  y = 0;
  pages: PDFPage[] = [];
  constructor(
    readonly doc: PDFDocument,
    readonly font: PDFFont,
    readonly bold: PDFFont,
    private readonly headerLabel: string,
  ) {
    this.newPage();
  }

  /** Replaces characters the built-in font cannot encode. */
  safe(text: string, font: PDFFont = this.font): string {
    const set = new Set(font.getCharacterSet());
    let out = "";
    for (const ch of text.replace(/\u00a0/g, " ").replace(/\u2014/g, " - ")) {
      const cp = ch.codePointAt(0) as number;
      out += set.has(cp) ? ch : "?";
    }
    return out;
  }

  newPage(): void {
    this.page = this.doc.addPage([PAGE.w, PAGE.h]);
    this.pages.push(this.page);
    this.y = PAGE.h - M.t;
    if (this.pages.length > 1) {
      this.page.drawText(this.safe(this.headerLabel), { x: M.l, y: PAGE.h - 32, size: 8, font: this.font, color: MUTED });
    }
  }

  ensure(h: number): void {
    if (this.y - h < M.b) this.newPage();
  }

  link(x: number, y: number, w: number, h: number, url: string): void {
    const annot = this.doc.context.register(
      this.doc.context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [x, y, x + w, y + h],
        Border: [0, 0, 0],
        A: { Type: "Action", S: "URI", URI: PDFString.of(url) },
      }),
    );
    this.page.node.addAnnot(annot);
  }

  /** Wrapped paragraph. Returns nothing; advances y. */
  paragraph(p: Para, opts: { size?: number; bold?: boolean; indent?: number; color?: ReturnType<typeof rgb>; gap?: number } = {}): void {
    const size = opts.size ?? 10;
    const lead = size * 1.4;
    const indent = opts.indent ?? 0;
    const maxW = PAGE.w - M.l - M.r - indent;
    const font = opts.bold ? this.bold : this.font;
    const words = wordsOf(p).map((w) => ({ ...w, text: this.safe(w.text, font) }));
    let line: Word[] = [];
    let lineW = 0;
    const flush = () => {
      if (line.length === 0) return;
      this.ensure(lead);
      let x = M.l + indent;
      const base = this.y - size;
      for (const w of line) {
        const width = font.widthOfTextAtSize(w.text, size);
        const isLink = w.href !== undefined && w.text.trim() !== "";
        this.page.drawText(w.text, { x, y: base, size, font, color: isLink ? TEAL : (opts.color ?? INK) });
        if (isLink && w.href) {
          this.page.drawLine({ start: { x, y: base - 1.5 }, end: { x: x + width, y: base - 1.5 }, thickness: 0.5, color: TEAL });
          this.link(x, base - 2, width, size + 3, w.href);
        }
        x += width;
      }
      this.y -= lead;
      line = [];
      lineW = 0;
    };
    for (const w of words) {
      const width = font.widthOfTextAtSize(w.text, size);
      if (/^\s+$/.test(w.text)) {
        if (line.length > 0 && lineW + width <= maxW) {
          line.push(w);
          lineW += width;
        }
        continue;
      }
      if (lineW + width > maxW && line.length > 0) {
        while (line.length > 0 && /^\s+$/.test(line[line.length - 1].text)) line.pop();
        flush();
      }
      line.push(w);
      lineW += width;
    }
    while (line.length > 0 && /^\s+$/.test(line[line.length - 1].text)) line.pop();
    flush();
    this.y -= opts.gap ?? 4;
  }

  heading(text: string): void {
    this.ensure(34);
    this.y -= 10;
    this.page.drawText(this.safe(text, this.bold), { x: M.l, y: this.y - 12, size: 12, font: this.bold, color: TEAL });
    this.y -= 18;
    this.page.drawLine({ start: { x: M.l, y: this.y }, end: { x: PAGE.w - M.r, y: this.y }, thickness: 0.6, color: RULE });
    this.y -= 6;
  }

  table(head: string[], rows: string[][]): void {
    const size = 9;
    const usable = PAGE.w - M.l - M.r;
    const natural = head.map((h, i) => Math.max(this.bold.widthOfTextAtSize(this.safe(h, this.bold), size), ...rows.map((r) => this.font.widthOfTextAtSize(this.safe(r[i] ?? ""), size))) + 14);
    const total = natural.reduce((a, b) => a + b, 0);
    const widths = total > usable ? natural.map((w) => (w * usable) / total) : natural;
    const rowH = size * 1.9;
    const cell = (text: string, w: number, font: PDFFont): string => {
      let t = this.safe(text, font);
      while (t.length > 1 && font.widthOfTextAtSize(t, size) > w - 8) t = `${t.slice(0, -2)}.`;
      return t;
    };
    this.ensure(rowH * (rows.length + 1));
    let x = M.l;
    head.forEach((h, i) => {
      this.page.drawText(cell(h, widths[i], this.bold), { x, y: this.y - size - 2, size, font: this.bold, color: INK });
      x += widths[i];
    });
    this.y -= rowH;
    this.page.drawLine({ start: { x: M.l, y: this.y + 3 }, end: { x: PAGE.w - M.r, y: this.y + 3 }, thickness: 0.6, color: RULE });
    for (const r of rows) {
      this.ensure(rowH);
      x = M.l;
      r.forEach((c, i) => {
        this.page.drawText(cell(c, widths[i], this.font), { x, y: this.y - size - 2, size, font: this.font, color: INK });
        x += widths[i];
      });
      this.y -= rowH;
    }
    this.y -= 6;
  }
}

export async function renderReportPdf(input: PdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(`Anchorline ${input.title} ${input.subtitle}`);
  doc.setAuthor("Anchorline Pilot");
  doc.setCreator("Anchorline Pilot");
  doc.setProducer("pdf-lib");
  doc.setCreationDate(input.generatedAt);
  doc.setModificationDate(input.generatedAt);

  const w = new Writer(doc, font, bold, `Anchorline Pilot - ${input.title} - ${input.subtitle} - PAPER TRADING`);

  // Header: brand, title, date, and the paper-trading badge.
  w.page.drawText("ANCHORLINE PILOT", { x: M.l, y: w.y - 9, size: 9, font: bold, color: MUTED });
  const badge = "PAPER TRADING";
  const bw = bold.widthOfTextAtSize(badge, 9) + 14;
  const bx = PAGE.w - M.r - bw;
  w.page.drawRectangle({ x: bx, y: w.y - 14, width: bw, height: 18, borderColor: AMBER, borderWidth: 1, color: rgb(1, 0.97, 0.9) });
  w.page.drawText(badge, { x: bx + 7, y: w.y - 9, size: 9, font: bold, color: AMBER });
  w.y -= 30;
  w.page.drawText(w.safe(input.title, bold), { x: M.l, y: w.y - 18, size: 20, font: bold, color: INK });
  w.y -= 26;
  w.page.drawText(w.safe(input.subtitle), { x: M.l, y: w.y - 11, size: 11, font, color: MUTED });
  w.y -= 22;
  w.page.drawLine({ start: { x: M.l, y: w.y }, end: { x: PAGE.w - M.r, y: w.y }, thickness: 1, color: TEAL });
  w.y -= 12;

  const snapshot=input.summary?.account;
  if (snapshot) {
    const top=w.y;
    const width=PAGE.w-M.l-M.r;
    const paper=rgb(1,1,1);
    const light=rgb(.81,.91,.86);
    const text=(s:string,x:number,y:number,size:number,face:PDFFont=font,color=paper)=>{
      w.page.drawText(w.safe(s,face),{x,y:top-y,font:face,size,color});
    };
    w.page.drawRectangle({x:M.l,y:top-108,width,height:108,color:rgb(.04,.22,.19)});
    text("PORTFOLIO VALUE    /    USD",M.l+16,23,8,bold,light);
    text(formatUsd(snapshot.equity),M.l+16,56,25,bold);
    text(formatSignedUsd(snapshot.pnlVsStart)+"  ("+formatPct(snapshot.returnPct)+") since start",M.l+16,84,10);
    const ratio=Number(snapshot.cash)/Number(snapshot.equity);
    const left=M.l+278;
    if (ratio>=0 && ratio<=1) {
      text("ALLOCATION",left,23,8,bold,light);
      w.page.drawRectangle({x:left,y:top-52,width:200,height:9,color:rgb(.48,.71,.64)});
      w.page.drawRectangle({x:left,y:top-52,width:200*(1-ratio),height:9,color:rgb(.81,.94,.63)});
      text("Invested "+((1-ratio)*100).toFixed(1)+"%",left,72,10);
      text("Cash "+(ratio*100).toFixed(1)+"%",left+116,72,10);
    }
    text(snapshot.openPositions+" open positions",left,91,9,font,light);
    w.y-=126;
    const sales=(input.summary?.sold ?? []).filter(t=>t.pnl!==null && Number.isFinite(Number(t.pnl)))
      .sort((a,b)=>Math.abs(Number(b.pnl))-Math.abs(Number(a.pnl))).slice(0,5);
    if (sales.length) {
      text("LARGEST SALES BY ABSOLUTE PROFIT OR LOSS   /   USD",M.l,140,8,bold,TEAL);
      const peak=Math.max(.01,...sales.map(t=>Math.abs(Number(t.pnl))));
      const mid=M.l+235;
      sales.forEach((s,i)=>{
        const amount=Number(s.pnl);
        const length=Math.abs(amount)/peak*156;
        const y=161+i*17;
        text(s.symbol.slice(0,10),M.l,y,10,bold,INK);
        w.page.drawRectangle({x:mid-(amount<0?length:0),y:top-y+1,width:length,height:6,color:amount<0?rgb(.75,.31,.2):TEAL});
        w.page.drawRectangle({x:mid,y:top-y-3,width:.6,height:15,color:RULE});
        const label=formatSignedUsd(s.pnl!);
        text(label,PAGE.w-M.r-bold.widthOfTextAtSize(label,10),y,10,bold,INK);
      });
      w.y-=42+17*sales.length;
    }
  }
  const m = input.model;
  if (m.lead) w.paragraph(m.lead, { size: 12, bold: true, gap: 8 });
  for (const s of m.sections) {
    w.heading(s.heading);
    for (const p of s.paras) w.paragraph(p, { gap: 5 });
    if (s.table) w.table(s.table.head, s.table.rows);
  }
  if (m.closing) {
    w.y -= 8;
    w.paragraph(m.closing, { gap: 6 });
  }
  if (m.footer) w.paragraph(m.footer, { size: 9, color: MUTED });

  // Footers, once the page count is known.
  const label = `Generated ${formatEtIst(input.generatedAt).et}`;
  const total = w.pages.length;
  w.pages.forEach((pg, i) => {
    pg.drawLine({ start: { x: M.l, y: 44 }, end: { x: PAGE.w - M.r, y: 44 }, thickness: 0.5, color: RULE });
    pg.drawText(w.safe(label), { x: M.l, y: 30, size: 8, font, color: MUTED });
    const pageText = `Page ${i + 1} of ${total}`;
    pg.drawText(pageText, { x: PAGE.w - M.r - font.widthOfTextAtSize(pageText, 8), y: 30, size: 8, font, color: MUTED });
    pg.drawText("Paper trading only. Every trade shown is simulated.", { x: M.l, y: 19, size: 7, font, color: MUTED });
  });

  return doc.save({ useObjectStreams: false });
}

