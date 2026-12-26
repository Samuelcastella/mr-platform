# M11 — Inactive supplier vendor-portal gate (candidate)

**Status:** Draft for review; isolated DEMO only. Parent baseline `cf1974801dc5d67f2a17f2929cb05c44deafd8b2`. **No production changes.**

Scope: supplier-linked vendor portal only; a Supplier is not necessarily a Seller (see M11). The existing supplier `active` flag already prevents new invitations and purchase orders. This amendment closes the inconsistent portal entry points without redefining commercial settlement, revoking historical orders, removing approved inventory, or activating marketplace.

## Requisite and invariants

- A supplier deactivated by authorized staff cannot consume a previously issued invitation, create a new vendor session, authenticate an existing session, create or submit a listing, or receive a new publication approval. Generic internal catalog PATCH must not bypass review of an unapproved vendor-owned item or reactivate an approved inactive item from a disabled supplier. Inspection of an inactive supplier invitation returns unavailable; login and session endpoints return generic unauthorized/invalid credentials, not private supplier information. Existing approvals, orders, reservations, prices and inventory remain intact; staff may still review/reject an outstanding listing.
- Authorization for supplier-gated writes is checked again in the same PostgreSQL transaction with a shared lock on the supplier row; competing supplier deactivation is serialized. Submit must transition only DRAFT/REJECTED and must not overwrite concurrent approval or submission.
- No auto-reactivation, new revocation schema, supplier status migration, or payout. Reactivation follows existing operator control; permanent invitation revocation and session invalidation after a deactivate/reactivate cycle are distinct policies not established here.

## Acceptance

Synthetic DEMO integration uses real vendor and internal HTTP routes, an authorized supplier deactivation, and a second active supplier. Verify existing invitation inspect/accept, login, session/me/catalog, create/submit, new approval and rejection of a pending product, generic catalog publication bypass, unchanged pre-existing approved product/stock, no additional records on rejected write, and preservation of other supplier access. Verify public catalog hides unapproved listing. Control Center must show the inactive status, omit approval but retain reject, and report a stale-form denial. Existing suites continue testing invitation use, ownership, CSRF and classification.

## Audit chain

M11-PORTAL-ACTIVE-001: `procurement.ts` supplier PATCH + `vendor-portal.ts` invitation/session/catalog routes → current initial invitation activity guard but missing follow-up gating → inactive supplier retains ability to onboard/operate/publish through existing portal → risk high impact, probable when supplier is deactivated, code confidence high; reproducible validation in `test/vendor-portal.integration.ts`. 

## Verification 2026-12-26 UTC

- Baseline `cf197480`: 12 failures out of 50 vendor checks on PostgreSQL 18.7/Bun 1.5.0; real HTTP deactivation showed the described gaps. Intermediate portal-only fix passed 50/50, then a direct generic catalog PATCH reproduced three failing checks (bypass, changed pending state, public visibility).
- Final candidate, separate PostgreSQL databases bound only to loopback: 53/53 vendor, 32/32 classification, 32/32 procurement, 112/112 Control Center HTTP/BFF (229 total); API and Control Center bundles successful, `git diff --check` clean. The race test holds an uncommitted supplier deactivation row lock, observes the concurrent vendor write waiting in `pg_stat_activity`, then confirms 401 and no variant after commit. StaffUI uses real StaffUser session and stale approval form; synthetic pending listing remains draft. Existing approved listing retains status and other vendor remains authorized until the race fixture explicitly deactivates it.
- Existing CI suites exercise the new tests automatically; no CI changes needed. Exact GitHub candidate CI to be checked separately. No public deployment, new real vendor, transaction, stock/payment changes, or notification. Physical devices and live business policies remain unverified. Further review: seller-agreement/economic attribution, actual supplier acceptance, seller lifecycle and commission/settlement policy; do not equate supplier active flag with seller settlement entitlement.
