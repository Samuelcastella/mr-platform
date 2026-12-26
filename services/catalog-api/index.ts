import {ensurePickupHoldSchema,handlePickupHoldQueue,pickupHoldPolicyActive,pickupHoldPolicyForLocation,sweepPickupHolds} from "./pickup-holds";
import { ensureMoreUnitsInquirySchema, submitMoreUnitsInquiry, decodeMoreUnits } from "./more-units-inquiries";
import {ensurePaidCancellationSchema} from "./paid-cancellation";
import { ensureCatalogPhotos, photoResource, serveCatalogPhoto } from "./catalog-photos";
import { handleCredit } from "./credit-routes";
import { handleHeavyOrderQuote } from "./heavy-order-quote-routes";
import { handleCredit as handleInternalCredit } from "./credit-internal-routes";
import { ensureIntegrationMatrixSchema, handleIntegrationMatrix } from "./integration-matrix";
import { SQL } from "bun";
import { readConnection, startupBudget, probeDatabase, sharedProbe, waitForDatabase, safeDbCode } from "./startup-readiness";
import { ensureRestockSchema, handleRestock } from "./restock";
import { ensureOrdersSchema, handleOrders } from "./orders";
import { parseReservationLocation, resolveReservationLocation } from "./reservation-location";
import { handlePhonePickup } from "./phone-pickup";
import { ensureAddressReviewSchema,handleAddressReview } from "./address-review";
import { ensureCancellationReviewSchema, handleCancellationReview } from "./cancellation-review";
import { ensureWebPickupCashSchema, handleWebPickupCash } from "./web-pickup-cash";
import { ensureCheckoutSchema, handleCheckout } from "./checkout";
import { ensureSimulatedWebhookSchema, handleSimulatedWebhook } from "./simulated-payment-webhook";
import { ensurePaymentExceptionReviewSchema, handlePaymentExceptionReview } from "./payment-exception-review";
import { ensureGatewayStatusObservationSchema, handleGatewayStatusObservations } from "./gateway-status-reconciliation";
import { ensureFulfillmentSchema, handleFulfillment } from "./fulfillment";
import { ensureAuthSchema, handleAuth } from "./auth";
import { ensureCustomersSchema, handleCustomers } from "./customers";
import { ensureProcurementSchema, handleProcurement } from "./procurement";
import { ensureReturnsSchema, handleReturns } from "./returns";
import { ensureReturnCashSchema, handleReturnCash } from "./return-cash-reconciliation";
import { ensureCashCountSchema, handleCashLog, handleCashCountReview } from "./cash-log";
import { ensureInventoryAdjustmentsSchema, handleInventoryAdjustments } from "./inventory-adjustments";
import { ensureHealthDeskSchema, handleHealthDesk } from "./health-desk";
import { ensureSellerFoundationSchema, handleSellerFoundation } from "./seller-foundation";
import { ensureStaffAttributionSchema, handleStaffAttribution } from "./staff-attribution";
import { ensureEconomicReadinessSchema, handleEconomicReadiness } from "./economic-readiness";
import { handleProductIntelligence } from "./product-intelligence";
import { ensureAssortmentDecisionSchema, handleAssortmentDecisions } from "./assortment-decisions";
import { ensureSourcingOffersSchema, handleSourcingOffers } from "./sourcing-offers";
import { handleSupplierPerformance } from "./supplier-performance";
import { ensureSupplierEvaluationSchema, handleSupplierEvaluations } from "./supplier-evaluations";
import { ensureProductClassificationSchema } from "./product-classification";
import { ensureManufacturerRegistrySchema, handleManufacturerRegistry } from "./manufacturer-registry";
import { ensureProductSpecificationSchema, handleProductSpecifications } from "./product-specifications";
import { ensureProductionRunsSchema, handleProductionRuns } from "./production-runs";
import { ensureLandedCostSchema, handleLandedCost } from "./landed-cost";
import { handleProvenance } from "./provenance";
import { ensureQualityControlSchema, handleQualityControl } from "./quality-control";
import { ensureInternalOpsSchema, handleInternal } from "./internal-routes";
import { handleInternalCatalog } from "./catalog-internal";
import { ensureVendorPortalSchema, handleVendorPortal } from "./vendor-portal";

const config=readConnection(Bun.env);
const budget=startupBudget(Bun.env);
const db = new SQL({...config,adapter:"postgres",max:5});
let startupState:"waiting"|"initializing"|"ready"|"failed"="waiting";
const healthProbe=sharedProbe(()=>probeDatabase(config,2000));

async function initializeSchema(){
await db`
CREATE TABLE IF NOT EXISTS locations (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  country_code TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'store',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

await db`
INSERT INTO locations(name,country_code,type,active)
SELECT 'Puerto Cortés','HN','store',TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM locations WHERE type='store' AND active
)`;

await db`
CREATE TABLE IF NOT EXISTS suppliers (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  country_code TEXT,
  contact_name TEXT,
  email TEXT,
  phone TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

await db`
CREATE TABLE IF NOT EXISTS products (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description TEXT,
  category TEXT,
  brand TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

// Explicit public copy: do not publish historical internal descriptions.
await db`ALTER TABLE products ADD COLUMN IF NOT EXISTS public_description TEXT CHECK(char_length(public_description)<=1200)`;
await db`
CREATE TABLE IF NOT EXISTS product_variants (
  id BIGSERIAL PRIMARY KEY,
  product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku TEXT UNIQUE NOT NULL,
  barcode TEXT,
  size TEXT,
  color TEXT,
  cost NUMERIC(12,2),
  price NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency CHAR(3) NOT NULL DEFAULT 'HNL',
  supplier_id BIGINT REFERENCES suppliers(id),
  origin_country_code TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

await db`
CREATE TABLE IF NOT EXISTS inventory (
  variant_id BIGINT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  location_id BIGINT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (variant_id, location_id),
  CHECK (quantity >= 0),
  CHECK (reserved >= 0)
)`;

await db`
CREATE TABLE IF NOT EXISTS inventory_movements (
  id BIGSERIAL PRIMARY KEY,
  variant_id BIGINT NOT NULL REFERENCES product_variants(id),
  location_id BIGINT NOT NULL REFERENCES locations(id),
  movement_type TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  reference TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

await ensureProductClassificationSchema(db);

await db`
CREATE TABLE IF NOT EXISTS public_inquiries (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  country_code TEXT,
  product_id BIGINT REFERENCES products(id) ON DELETE SET NULL,
  message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (kind IN ('supplier','product_request','support','partnership','notify'))
)`;

await db`ALTER TABLE public_inquiries ADD COLUMN IF NOT EXISTS public_token TEXT`;
await db`ALTER TABLE public_inquiries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
await db`
CREATE UNIQUE INDEX IF NOT EXISTS idx_public_inquiries_public_token
ON public_inquiries(public_token) WHERE public_token IS NOT NULL`;
await db`
CREATE INDEX IF NOT EXISTS idx_public_inquiries_status_created
ON public_inquiries(status, created_at DESC)`;

await db`
CREATE TABLE IF NOT EXISTS public_events (
  id BIGSERIAL PRIMARY KEY,
  event_name TEXT NOT NULL,
  session_id TEXT,
  route TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (event_name IN ('page_view','cta_click','intent_submit','add_to_cart','checkout_start'))
)`;
await db`
CREATE INDEX IF NOT EXISTS idx_public_events_name_created
ON public_events(event_name, created_at DESC)`;

await ensureRestockSchema(db);
await ensureOrdersSchema(db);
await ensureCheckoutSchema(db);
await ensureSimulatedWebhookSchema(db);
await ensureFulfillmentSchema(db);
await ensureAuthSchema(db);
await ensureMoreUnitsInquirySchema(db);
await ensureCancellationReviewSchema(db);
await ensureAddressReviewSchema(db);
await ensureWebPickupCashSchema(db);
await ensurePaymentExceptionReviewSchema(db);
await ensureGatewayStatusObservationSchema(db);
await ensureCustomersSchema(db);
await ensureProcurementSchema(db);
await ensureReturnsSchema(db);
await ensureReturnCashSchema(db);
await ensureCashCountSchema(db);
await ensurePaidCancellationSchema(db);
await ensurePickupHoldSchema(db);
await ensureInventoryAdjustmentsSchema(db);
await ensureHealthDeskSchema(db);
await ensureSellerFoundationSchema(db);
await ensureStaffAttributionSchema(db);
await ensureEconomicReadinessSchema(db);
await ensureAssortmentDecisionSchema(db);
await ensureSourcingOffersSchema(db);
await ensureSupplierEvaluationSchema(db);
await ensureIntegrationMatrixSchema(db);
await ensureManufacturerRegistrySchema(db);
await ensureProductSpecificationSchema(db);
await ensureProductionRunsSchema(db);
await ensureLandedCostSchema(db);
await ensureQualityControlSchema(db);
await ensureInternalOpsSchema(db);
await ensureVendorPortalSchema(db);
await ensureCatalogPhotos(db);

}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });

const clean = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const eventNames = new Set(["page_view","cta_click","intent_submit","add_to_cart","checkout_start"]);

const server=Bun.serve({
  port: Number(Bun.env.PORT || 3000),
  async fetch(req) {
    const url = new URL(req.url);

    if(url.pathname==="/live") return json({ok:true,service:"MR עדולם Catalog API"});
    if (url.pathname === "/health" || url.pathname === "/ready") {
      if(startupState!=="ready")return json({ok:false,service:"MR עדולם Catalog API",database:"unavailable",startup:startupState},503);
      try{
        const dbTime=await healthProbe();
        return json({ ok: true, service: "MR עדולם Catalog API", database: "connected", dbTime });
      }catch{return json({ok:false,service:"MR עדולם Catalog API",database:"unavailable"},503);}
    }
    if(startupState!=="ready")return json({error:"service_not_ready"},503);

    const creditResponse = await handleCredit(req, url);
    if (creditResponse) return creditResponse;
    const internalCreditResponse = await handleInternalCredit(req, url, db);
    if (internalCreditResponse) return internalCreditResponse;

    const authResponse = await handleAuth(req, url, db);
    if (authResponse) return authResponse;

    const restockResponse = await handleRestock(req, url, db);
    if (restockResponse) return restockResponse;

    const customersResponse = await handleCustomers(req, url, db);
    if (customersResponse) return customersResponse;

    const procurementResponse = await handleProcurement(req, url, db);
    if (procurementResponse) return procurementResponse;

    const cashCountResponse=await handleCashCountReview(req,url,db);
    if(cashCountResponse)return cashCountResponse;
    const cashLogResponse=await handleCashLog(req,url,db);
    if(cashLogResponse)return cashLogResponse;

    const returnCashResponse=await handleReturnCash(req,url,db);
    if(returnCashResponse)return returnCashResponse;
    const returnsResponse = await handleReturns(req, url, db);
    if (returnsResponse) return returnsResponse;

    const adjustmentResponse = await handleInventoryAdjustments(req, url, db);
    if (adjustmentResponse) return adjustmentResponse;

    const healthDeskResponse = await handleHealthDesk(req, url, db);
    if (healthDeskResponse) return healthDeskResponse;

    const economicReadinessResponse = await handleEconomicReadiness(req, url, db);
    if (economicReadinessResponse) return economicReadinessResponse;

    const productIntelligenceResponse = await handleProductIntelligence(req, url, db);
    if (productIntelligenceResponse) return productIntelligenceResponse;

    const assortmentDecisionResponse = await handleAssortmentDecisions(req, url, db);
    if (assortmentDecisionResponse) return assortmentDecisionResponse;

    const integrationMatrixResponse = await handleIntegrationMatrix(req, url, db);
    if (integrationMatrixResponse) return integrationMatrixResponse;

    const supplierEvaluationResponse = await handleSupplierEvaluations(req, url, db);
    if (supplierEvaluationResponse) return supplierEvaluationResponse;

    const manufacturerRegistryResponse = await handleManufacturerRegistry(req, url, db);
    if (manufacturerRegistryResponse) return manufacturerRegistryResponse;

    const productSpecificationResponse = await handleProductSpecifications(req, url, db);
    if (productSpecificationResponse) return productSpecificationResponse;

    const productionRunResponse = await handleProductionRuns(req, url, db);
    if (productionRunResponse) return productionRunResponse;

    const landedCostResponse = await handleLandedCost(req, url, db);
    if (landedCostResponse) return landedCostResponse;

    const provenanceResponse = await handleProvenance(req, url, db);
    if (provenanceResponse) return provenanceResponse;

    const qualityControlResponse = await handleQualityControl(req, url, db);
    if (qualityControlResponse) return qualityControlResponse;

    const sourcingOffersResponse = await handleSourcingOffers(req, url, db);
    if (sourcingOffersResponse) return sourcingOffersResponse;

    const supplierPerformanceResponse = await handleSupplierPerformance(req, url, db);
    if (supplierPerformanceResponse) return supplierPerformanceResponse;

    const sellerFoundationResponse = await handleSellerFoundation(req, url, db);
    if (sellerFoundationResponse) return sellerFoundationResponse;

    const staffAttributionResponse = await handleStaffAttribution(req, url, db);
    if (staffAttributionResponse) return staffAttributionResponse;

    const vendorResponse = await handleVendorPortal(req, url, db);
    if (vendorResponse) return vendorResponse;

    const publicPhoto = url.pathname.match(photoResource);
    if (publicPhoto && req.method === "GET") return serveCatalogPhoto(db, publicPhoto[1], true);

    if (url.pathname === "/v1/products" && req.method === "GET") {
      const requestedStatus = url.searchParams.get("status");
      if (requestedStatus && requestedStatus !== "active") return json({data:[]});
      const requestedLocation = parseReservationLocation(url.searchParams.get("locationId"));
      if (requestedLocation === undefined) return json({ error: "invalid_location" }, 400);
      const locationId = await resolveReservationLocation(db, requestedLocation);
      if (requestedLocation !== null && locationId === null) return json({ error: "invalid_location" }, 400);
      const rows = await db`
        SELECT
          p.id, p.name, p.slug, p.category, p.brand, p.status,
          p.public_description AS "publicDescription",
          p.commercial_model AS "commercialModel",
          p.default_condition AS "defaultCondition",
          p.created_at,
          COALESCE(MIN(v.price), 0) AS price,
          COALESCE(MIN(v.currency), 'HNL') AS currency,
          COALESCE(SUM(v.available), 0)::int AS stock,
          COALESCE(
            (
              SELECT json_agg(
                json_build_object(
                  'id', pi.id,
                  'url', pi.url,
                  'altText', pi.alt_text,
                  'sortOrder', pi.sort_order
                )
                ORDER BY pi.sort_order, pi.id
              )
              FROM product_images pi
              WHERE pi.product_id=p.id AND pi.active
            ),
            '[]'::json
          ) AS images,
          COALESCE(
            json_agg(
              json_build_object(
                'id', v.id,
                'sku', v.sku,
                'barcode', v.barcode,
                'size', v.size,
                'color', v.color,
                'price', v.price,
                'currency', v.currency,
                'available', v.available
              )
              ORDER BY v.id
            ) FILTER (WHERE v.id IS NOT NULL),
            '[]'::json
          ) AS variants
        FROM products p
        LEFT JOIN (
          SELECT
            pv.id, pv.product_id, pv.sku, pv.barcode, pv.size, pv.color,
            pv.price, pv.currency,
            COALESCE(SUM(i.quantity - i.reserved), 0)::int AS available
          FROM product_variants pv
          LEFT JOIN inventory i ON i.variant_id = pv.id AND i.location_id = ${locationId}::bigint
          WHERE pv.active
          GROUP BY pv.id
        ) v ON v.product_id = p.id
        WHERE p.status = 'active'
        GROUP BY p.id
        ORDER BY p.id DESC
        LIMIT 100`;
      return json({ data: rows, locationId, pickupHoldPolicy:pickupHoldPolicyForLocation(locationId) });
    }

    const addressReviewResponse=await handleAddressReview(req,url,db);
    if(addressReviewResponse)return addressReviewResponse;

    const cancellationReviewResponse=await handleCancellationReview(req,url,db);
    if(cancellationReviewResponse)return cancellationReviewResponse;

    const webPickupCashResponse=await handleWebPickupCash(req,url,db);
    if(webPickupCashResponse)return webPickupCashResponse;

    const phonePickupResponse = await handlePhonePickup(req, url, db, clean);
    if (phonePickupResponse) return phonePickupResponse;

    const pickupHoldResponse=await handlePickupHoldQueue(req,url,db);if(pickupHoldResponse)return pickupHoldResponse;
    const orderResponse = await handleOrders(req, url, db, clean);
    if (orderResponse) return orderResponse;

    const heavyOrderQuoteResponse = await handleHeavyOrderQuote(req, url, db);
    if (heavyOrderQuoteResponse) return heavyOrderQuoteResponse;

    const fulfillmentResponse = await handleFulfillment(req, url, db, clean);
    if (fulfillmentResponse) return fulfillmentResponse;

    const simulatedWebhookResponse = await handleSimulatedWebhook(req, url, db);
    if (simulatedWebhookResponse) return simulatedWebhookResponse;

    const exceptionReviewResponse = await handlePaymentExceptionReview(req, url, db);
    if (exceptionReviewResponse) return exceptionReviewResponse;
    const observedStatusResponse = await handleGatewayStatusObservations(req, url, db);
    if (observedStatusResponse) return observedStatusResponse;

    const checkoutResponse = await handleCheckout(req, url, db, clean);
    if (checkoutResponse) return checkoutResponse;

    const internalCatalogResponse = await handleInternalCatalog(req, url, db, clean);
    if (internalCatalogResponse) return internalCatalogResponse;

    const internalResponse = await handleInternal(req, url, db, clean);
    if (internalResponse) return internalResponse;

    if ((url.pathname === "/v1/inquiries" || url.pathname === "/v1/inquiries/more-units" || url.pathname === "/v1/inquiries/more-units/delivery-quote") && req.method === "POST") {
      const length = Number(req.headers.get("content-length") || 0);
      if (length > 16384) return json({ error: "payload_too_large" }, 413);

      let body: any;
      try {
        body = await req.json();
      } catch {
        return json({ error: "invalid_json" }, 400);
      }

      if (clean(body.website, 120)) return json({ ok: true }, 202);

      const allowed = new Set(["supplier", "product_request", "support", "partnership", "notify"]);
      const kind = clean(body.kind, 32);
      const name = clean(body.name, 120);
      const contact = clean(body.contact, 180);
      const countryCode = clean(body.countryCode, 2).toUpperCase() || null;
      const message = clean(body.message, 2000) || null;
      const rawProductId = Number(body.productId);
      const productId = Number.isSafeInteger(rawProductId) && rawProductId > 0 ? rawProductId : null;
      const metadata =
        body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
          ? JSON.stringify(body.metadata).slice(0, 4000)
          : "{}";

      if (!allowed.has(kind)) return json({ error: "invalid_kind" }, 400);
      if (name.length < 2) return json({ error: "name_required" }, 400);
      if (contact.length < 4) return json({ error: "contact_required" }, 400);
      if (countryCode && !/^[A-Z]{2}$/.test(countryCode)) return json({ error: "invalid_country" }, 400);

      if (body.deliveryIntent !== undefined) return json({error:"use_delivery_quote_endpoint"},400);
      if (url.pathname === "/v1/inquiries/more-units" || url.pathname === "/v1/inquiries/more-units/delivery-quote") {
        return submitMoreUnitsInquiry(req, db, {kind,name,contact,countryCode,productId,message}, body.moreUnits,url.pathname.endsWith("/delivery-quote"));
      }
      if (body.moreUnits !== undefined) return json({error:"use_quantity_request_endpoint"},400);
      const publicToken = crypto.randomUUID();
      const rows = await db`
        INSERT INTO public_inquiries
          (kind, name, contact, country_code, product_id, message, metadata, public_token)
        VALUES
          (${kind}, ${name}, ${contact}, ${countryCode}, ${productId}, ${message}, ${metadata}::jsonb, ${publicToken})
        RETURNING id, status, created_at, updated_at`;

      return json({
        ok: true,
        inquiry: {
          id: rows[0].id,
          token: publicToken,
          status: rows[0].status,
          createdAt: rows[0].created_at,
          updatedAt: rows[0].updated_at
        }
      }, 201);
    }

    const publicInquiryMatch = url.pathname.match(/^\/v1\/inquiries\/(\d+)$/);
    if (publicInquiryMatch && req.method === "GET") {
      const id = Number(publicInquiryMatch[1]);
      const token = clean(url.searchParams.get("token"), 80);
      if (!token) return json({ error: "token_required" }, 401);

      const rows = await db`
        SELECT i.id, i.kind, i.status, i.created_at, i.updated_at, i.more_units::text AS more_units, i.more_units_response::text AS more_units_response,
               p.id AS product_id, p.name AS product_name, p.slug AS product_slug
        FROM public_inquiries i
        LEFT JOIN products p ON p.id = i.product_id
        WHERE i.id = ${id} AND i.public_token = ${token}
        LIMIT 1`;

      if (!rows.length) return json({ error: "not_found" }, 404);
      const row = rows[0];
      let moreUnitsResponse=decodeMoreUnits(row.more_units_response);
      // Previous storefront versions label every amount HNL. Do not expose a
      // USD amount to them until they opt in to explicit-currency rendering.
      if(moreUnitsResponse?.currency==="USD"&&url.searchParams.get("quoteCurrency")!=="explicit"){
        moreUnitsResponse={...moreUnitsResponse,unitPriceMinor:null,totalPriceMinor:null,currency:null};
      }
      return json({
        inquiry: {
          id: row.id,
          kind: row.kind,
          status: row.status,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          moreUnits: decodeMoreUnits(row.more_units), moreUnitsResponse,
          product: row.product_id ? { id: row.product_id, name: row.product_name, slug: row.product_slug } : null
        }
      });
    }

    if (url.pathname === "/v1/events" && req.method === "POST") {
      const length = Number(req.headers.get("content-length") || 0);
      if (length > 8192) return json({ error: "payload_too_large" }, 413);
      let body: any;
      try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }

      const eventName = clean(body.eventName, 40);
      const sessionId = clean(body.sessionId, 80) || null;
      const route = clean(body.route, 180) || null;
      const metadata =
        body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
          ? JSON.stringify(body.metadata).slice(0, 3000)
          : "{}";

      if (!eventNames.has(eventName)) return json({ error: "invalid_event" }, 400);

      await db`
        INSERT INTO public_events(event_name, session_id, route, metadata)
        VALUES(${eventName}, ${sessionId}, ${route}, ${metadata}::jsonb)`;
      return json({ ok: true }, 201);
    }

    if (url.pathname === "/v1/inquiries" || url.pathname === "/v1/inquiries/more-units" || url.pathname === "/v1/inquiries/more-units/delivery-quote" || url.pathname === "/v1/events") {
      return json({ error: "method_not_allowed" }, 405);
    }

    return json({
      service: "MR עדולם Catalog API",
      version: "0.10.0",
      endpoints: ["/health", "/v1/auth/login", "/v1/auth/logout", "/v1/auth/me", "/v1/security/bootstrap", "/v1/products", "/v1/orders", "/v1/orders/:id", "/v1/checkouts", "/v1/checkouts/:id", "/v1/fulfillment/options", "/v1/fulfillments", "/v1/fulfillments/:id", "/v1/internal/catalog", "/v1/internal/catalog/products", "/v1/internal/catalog/products/:id", "/v1/internal/catalog/products/:id/variants", "/v1/internal/catalog/variants/:id/stock", "/v1/internal/customers", "/v1/internal/suppliers", "/v1/internal/manufacturers", "/v1/internal/manufacturer-links", "/v1/internal/procurement/purchase-orders", "/v1/inquiries", "/v1/inquiries/:id", "/v1/events"]
    });
  }
});


// Start HTTP first: Railway's existing /health cannot pass before schema initialization.
// Retry only the read-only startup probe. Schema statements execute once, never blindly retried.
try{
  await waitForDatabase(ms=>probeDatabase(config,ms),{budgetMs:budget,onRetry:(code,attempt)=>console.warn("catalog_db_wait",JSON.stringify({code,attempt}))});
  startupState="initializing";
  await initializeSchema();
  startupState="ready";
  console.info("catalog_startup_ready");
  if(pickupHoldPolicyActive()){
    let sweeping=false;
    const timer=setInterval(async()=>{if(sweeping)return;sweeping=true;try{await sweepPickupHolds(db)}catch{console.warn("pickup_hold_sweep_failed")}finally{sweeping=false}},60000);
    timer.unref();
  }
}catch(error){
  startupState="failed";
  console.error("catalog_startup_failed",JSON.stringify({code:safeDbCode(error)}));
  server.stop(true);
  try{await db.close({timeout:0})}catch{}
  process.exit(1);
}
