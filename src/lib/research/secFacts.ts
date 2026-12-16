// SEC EDGAR XBRL "companyfacts" parsing and the derived financial flags (spec 12.1). Pure.
// Only a compact summary is kept (never the multi-megabyte payload): latest quarters plus balance-sheet points.

export interface Fact {
  start?: string;
  end: string;
  val: number;
  filed?: string;
  form?: string;
}
type Concept = { units?: Record<string, Fact[]> };
export interface CompanyFacts {
  cik?: number | string;
  entityName?: string;
  facts?: Record<string, Record<string, Concept>>;
}

export interface Quarter {
  end: string;
  value: number;
}

export interface FinancialFlags {
  unprofitable: boolean;
  revenue_declining: boolean;
  high_leverage: boolean;
  cash_runway_lt_4q: boolean;
  recent_dilution: boolean;
}

export interface SecSummary {
  cik: string;
  entity: string | null;
  revenue: Quarter[];
  netIncome: Quarter[];
  opCashFlow: Quarter[];
  cash: number | null;
  debt: number | null;
  assets: number | null;
  shares: number | null;
  sharesYearAgo: number | null;
  lossQuarters: number | null;
  flags: FinancialFlags;
  /** Flags that could not be judged because the filing lacked the data. */
  missing: string[];
  asOf: string | null;
}

const DAY = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

function series(facts: CompanyFacts, names: string[], unit: string, taxonomy = "us-gaap"): Fact[] {
  for (const n of names) {
    const rows = facts.facts?.[taxonomy]?.[n]?.units?.[unit];
    if (rows && rows.length > 0) return rows.filter((r) => typeof r.val === "number" && Number.isFinite(r.val) && typeof r.end === "string");
  }
  return [];
}

/**
 * Single-quarter values. Direct 3-month facts are used as they are; year-to-date facts (10-Q cash flow is cumulative)
 * are turned into quarters by subtracting the previous cumulative figure of the same fiscal year. Latest filing wins.
 */
export function quarterly(rows: Fact[]): Quarter[] {
  const byKey = new Map<string, Fact>();
  for (const r of rows) {
    if (!r.start) continue;
    const key = `${r.start}|${r.end}`;
    const prev = byKey.get(key);
    if (!prev || (r.filed ?? "") >= (prev.filed ?? "")) byKey.set(key, r);
  }
  const all = [...byKey.values()];
  const out = new Map<string, number>();
  for (const r of all) {
    const d = days(r.start as string, r.end);
    if (d >= 75 && d <= 105) out.set(r.end, r.val);
  }
  const byStart = new Map<string, Fact[]>();
  for (const r of all) {
    const g = byStart.get(r.start as string) ?? [];
    g.push(r);
    byStart.set(r.start as string, g);
  }
  for (const g of byStart.values()) {
    g.sort((a, b) => a.end.localeCompare(b.end));
    for (let i = 1; i < g.length; i += 1) {
      const gap = days(g[i - 1].end, g[i].end);
      if (gap >= 75 && gap <= 105 && !out.has(g[i].end)) out.set(g[i].end, g[i].val - g[i - 1].val);
    }
  }
  return [...out.entries()]
    .map(([end, value]) => ({ end, value }))
    .sort((a, b) => a.end.localeCompare(b.end))
    .slice(-5);
}

function latestInstant(rows: Fact[]): Fact | null {
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => a.end.localeCompare(b.end) || (a.filed ?? "").localeCompare(b.filed ?? "")).at(-1) ?? null;
}

function instantNear(rows: Fact[], target: string, toleranceDays: number): Fact | null {
  let best: Fact | null = null;
  let bestGap = Infinity;
  for (const r of rows) {
    const gap = Math.abs(days(target, r.end));
    if (gap <= toleranceDays && gap < bestGap) {
      best = r;
      bestGap = gap;
    }
  }
  return best;
}

const REVENUE = ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax"];
const NET_INCOME = ["NetIncomeLoss", "ProfitLoss"];
const OCF = ["NetCashProvidedByUsedInOperatingActivities"];
const CASH = ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "Cash"];
const ASSETS = ["Assets"];

export function deriveFlags(s: Omit<SecSummary, "flags" | "missing" | "lossQuarters" | "asOf" | "cik" | "entity">): {
  flags: FinancialFlags;
  missing: string[];
  lossQuarters: number | null;
} {
  const missing: string[] = [];
  const last4 = (q: Quarter[]) => q.slice(-4);

  const ni = last4(s.netIncome);
  let lossQuarters: number | null = null;
  let unprofitable = false;
  if (ni.length >= 3) {
    lossQuarters = ni.filter((q) => q.value < 0).length;
    unprofitable = lossQuarters >= 3;
  } else missing.push("unprofitable");

  let revenue_declining = false;
  const rev = s.revenue;
  if (rev.length >= 5) revenue_declining = rev[rev.length - 1].value < rev[rev.length - 5].value;
  else if (rev.length === 4) revenue_declining = rev[2].value + rev[3].value < rev[0].value + rev[1].value;
  else missing.push("revenue_declining");

  let high_leverage = false;
  if (s.debt !== null && s.assets !== null && s.assets > 0) high_leverage = s.debt / s.assets > 0.6;
  else missing.push("high_leverage");

  let cash_runway_lt_4q = false;
  const ocf = last4(s.opCashFlow);
  if (ocf.length === 4 && s.cash !== null) {
    const ttm = ocf.reduce((a, q) => a + q.value, 0);
    cash_runway_lt_4q = ttm < 0 && s.cash < -ttm;
  } else missing.push("cash_runway_lt_4q");

  let recent_dilution = false;
  if (s.shares !== null && s.sharesYearAgo !== null && s.sharesYearAgo > 0) recent_dilution = s.shares / s.sharesYearAgo - 1 > 0.05;
  else missing.push("recent_dilution");

  return { flags: { unprofitable, revenue_declining, high_leverage, cash_runway_lt_4q, recent_dilution }, missing, lossQuarters };
}

export function summariseCompanyFacts(cik: string, f: CompanyFacts): SecSummary {
  const revenue = quarterly(series(f, REVENUE, "USD"));
  const netIncome = quarterly(series(f, NET_INCOME, "USD"));
  const opCashFlow = quarterly(series(f, OCF, "USD"));
  const cash = latestInstant(series(f, CASH, "USD"))?.val ?? null;
  const assets = latestInstant(series(f, ASSETS, "USD"))?.val ?? null;

  // Debt: total long-term debt when reported, else the noncurrent plus current parts that exist.
  const ltd = latestInstant(series(f, ["LongTermDebt"], "USD"));
  let debt: number | null = ltd?.val ?? null;
  if (debt === null) {
    const nc = latestInstant(series(f, ["LongTermDebtNoncurrent"], "USD"));
    const cur = latestInstant(series(f, ["LongTermDebtCurrent", "DebtCurrent"], "USD"));
    if (nc || cur) debt = (nc?.val ?? 0) + (cur?.val ?? 0);
  }

  const sharesRows = [
    ...series(f, ["EntityCommonStockSharesOutstanding"], "shares", "dei"),
    ...series(f, ["CommonStockSharesOutstanding"], "shares"),
  ];
  const sharesNow = latestInstant(sharesRows);
  const sharesAgo = sharesNow ? instantNear(sharesRows, new Date(Date.parse(sharesNow.end) - 365 * DAY).toISOString().slice(0, 10), 45) : null;

  const base = { revenue, netIncome, opCashFlow, cash, debt, assets, shares: sharesNow?.val ?? null, sharesYearAgo: sharesAgo?.val ?? null };
  const { flags, missing, lossQuarters } = deriveFlags(base);
  const asOf = netIncome.at(-1)?.end ?? revenue.at(-1)?.end ?? sharesNow?.end ?? null;
  return { cik, entity: f.entityName ?? null, ...base, lossQuarters, flags, missing, asOf };
}
