# M02 — Scope public availability to the order reservation location

**Status:** candidate for review (P1, 2026-12-24). No production changes.
**Base:** main `71b2d9b27ed7ceb5fceeeeeb90605c629c0daf70`.
**Related:** M01 catalog inventory, M02 orders/reservations, M02 PHONE.

## Reproduced defect

The public catalog summed inventory quantity minus reserved across every location, including inactive ones. An order without an explicit location instead reserved from the first active location by ascending ID. A DEMO product with A=0, B=2 available and inactive C=10 therefore advertised 12 while the default order returned insufficient_stock. Supplying an invalid location sometimes silently selected the default.

## Contract

- `GET /v1/products?status=active` and `POST /v1/orders` without locationId use the **same existing** location selector: first active location by ID. This is not a new multi-store routing policy. No changes to physical stock, allocation, prices, sellers or locations are made by the catalog.
- `GET /v1/products?status=active&locationId=<positive integer>` can select an active location explicitly. The response includes `locationId` used for calculation, in addition to the existing `data` array. An explicit order with matching locationId reserves the same location.
- Quantity advertised for each variant is only the selected location's `quantity - reserved`. No row means zero; other active or inactive locations never increase that number. Product-level stock remains the sum of its visible variants at that location.
- Unknown, inactive or invalid explicit location returns HTTP 400 `invalid_location`. Missing/null JSON order location uses default; a malformed explicit location cannot silently fall back. Positive numeric strings remain accepted.
- If no location is active and no selection was requested, public products remain visible with zero availability and `locationId:null`; orders return HTTP 409 `no_active_location`. Catalog availability is a snapshot, not a stock guarantee: actual reservations retain transactional inventory locks and limit checks.
- Existing valid order idempotency keys continue to replay the original order and location; location resolver does not run again on an idempotent replay.
- No new restriction is imposed on location type. A permitted active vendor location can expose availability explicitly, just as a customer could previously request that location when placing an order. A vendor product stays visible in the default catalog with zero stock unless its inventory actually exists at the default reservable location.
- This does **not** choose which store, warehouse or vendor should serve a customer, establish routing, automatically transfer stock, or enable multi-location baskets. A future routing specification must address location eligibility, geography, fulfillment SLA, split orders, and staff roles. The current storefront and existing API clients can continue defaulting; a client pinning a chosen location must use the returned locationId on its order.

## Regression evidence

Isolated PostgreSQL 18.7 / Bun 1.5.0: 21 failing checks on the baseline; candidate passed 48 catalog checks including two active locations, inactive inventory, no row, no active location, malformed IDs, reserving explicit B, default deactivation, and exhaustion. Vendor portal 31 checks retain access to supplier inventory via explicit reservable location. Candidate also passed 524/524 sequential CI-compatible integration checks in one disposable database (orders 41, checkout 117, fulfillment 71, auth 36, internal RBAC 13, catalog 48, vendor 31, procurement 32, Control Center 108, customers 27). All added multisite fixtures are synthetic and cleaned before subsequent CI suites. CI must pass before publication; no changes to production or physical counts. The public catalog change shares `services/catalog-api/index.ts` with P1/M01; reconcile the exact location-filtered join and top-level locationId with M01's product presentation fields rather than overwriting them.
