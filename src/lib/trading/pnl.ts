import Decimal from "decimal.js";

// Realised P&L from actual fill rows (EXIT-05, D-20). Average cost, Decimal throughout, results as 6-decimal
// strings rounded half up. The percentage is a fraction (0.0123 means 1.23 percent). Never floats.

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export interface PnlFill {
  side: "buy" | "sell";
  qty: string;
  price: string;
}

export interface Pnl {
  avg_entry: string | null;
  avg_exit: string | null;
  bought_qty: string;
  sold_qty: string;
  /** Average buy cost of the shares that were sold. */
  cost: string;
  proceeds: string;
  realized_pnl: string | null;
  /** Fraction of cost; null when the cost is zero. */
  realized_pnl_pct: string | null;
}

const six = (d: Decimal): string => d.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6);

export function computePnl(fills: readonly PnlFill[]): Pnl {
  let boughtQty = new D(0);
  let boughtCost = new D(0);
  let soldQty = new D(0);
  let proceeds = new D(0);
  for (const f of fills) {
    const qty = new D(f.qty);
    const price = new D(f.price);
    if (!qty.isFinite() || !price.isFinite() || qty.lte(0)) throw new Error("PNL: fill with an invalid qty or price");
    if (f.side === "buy") {
      boughtQty = boughtQty.plus(qty);
      boughtCost = boughtCost.plus(qty.mul(price));
    } else {
      soldQty = soldQty.plus(qty);
      proceeds = proceeds.plus(qty.mul(price));
    }
  }
  const avgEntry = boughtQty.gt(0) ? boughtCost.div(boughtQty) : null;
  const avgExit = soldQty.gt(0) ? proceeds.div(soldQty) : null;
  const cost = avgEntry ? avgEntry.mul(soldQty) : new D(0);
  const realized = avgEntry && soldQty.gt(0) ? proceeds.minus(cost) : null;
  return {
    avg_entry: avgEntry ? six(avgEntry) : null,
    avg_exit: avgExit ? six(avgExit) : null,
    bought_qty: boughtQty.toFixed(),
    sold_qty: soldQty.toFixed(),
    cost: six(cost),
    proceeds: six(proceeds),
    realized_pnl: realized ? six(realized) : null,
    realized_pnl_pct: realized && cost.gt(0) ? six(realized.div(cost)) : null,
  };
}
