import { useId, type ReactNode } from "react";
import { formatEtIst, formatPct, formatSignedUsd } from "@/lib/public/format";
import { freshnessStamp } from "@/lib/dash/fmt";
import { dec, pnlTone } from "@/lib/dash/num";

// Small shared primitives. Server components only. Green and red are used for P&L alone; everything else is neutral
// grey with the single teal accent. Numbers carry tabular figures from the body font settings.

/** A term with a plain-words tooltip, reachable by hover and keyboard focus. */
export function Term({ tip, children }: { tip: string; children: ReactNode }) {
  const id = useId();
  return (
    <span className="tip" tabIndex={0} aria-describedby={id}>
      {children}
      <span id={id} role="tooltip" className="tip-body">
        {tip}
      </span>
    </span>
  );
}

export function PageShell({
  title,
  lede,
  asOf,
  now,
  width = "wide",
  children,
  dataView,
}: {
  title: string;
  lede?: string;
  asOf: Date;
  now?: Date;
  width?: "narrow" | "wide" | "hero";
  children?: ReactNode;
  dataView?: string;
}) {
  const stamp = formatEtIst(asOf);
  return (
    <main data-view={dataView} className={`mx-auto w-full flex-1 px-4 py-5 sm:px-6 ${width === "wide" ? "max-w-7xl" : width === "hero" ? "max-w-4xl" : "max-w-3xl"}`}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
        <div>
          <h1 className="font-serif text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{title}</h1>
          {lede ? <p className="mt-1 max-w-2xl text-sm text-muted">{lede}</p> : null}
        </div>
        <p data-freshness={asOf.toISOString()} title={stamp.both} className="text-xs text-faint">
          {freshnessStamp(asOf, now ?? new Date())}
        </p>
      </div>
      {children}
      <p className="mt-8 border-t border-line pt-3 text-xs text-faint">
        Read-only view of a paper-trading pilot. Data as of {stamp.both}. Nothing here moves money.
      </p>
    </main>
  );
}

export function Card({ title, tip, aside, children, className = "", id }: { title?: string; tip?: string; aside?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} data-reveal className={`lift rounded-lg border border-line bg-card shadow-[0_1px_2px_rgba(17,24,39,0.04)] ${className}`}>
      {title ? (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-sm font-semibold text-ink">{tip ? <Term tip={tip}>{title}</Term> : title}</h2>
          {aside ? <div className="text-xs text-faint">{aside}</div> : null}
        </header>
      ) : null}
      <div className="p-4">{children}</div>
    </section>
  );
}

const TONE: Record<string, string> = { pos: "text-pos", neg: "text-neg", flat: "text-ink" };

/** Signed dollar P&L with colour and a sign character, so colour is never the only signal. */
export function Pnl({ v, pct, className = "" }: { v: string | null | undefined; pct?: string | null; className?: string }) {
  if (v === null || v === undefined || !dec(v)) return <span className={`text-faint ${className}`}>—</span>;
  const tone = pnlTone(v);
  return (
    <span className={`${TONE[tone]} ${className}`}>
      {formatSignedUsd(v)}
      {pct !== undefined && pct !== null && dec(pct) ? <span className="ml-1 text-[0.85em] opacity-80">({formatPct(pct)})</span> : null}
    </span>
  );
}

export function PctPnl({ v, className = "" }: { v: string | null | undefined; className?: string }) {
  if (!v || !dec(v)) return <span className={`text-faint ${className}`}>—</span>;
  return <span className={`${TONE[pnlTone(v)]} ${className}`}>{formatPct(v)}</span>;
}

export function Kpi({ label, tip, value, sub, big = false, tone = "teal" }: { label: string; tip?: string; value: ReactNode; sub?: ReactNode; big?: boolean; tone?: "teal" | "amber" }) {
  return (
    <div data-reveal data-tone={tone} className="kpi lift min-w-0 rounded-lg border px-3.5 py-3">
      <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">{tip ? <Term tip={tip}>{label}</Term> : label}</p>
      <p data-kpi-value className={`mt-1 font-semibold leading-tight text-ink ${big ? "text-3xl sm:text-4xl" : "text-xl"}`}>{value}</p>
      {sub ? <p className="mt-0.5 text-xs text-muted">{sub}</p> : null}
    </div>
  );
}

export type PillTone = "ok" | "warn" | "bad" | "info" | "neutral";
const PILL: Record<PillTone, string> = {
  ok: "bg-pos-soft text-pos",
  warn: "bg-warn-soft text-warn",
  bad: "bg-neg-soft text-neg",
  info: "bg-accent-soft text-accent",
  neutral: "bg-zinc-100 text-muted",
};

export function Pill({ tone, children, title }: { tone: PillTone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${PILL[tone]}`}>
      {children}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-md border border-dashed border-line-strong bg-white px-4 py-6 text-center text-sm text-muted">{children}</p>;
}

export function Unavailable({ what = "Account data" }: { what?: string }) {
  return (
    <p role="status" className="rounded-md border border-amber-300 bg-warn-soft px-3 py-2 text-sm text-warn">
      {what} unavailable right now. Figures that depend on it show a dash and will return on the next refresh.
    </p>
  );
}

export function ExtLink({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return <span>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:text-teal-900">
      {children}
    </a>
  );
}
