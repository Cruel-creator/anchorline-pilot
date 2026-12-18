# Anchorline Capital · paper trading pilot

The pilot follows US equity news with a $100,000 simulated account. The assessment covers 14–18 December 2026 in New York time. Use Alpaca paper credentials only.

## Review the evidence

- [Owner](https://anchorline-pilot-nu.vercel.app/owner) shows portfolio performance and the 20-trade objective separately from risk checks.
- [Investment desk](https://anchorline-pilot-nu.vercel.app/karthik) shows positions, activity, recent non-buy decisions, rules and source trust. Activity counts use different timestamps. A recommendation does not prove execution.
- [Trades](https://anchorline-pilot-nu.vercel.app/trades) links each trade to its evidence. Reconcile fills against the paper account before assessing the result.
- [Family](https://anchorline-pilot-nu.vercel.app/family) illustrates an allocation in the shared pool.
- [Reports](https://anchorline-pilot-nu.vercel.app/reports/latest), [costs](https://anchorline-pilot-nu.vercel.app/costs) and [job health](https://anchorline-pilot-nu.vercel.app/) support operational review.

## Dashboard conventions

The pilot count requires closed records with valid realised P&L and both fill dates inside the assessment window. The dashboard reads up to 500 recent trade records. Use the broker ledger for a complete historical audit. The target never authorizes an otherwise unjustified trade.

The pilot starts at $100,000. Later periods require the immediately preceding exchange session’s closing equity. Missing values leave the comparison unavailable. A chart needs at least two dated values.

## Local development

Use Node 24 and read AGENTS.md. Run `npm ci`, then `npm run typecheck`, `npm run lint` and `npm test`. Run `npm run dev` with isolated development services configured from .env.example. Keep credentials outside Git. Use `npm run build` to validate production compilation.

Review vercel.json before deploying. Scheduled jobs can submit paper orders and send reports. Keep test databases, inboxes and broker credentials separate from the deployed pilot.
