# P2 — Product Intelligence: historical cost currency evidence

Date: 2026-12-24. Scope: read-only analytical endpoint and presentation.
Base: Strategic Baseline Honduras v2 §27, M01 inventory v2 §14.

Order gross is grouped by the currency of the sale. The current OrderItem
records a cost basis in minor units and the historical InventorySource id,
but does not snapshot a separate cost currency. InventorySource records an
explicit currency and cost basis, independently of the sale.

## Acceptance

- A line is included in cost coverage and the gross-margin proxy only if the
  recorded historical source id resolves to the order's location and variant,
  its explicit currency matches the sale currency, and its recorded cost
  basis matches the order snapshot. Inactive historical sources are valid.
- A line with an explicit currency mismatch is excluded from the proxy and
  counted in `costCurrencyMismatchUnits`. A line with cost but without
  verifiable currency or matching source context is excluded and counted in
  `costUnverifiedUnits`. These counts are disjoint. Missing cost basis is
  already excluded from coverage, without assigning it either cause.
- No foreign exchange rate is invented. Do not infer the historical currency
  from the present variant, product, supplier, an unrelated or current
  active source, the seller's country, or the sale currency. If no cost
  qualifies for a currency, the margin map has no entry for that currency
  (rather than inventing 0); a verified zero or negative margin remains valid.
- Complete sale totals, unit counts, returns, ownership mix, and stock or
  demand metrics are independent of cost evidence and must remain unchanged.
- Product, category, and summary coverage and exclusion counts must reconcile.
- The API and UI explain the exclusions. During a rolling release a new
  Control Center paired with an old API must hide unverified margin and
  coverage instead of inventing zeros or presenting old mixed-currency values.
  The read-only report makes
  no changes to orders or stock. No database migration, explicit conversion,
  profit accounting, pricing decision, or historical data backfill is attempted.
- A future explicit cost-currency snapshot would require separate SDD and
  migration review; this patch is intentionally conservative with the
  current data contract.

Regression uses isolated synthetic HNL and USD costs, missing source,
same-currency source mismatch, inactive source with a valid negative
margin, and a verified zero margin.

Reconciled acceptance: the integration suite also starts the real Control Center
with authenticated DEMO staff and checks its /product-intelligence HTML against
verified current API data and a legacy report fixture (no network outside loopback).
The latter deliberately supplies misleading old margin/coverage values; neither
may appear on the page.
