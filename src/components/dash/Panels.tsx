import type { CooldownView, DecisionView, Funnel as FunnelData, RulesPanel as RulesData, TrustRowView } from "@/lib/dash/book";
import { clip, shortEt } from "@/lib/dash/fmt";
import { dec } from "@/lib/dash/num";
import { Empty, ExtLink, Pill, Term } from "./ui";

export interface Alert {
  level: "bad" | "warn";
  text: string;
}

export function AlertsBanner({ alerts }: { alerts: readonly Alert[] }) {
  if (alerts.length === 0) {
    return (
      <p data-alerts="none" className="rounded-md border border-line bg-card px-3 py-2 text-sm text-muted">
        <Pill tone="ok">✓ All clear</Pill> <span className="ml-1">No breach, failed job or stale data.</span>
      </p>
    );
  }
  return (
    <ul role="alert" data-alerts="active" className="space-y-1.5">
      {alerts.map((a) => (
        <li key={a.text} className={`rounded-md border px-3 py-2 text-sm font-medium ${a.level === "bad" ? "border-neg bg-neg-soft text-neg" : "border-amber-300 bg-warn-soft text-warn"}`}>
          {a.level === "bad" ? "✗ " : "! "}
          {a.text}
        </li>
      ))}
    </ul>
  );
}

export function FunnelStrip({ f }: { f: FunnelData }) {
  const steps: Array<[string, number, string]> = [
    ["Articles", f.articles, "News items stored today (US ET day)."],
    ["Filtered out", f.filtered, "Dropped before the AI saw them (duplicates, wrong type, no ticker)."],
    ["Judged", f.judged, "Items the AI read and scored."],
    ["BUY", f.buy, "Items where the AI said BUY."],
    ["Entries", f.traded, "Trade records created today excluding failed entries. Pending entries may be included."],
  ];
  return (
    <ol role="list" data-funnel className="grid grid-cols-2 gap-1.5 sm:grid-cols-5 text-center">
      {steps.map(([label, n, tip]) => (
        <li key={label} className="rounded-md bg-zinc-50 px-1 py-2">
          <p className="text-xl font-semibold leading-none">{n}</p>
          <p className="mt-1 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">
            <Term tip={tip}>{label}</Term>
          </p>
        </li>
      ))}
    </ol>
  );
}

export function DecisionsList({ rows }: { rows: readonly DecisionView[] }) {
  if (rows.length === 0) return <Empty>No decisions yet. The bot reads news every 15 minutes on weekdays.</Empty>;
  return (
    <ul role="list" className="divide-y divide-line text-sm">
      {rows.map((d, i) => (
        <li key={`${d.at.toISOString()}-${i}`} className="py-2">
          <p className="flex flex-wrap items-center gap-x-2">
            <Pill tone={d.decision === "BUY" ? "info" : "neutral"}>{d.decision}</Pill>
            {d.symbol ? <span className="font-semibold">{d.symbol}</span> : null}
            {d.conviction && dec(d.conviction) ? <span className="text-xs text-muted">conviction {dec(d.conviction)!.toFixed(2)}</span> : null}
            {d.catalyst ? <span className="text-xs text-muted">· {d.catalyst}</span> : null}
            <span className="ml-auto text-xs text-faint">{shortEt(d.at)}</span>
          </p>
          <p className="mt-0.5">
            <ExtLink href={d.url}>{clip(d.headline, 110)}</ExtLink>
          </p>
          {d.reason ? <p className="text-xs text-muted">{clip(d.reason, 220)}</p> : null}
        </li>
      ))}
    </ul>
  );
}

const RULE_LABELS: Record<string, string> = {
  min_score: "Minimum score to buy",
  min_price_usd: "Minimum share price",
  cash_buffer_usd: "Cash kept aside",
  base_position_pct: "Smallest position",
  target_position_pct: "Largest position",
  max_position_pct: "Hard cap per stock",
  entry_delay_minutes: "Wait after the open",
  hold_sessions: "Planned hold (sessions)",
  max_spread_bps: "Max bid-ask spread",
  limit_buffer_bps: "Limit price buffer",
  max_open_positions: "Max open positions",
  exit_window_minutes: "Exit window before close",
  no_entry_last_minutes: "No buys in the last",
};

function lastKey(key: string): string {
  const parts = key.split(".");
  return parts[parts.length - 1] ?? key;
}

function ruleLabel(key: string): string {
  const k = lastKey(key);
  return RULE_LABELS[k] ?? k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function ruleValue(key: string, value: string): string {
  const k = lastKey(key);
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n)) return value;
  if (k.endsWith("_pct")) return `${+(n * 100).toFixed(2)}%`;
  if (k.endsWith("_usd")) return `$${n.toLocaleString("en-US")}`;
  if (k.endsWith("_bps")) return `${n} bps`;
  if (k.endsWith("_minutes")) return `${n} min`;
  return value;
}

export function RulesPanel({ rules, cooldowns }: { rules: RulesData | null; cooldowns: readonly CooldownView[] }) {
  if (!rules || !rules.current) return <Empty>No rule version is recorded yet.</Empty>;
  return (
    <div className="space-y-4 text-sm">
      <div>
        <p className="font-semibold">
          Version {rules.current.version} <span className="font-normal text-muted">in force since {shortEt(rules.current.effectiveFrom)}</span>
        </p>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs sm:grid-cols-[1fr_auto_1fr_auto]">
          {rules.current.config.slice(0, 16).map((c) => (
            <div key={c.key} className="contents">
              <dt className="text-muted">{ruleLabel(c.key)}</dt>
              <dd className="text-right font-medium tabular-nums">{ruleValue(c.key, c.value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div>
        <p className="mb-1 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">Rule-change history</p>
        <ol role="list" className="space-y-1 border-l border-line pl-3">
          {rules.history.map((h) => (
            <li key={h.version} className="text-xs">
              <span className="font-semibold">v{h.version}</span> · {shortEt(h.effectiveFrom)} · {h.fromEmail ? "applied from an emailed request" : "set by the system"}
              {h.changedKeys.length ? <span className="text-muted"> ({h.changedKeys.join(", ")})</span> : null}
            </li>
          ))}
        </ol>
      </div>
      <div>
        <p className="mb-1 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">
          <Term tip="Temporary pauses on trading a symbol or kind of trade after losses.">Active cooldowns</Term>
        </p>
        {cooldowns.length === 0 ? (
          <p className="text-xs text-muted">None active.</p>
        ) : (
          <ul role="list" className="space-y-0.5 text-xs">
            {cooldowns.map((c, i) => (
              <li key={`${c.scope}-${i}`}>
                <span className="font-semibold">{c.scope}</span> until {shortEt(c.expiresAt)}
                {c.reason ? <span className="text-muted"> ({clip(c.reason, 60)})</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function TrustTable({ rows }: { rows: readonly TrustRowView[] }) {
  if (rows.length === 0) return <Empty>No source has been scored yet. Trust weights change after each closed trade.</Empty>;
  return (
    <div className="scroll-y">
      <table className="dtable" data-table="trust">
        <thead>
          <tr>
            <th>Dimension</th>
            <th>Key</th>
            <th className="num">
              <Term tip="Multiplier applied to the AI's conviction. Above 1 means the source has paid off; below 1 means it has not.">Multiplier</Term>
            </th>
            <th className="num">Trades</th>
            <th className="num">Wins</th>
            <th>Last change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.dimension}:${r.key}`}>
              <td className="text-muted">{r.dimension.replace(/_/g, " ")}</td>
              <td className="max-w-[14rem] truncate">{r.key}</td>
              <td className="num">{dec(r.weight)?.toFixed(2) ?? "—"}</td>
              <td className="num">{r.nTrades}</td>
              <td className="num">{r.wins}</td>
              <td>{shortEt(r.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
