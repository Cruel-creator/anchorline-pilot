import { ChartProbe } from "./ChartProbe";
import Link from "next/link";
import type { ReactNode } from "react";
import { RANGES, type RangeKey } from "@/lib/dash/range";
import type { SeriesPoint } from "@/lib/dash/metrics";
import { Pnl, Term } from "./ui";

// Direction B ("hero chart") building blocks for /owner and /family: one big number, one big line, quiet cards.
// Server components, inline SVG, no client code. Green and red appear only on the change line.

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** Monotone cubic path through the points: smooth without overshooting the data. */
function smooth(pts: ReadonlyArray<readonly [number, number]>): string {
  const n = pts.length;
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    dx.push(pts[i + 1][0] - pts[i][0]);
    m.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0] || 1));
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i += 1) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i += 1) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const h = dx[i] / 3;
    d += ` C${(pts[i][0] + h).toFixed(1)},${(pts[i][1] + t[i] * h).toFixed(1)} ${(pts[i + 1][0] - h).toFixed(1)},${(pts[i + 1][1] - t[i + 1] * h).toFixed(1)} ${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}

function ChartSvg({
  points,
  baseline,
  comparison,
  label,
  w,
  h,
  font,
  hidden,
  className,
}: {
  points: readonly SeriesPoint[];
  baseline: number;
  comparison?: readonly SeriesPoint[];
  label: string;
  w: number;
  h: number;
  font: number;
  hidden: boolean;
  className: string;
}) {
  const vals = points.map((p) => p.value).concat([baseline], (comparison ?? []).map((p) => p.value));
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  // A flat or near-flat series must not be stretched into a cliff: keep at least a 1% span around the middle.
  const minSpan = Math.max(Math.abs(baseline) * 0.01, 1);
  if (hi - lo < minSpan) {
    const mid = (hi + lo) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  const pad = (hi - lo) * 0.18;
  lo -= pad;
  hi += pad;
  const padL = 12;
  const padR = 16;
  const padT = 14;
  const padB = font + 14;
  const x = (i: number, n: number) => padL + (i / (n - 1)) * (w - padL - padR);
  const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB);
  const xy = points.map((p, i) => [x(i, points.length), y(p.value)] as const);
  const line = smooth(xy);
  const bottom = h - padB;
  const area = `${line} L${xy[xy.length - 1][0].toFixed(1)},${bottom} L${xy[0][0].toFixed(1)},${bottom} Z`;
  const [ex, ey] = xy[xy.length - 1];
  const last = points[points.length - 1];
  const up = last.value >= baseline;
  const cmp = comparison && comparison.length >= 2 ? smooth(comparison.map((p, i) => [x(i, comparison.length), y(p.value)] as const)) : null;
  const by = y(baseline);
  return (
    <div className={className}>
    <ChartProbe baseline={baseline} samples={points.map((p,i)=>({label:p.date,value:p.value,x:xy[i][0]/w,y:xy[i][1]/h}))}>
    <svg viewBox={`0 0 ${w} ${h}`} role={hidden ? undefined : "img"} aria-label={hidden ? undefined : label} aria-hidden={hidden || undefined} className="h-auto w-full">
      {hidden ? null : <title>{label}</title>}
      <line x1={padL} x2={w - padR} y1={by} y2={by} stroke="var(--faint)" strokeWidth="1" strokeDasharray="4 4" />
      <text x={padL} y={up ? by + font + 4 : by - 6} fontSize={font} fill="var(--faint)">
        {usd(baseline)} start
      </text>
      <path d={area} fill="var(--accent)" fillOpacity="0.08" />
      {cmp ? <path d={cmp} fill="none" stroke="var(--faint)" strokeWidth="1.25" strokeDasharray="2 3" /> : null}
      <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={ex} cy={ey} r="6" fill="var(--card)" />
      <circle cx={ex} cy={ey} r="4" fill="var(--accent)" />
      <text x={ex} y={up ? ey - 12 : ey + font + 10} textAnchor="end" fontSize={font + 2} fontWeight="600" fill="var(--ink)">
        {usd(last.value)}
      </text>
      <text x={padL} y={h - 4} fontSize={font} fill="var(--faint)">
        {points[0].date.replace("~start", "")}
      </text>
      <text x={w - padR} y={h - 4} textAnchor="end" fontSize={font} fill="var(--faint)">
        {last.date}
      </text>
    </svg>
    </ChartProbe></div>
  );
}

/** Full-width equity line. Two viewBoxes (compact under 640px, wide above) keep the type readable at 375px. */
export function HeroChart({ points, baseline, label, comparison, note }: { points: readonly SeriesPoint[]; baseline: number; label: string; comparison?: readonly SeriesPoint[]; note?: ReactNode }) {
  if (points.length < 2) return <p className="py-10 text-center text-sm text-muted">Waiting for two dated portfolio values. The starting balance is only a reference.</p>;
  return (
    <figure data-hero-chart className="m-0">
      <ChartSvg points={points} baseline={baseline} comparison={comparison} label={label} w={420} h={260} font={12} hidden={false} className="sm:hidden" />
      <ChartSvg points={points} baseline={baseline} comparison={comparison} label={label} w={840} h={320} font={13} hidden className="hidden sm:block" />
      <figcaption className="mt-2 text-xs text-faint">{note ?? "Dashed line: the starting value."}</figcaption>
    </figure>
  );
}

export function RangeChips({ base, range }: { base: string; range: RangeKey }) {
  return (
    <nav aria-label="Chart range" data-range-chips className="flex gap-0.5 sm:gap-1">
      {RANGES.filter(r => r.key === "1w" || r.key === "all" || r.key === range).map((r) => (
        <Link
          key={r.key}
          href={r.key === "all" ? base : `${base}?range=${r.key}`}
          scroll={false}
          aria-current={range === r.key ? "true" : undefined}
          className={`inline-flex min-h-9 min-w-10 items-center justify-center rounded-full px-3 text-sm font-semibold transition-colors ${range === r.key ? "bg-accent-soft text-accent shadow-[inset_0_-2px_0_var(--accent-2)]" : "text-muted hover:bg-accent-soft/60 hover:text-ink"}`}
        >
          {r.label}
        </Link>
      ))}
    </nav>
  );
}

/** The big number, with the change since the start directly beneath it. */
export function HeroFigure({ label, tip, value, pnl, pct, foot, dataAttr }: { label: string; tip?: string; value: string; pnl: string | null; pct: string | null; foot?: ReactNode; dataAttr?: string }) {
  return (
    <section {...(dataAttr ? { [dataAttr]: "" } : {})} data-hero className="hero-wash">
      <p className="text-sm font-medium text-muted">{tip ? <Term tip={tip}>{label}</Term> : label}</p>
      <p data-hero-value className="mt-1 text-5xl font-semibold leading-none tracking-tight text-ink sm:text-7xl">
        {value}
      </p>
      <p className="mt-3 flex flex-wrap items-baseline gap-x-2 text-lg font-medium sm:text-xl">
        {pnl ? <Pnl v={pnl} pct={pct} /> : <span className="text-faint">—</span>}
        <span className="text-sm font-normal text-muted">since the start</span>
      </p>
      {foot ? <p className="mt-2 text-xs text-faint">{foot}</p> : null}
    </section>
  );
}

/** A quiet card: no shadow, softer border, small heading, generous padding. */
export function QuietCard({ title, tip, aside, children, className = "" }: { title?: string; tip?: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section data-reveal className={`lift rounded-2xl border border-line/80 bg-card px-5 py-5 sm:px-6 ${className}`}>
      {title ? (
        <header className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-semibold text-ink">{tip ? <Term tip={tip}>{title}</Term> : title}</h2>
          {aside ? <div className="text-xs text-faint">{aside}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}
