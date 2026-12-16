import type { SeriesPoint } from "@/lib/dash/metrics";

// Lightweight inline SVG charts (no chart package is installed). Server-rendered, with an aria-label and a visible
// text summary supplied by the caller. Colours: teal for neutral series, green and red only for P&L bars.

const W = 640;

function niceDomain(min: number, max: number): [number, number] {
  if (min === max) return [min - 1, max + 1];
  const pad = (max - min) * 0.12;
  return [min - pad, max + pad];
}

export function LineChart({
  points,
  baseline,
  label,
  height = 180,
  fmt = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`,
}: {
  points: readonly SeriesPoint[];
  baseline?: number;
  label: string;
  height?: number;
  fmt?: (n: number) => string;
}) {
  if (points.length < 2) return <p className="text-sm text-muted">Not enough history to draw a line yet.</p>;
  const vals = points.map((p) => p.value).concat(baseline !== undefined ? [baseline] : []);
  const [lo, hi] = niceDomain(Math.min(...vals), Math.max(...vals));
  const padL = 56;
  const padR = 10;
  const padT = 10;
  const padB = 22;
  const x = (i: number) => padL + (i / (points.length - 1)) * (W - padL - padR);
  const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
  const d = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const ticks = [lo + (hi - lo) * 0.1, (lo + hi) / 2, hi - (hi - lo) * 0.1];
  const last = points[points.length - 1];
  const first = points[0];
  return (
    <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label} className="h-auto w-full">
      <title>{label}</title>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke="var(--line)" />
          <text x={padL - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--faint)">
            {fmt(t)}
          </text>
        </g>
      ))}
      {baseline !== undefined ? (
        <g>
          <line x1={padL} x2={W - padR} y1={y(baseline)} y2={y(baseline)} stroke="var(--faint)" strokeDasharray="4 4" />
          <text x={W - padR} y={y(baseline) - 4} textAnchor="end" fontSize="11" fill="var(--faint)">
            {fmt(baseline)} start
          </text>
        </g>
      ) : null}
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
      {points.map((p, i) => (
        <circle key={`${p.date}-${i}`} cx={x(i)} cy={y(p.value)} r={points.length > 40 ? 0 : 2.5} fill="var(--accent)">
          <title>{`${p.date.replace("~start", " (start)")}: ${fmt(p.value)}`}</title>
        </circle>
      ))}
      <text x={padL} y={height - 5} fontSize="11" fill="var(--faint)">
        {first.date.replace("~start", "")}
      </text>
      <text x={W - padR} y={height - 5} textAnchor="end" fontSize="11" fill="var(--faint)">
        {last.date}
      </text>
    </svg>
  );
}

/** Vertical bars around a zero line. signed = true colours by P&L sign; otherwise one teal. */
export function BarChart({
  bars,
  label,
  signed = false,
  highlightLast = false,
  height = 160,
  fmt = (n: number) => `$${n.toFixed(0)}`,
}: {
  bars: ReadonlyArray<{ label: string; value: number }>;
  label: string;
  signed?: boolean;
  /** Latest bar in the teal accent, the others muted. Takes precedence over signed colouring. */
  highlightLast?: boolean;
  height?: number;
  fmt?: (n: number) => string;
}) {
  if (bars.length === 0) return <p className="text-sm text-muted">Nothing to chart yet.</p>;
  const vals = bars.map((b) => b.value);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0, ...vals);
  const [dLo, dHi] = lo === hi ? [lo - 1, hi + 1] : [lo, hi + (hi - lo) * 0.1];
  const padL = 52;
  const padB = 22;
  const padT = 8;
  const plotW = W - padL - 8;
  const y = (v: number) => padT + (1 - (v - dLo) / (dHi - dLo)) * (height - padT - padB);
  const bw = Math.min(36, (plotW / bars.length) * 0.7);
  return (
    <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label} className="h-auto w-full">
      <title>{label}</title>
      <line x1={padL} x2={W - 8} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" />
      <text x={padL - 6} y={y(dHi) + 8} textAnchor="end" fontSize="11" fill="var(--faint)">
        {fmt(dHi)}
      </text>
      <text x={padL - 6} y={y(dLo)} textAnchor="end" fontSize="11" fill="var(--faint)">
        {fmt(dLo)}
      </text>
      {bars.map((b, i) => {
        const cx = padL + ((i + 0.5) / bars.length) * plotW;
        const top = Math.min(y(b.value), y(0));
        const h = Math.max(1, Math.abs(y(b.value) - y(0)));
        const latest = i === bars.length - 1;
        const fill = highlightLast ? (latest ? "var(--accent)" : "var(--faint)") : signed ? (b.value >= 0 ? "var(--pos)" : "var(--neg)") : "var(--accent)";
        return (
          <g key={`${b.label}-${i}`}>
            <rect x={cx - bw / 2} y={top} width={bw} height={h} fill={fill} fillOpacity={highlightLast && !latest ? 0.55 : 1} rx="1.5" data-bar={latest ? "latest" : undefined}>
              <title>{`${b.label}: ${fmt(b.value)}`}</title>
            </rect>
            {bars.length <= 14 || i % Math.ceil(bars.length / 10) === 0 ? (
              <text x={cx} y={height - 6} textAnchor="middle" fontSize="10" fill="var(--faint)">
                {b.label.slice(5)}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/** Horizontal labelled bars. value is 0..1 of the track. */
export function HBars({
  rows,
  label,
  fmt,
  signed = false,
}: {
  rows: ReadonlyArray<{ label: string; value: number; note?: string }>;
  label: string;
  fmt: (n: number) => string;
  signed?: boolean;
}) {
  if (rows.length === 0) return <p className="text-sm text-muted">Nothing to chart yet.</p>;
  const max = Math.max(...rows.map((r) => Math.abs(r.value)), 0.0001);
  return (
    <ul role="list" aria-label={label} className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-2 text-xs">
          <span className="truncate text-muted" title={r.label}>
            {r.label}
          </span>
          <span className="h-3 rounded-sm bg-zinc-100" aria-hidden>
            <span
              className="block h-3 rounded-sm"
              style={{ width: `${Math.max(2, (Math.abs(r.value) / max) * 100)}%`, background: signed ? (r.value >= 0 ? "var(--pos)" : "var(--neg)") : "var(--accent)" }}
            />
          </span>
          <span className="w-24 text-right text-ink">
            {fmt(r.value)}
            {r.note ? <span className="text-faint"> {r.note}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Stop-to-target bar with a marker for the last price. */
export function MiniBar({ pos, stop, target, last }: { pos: number | null; stop: string | null; target: string | null; last: string | null }) {
  if (pos === null) return <span className="text-faint">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5" title={`Stop ${stop} · last ${last} · target ${target}`}>
      <span className="text-[0.6875rem] text-faint">{stop}</span>
      <span className="relative h-2 w-20 rounded-sm bg-zinc-200" role="img" aria-label={`Price is ${Math.round(pos * 100)} percent of the way from stop to target`}>
        <span className="absolute inset-y-0 left-0 rounded-sm bg-accent/30" style={{ width: `${pos * 100}%` }} />
        <span className="absolute -top-0.5 h-3 w-0.5 bg-ink" style={{ left: `calc(${pos * 100}% - 1px)` }} />
      </span>
      <span className="text-[0.6875rem] text-faint">{target}</span>
    </span>
  );
}

export function Sparkline({ points, label }: { points: readonly SeriesPoint[]; label: string }) {
  if (points.length < 2) return <span className="text-xs text-faint">no history yet</span>;
  const vals = points.map((p) => p.value);
  const [lo, hi] = niceDomain(Math.min(...vals), Math.max(...vals));
  const w = 160;
  const h = 40;
  const d = points.map((p, i) => `${i === 0 ? "M" : "L"}${((i / (points.length - 1)) * w).toFixed(1)},${(h - ((p.value - lo) / (hi - lo)) * h).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} className="h-10 w-40">
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.75" />
    </svg>
  );
}
