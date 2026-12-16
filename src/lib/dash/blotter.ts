// Trade blotter filters (status, catalyst, source) shared by /karthik and /trades. Pure.

export type StatusFilter = "all" | "open" | "closed" | "stopped";
export const STATUS_FILTERS: ReadonlyArray<{ key: StatusFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "open", label: "Open" },
  { key: "closed", label: "Closed" },
  { key: "stopped", label: "Stopped out" },
];

export interface Filterable {
  status: string;
  catalyst: string | null;
  source: string | null;
  exitReason: string | null;
}

const STOPPED = new Set(["stop", "trail", "gap", "stop_loss", "stopped"]);
export const wasStopped = (t: Pick<Filterable, "exitReason">): boolean => t.exitReason !== null && STOPPED.has(t.exitReason);

export interface BlotterQuery {
  status: StatusFilter;
  catalyst: string | null;
  source: string | null;
}

function one(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && x.trim() !== "" ? x.trim().slice(0, 60) : null;
}

/** Parses untrusted search params into a validated query; unknown values fall back to no filter. */
export function parseBlotterQuery(sp: Record<string, string | string[] | undefined>): BlotterQuery {
  const s = one(sp.status);
  const status = STATUS_FILTERS.some((f) => f.key === s) ? (s as StatusFilter) : "all";
  return { status, catalyst: one(sp.catalyst), source: one(sp.source) };
}

export function filterTrades<T extends Filterable>(rows: readonly T[], q: BlotterQuery): T[] {
  return rows.filter((t) => {
    if (q.status === "open" && !(t.status === "open" || t.status === "pending_exit" || t.status === "pending_entry")) return false;
    if (q.status === "closed" && t.status !== "closed") return false;
    if (q.status === "stopped" && !wasStopped(t)) return false;
    if (q.catalyst !== null && (t.catalyst ?? "unlabelled") !== q.catalyst) return false;
    if (q.source !== null && (t.source ?? "unknown") !== q.source) return false;
    return true;
  });
}

export function distinctValues<T extends Filterable>(rows: readonly T[], key: "catalyst" | "source"): string[] {
  const fallback = key === "catalyst" ? "unlabelled" : "unknown";
  return [...new Set(rows.map((r) => r[key] ?? fallback))].sort();
}

/** Query string for a filter link, keeping the other active filters. */
export function blotterHref(base: string, q: BlotterQuery, change: Partial<BlotterQuery>): string {
  const n = { ...q, ...change };
  const p = new URLSearchParams();
  if (n.status !== "all") p.set("status", n.status);
  if (n.catalyst) p.set("catalyst", n.catalyst);
  if (n.source) p.set("source", n.source);
  const qs = p.toString();
  return qs ? `${base}?${qs}` : base;
}
