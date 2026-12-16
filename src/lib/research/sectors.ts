// Small static sector map for the sector cap (spec 12.3). Anything not listed is "Other". Coarse on purpose:
// the cap is a concentration brake, not a classification product.
const GROUPS: Record<string, string[]> = {
  Technology: ["AAPL", "MSFT", "NVDA", "AVGO", "ORCL", "CRM", "ADBE", "AMD", "INTC", "CSCO", "QCOM", "TXN", "IBM", "NOW", "INTU", "MU", "AMAT", "LRCX", "PANW", "SNOW", "PLTR", "SHOP", "UBER", "DELL", "HPQ", "ANET", "CRWD", "NET", "DDOG", "MDB", "SMCI", "ARM", "TSM"],
  Communication: ["GOOGL", "GOOG", "META", "NFLX", "DIS", "CMCSA", "T", "VZ", "TMUS", "SPOT", "RBLX", "PINS", "SNAP", "WBD"],
  ConsumerDiscretionary: ["AMZN", "TSLA", "HD", "MCD", "NKE", "SBUX", "LOW", "BKNG", "TJX", "ABNB", "GM", "F", "RIVN", "LCID", "LULU", "CMG", "MAR", "ROST", "EBAY", "ETSY"],
  ConsumerStaples: ["WMT", "COST", "PG", "KO", "PEP", "PM", "MO", "MDLZ", "CL", "TGT", "KR", "KHC", "GIS"],
  Financials: ["JPM", "BAC", "WFC", "GS", "MS", "C", "BLK", "SCHW", "AXP", "V", "MA", "PYPL", "COF", "USB", "SPGI", "COIN", "HOOD", "SOFI", "BRK.B"],
  Healthcare: ["UNH", "JNJ", "LLY", "PFE", "MRK", "ABBV", "TMO", "ABT", "AMGN", "GILD", "BMY", "CVS", "MRNA", "REGN", "VRTX", "ISRG", "BIIB", "DHR", "HIMS"],
  Energy: ["XOM", "CVX", "COP", "SLB", "EOG", "OXY", "MPC", "PSX", "VLO", "HAL", "KMI"],
  Industrials: ["BA", "CAT", "GE", "HON", "UPS", "FDX", "LMT", "RTX", "DE", "UNP", "NOC", "GD", "MMM", "DAL", "UAL", "AAL"],
  Materials: ["LIN", "FCX", "NEM", "DOW", "NUE", "APD", "ALB"],
  Utilities: ["NEE", "DUK", "SO", "D", "AEP", "EXC", "SRE"],
  RealEstate: ["AMT", "PLD", "CCI", "EQIX", "SPG", "O"],
};

const BY_SYMBOL = new Map<string, string>();
for (const [sector, syms] of Object.entries(GROUPS)) for (const s of syms) BY_SYMBOL.set(s, sector);

export const FALLBACK_SECTOR = "Other";

export function sectorOf(symbol: string): string {
  return BY_SYMBOL.get(symbol.trim().toUpperCase()) ?? FALLBACK_SECTOR;
}
