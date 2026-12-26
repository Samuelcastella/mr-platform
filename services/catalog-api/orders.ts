import {hasActiveAddressReview} from "./address-review";
import {expirePickupHold, pickupHoldView,sweepPickupHolds} from "./pickup-holds";
import { hasActiveCancellationReview } from "./cancellation-review";
import { parseReservationLocation, resolveReservationLocation } from "./reservation-location";
import { auditActor, authorizeInternal, writeAuditEvent, readStaffSession, requireStaffPermission, permissionAllowed, type StaffActor } from "./auth";

type DB = any;

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });

const ORDER_STATUSES = new Set([
  "PENDING_CONFIRMATION",
  "CONFIRMED",
  "PROCESSING",
  "READY",
  "SHIPPED",
  "DELIVERED",
  "COMPLETED",
  "CANCELLED"
]);

const CHANNELS = new Set(["STORE", "PHONE", "WHATSAPP", "WEB", "APP", "MARKETPLACE"]);

const ALLOWED: Record<string, Set<string>> = {
  PENDING_CONFIRMATION: new Set(["CONFIRMED", "CANCELLED"]),
  CONFIRMED: new Set(["PROCESSING", "CANCELLED"]),
  PROCESSING: new Set(["READY", "CANCELLED"]),
  READY: new Set(["SHIPPED", "COMPLETED", "CANCELLED"]),
  SHIPPED: new Set(["DELIVERED"]),
  DELIVERED: new Set(["COMPLETED"]),
  COMPLETED: new Set(),
  CANCELLED: new Set()
};

function orderNumber() {
  return "MR-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomUUID().slice(0, 6).toUpperCase();
}

function canonicalize(body: any, clean: (v: unknown, max: number) => string) {
  const channel = clean(body?.channel, 24).toUpperCase() || "WEB";
  const locationId = parseReservationLocation(body?.locationId);
  if (locationId === undefined) return { error: "invalid_location" as const };
  const customerName = clean(body?.customer?.name, 120);
  const customerPhone = clean(body?.customer?.phone, 80);
  const aggregated = new Map<number, number>();

  if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > 30) {
    return { error: "items_required" as const };
  }

  for (const raw of body.items) {
    const variantId = Number(raw?.variantId);
    const quantity = Number(raw?.quantity);
    if (!Number.isSafeInteger(variantId) || variantId < 1 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99) {
      return { error: "invalid_item" as const };
    }
    aggregated.set(variantId, (aggregated.get(variantId) || 0) + quantity);
  }

  const items = [...aggregated.entries()]
    .map(([variantId, quantity]) => ({ variantId, quantity }))
    .sort((a, b) => a.variantId - b.variantId);

  return {
    value: {
      channel,
      locationId,
      customer: {
        name: customerName || null,
        phone: customerPhone || null
      },
      items
    }
  };
}

function requestHash(value: unknown) {
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(value)).digest("hex");
}

function variantSnapshot(raw: unknown): Record<string, unknown> {
  // PostgreSQL JSONB can be decoded as serialized JSON by Bun SQL.
  if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch { return {}; } }
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}
function mapOrder(row: any, items: any[] = [], reservations: any[] = []) {
  return {
    id: Number(row.id),
    orderNumber: row.order_number,
    token: row.public_token,
    channel: row.channel,
    status: row.status,
    currency: row.currency,
    subtotalMinor: Number(row.subtotal_minor),
    discountTotalMinor: Number(row.discount_total_minor),
    taxTotalMinor: Number(row.tax_total_minor),
    shippingTotalMinor: Number(row.shipping_total_minor),
    grandTotalMinor: Number(row.grand_total_minor),
    locationId: Number(row.location_id),
    pickupLocationName: row.pickup_location_name || null,
    customer: {
      name: row.customer_name || null,
      phone: row.customer_phone || null
    },
    cancellationReason: row.cancellation_reason || null,
    cancellationReviewStatus:row.cancellation_review_status||null,
    addressReviewStatus:row.address_review_status||null,
    addressReviewEnabled:Bun.env.ENABLE_WEB_ADDRESS_REVIEW==="true",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    items: items.map((item: any) => ({
      id: Number(item.id),
      variantId: item.variant_id == null ? null : Number(item.variant_id),
      sku: item.sku_snapshot,
      productName: item.product_name_snapshot,
      variant: variantSnapshot(item.variant_snapshot),
      quantity: Number(item.quantity),
      unitPriceMinor: Number(item.unit_price_minor),
      currency: item.currency,
      lineTotalMinor: Number(item.line_total_minor)
    })),
    reservations: reservations.map((r: any) => ({
      id: Number(r.id),
      variantId: Number(r.variant_id),
      locationId: Number(r.location_id),
      quantity: Number(r.quantity),
      status: r.status,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }))
  };
}

async function loadOrder(db: DB, id: number) {
  const rows = await db`
    SELECT id, order_number, public_token, channel, status, currency,
           subtotal_minor, discount_total_minor, tax_total_minor, shipping_total_minor, grand_total_minor,
           location_id, customer_name, customer_phone, cancellation_reason, created_at, updated_at,
           (SELECT l.name FROM locations l WHERE l.id=orders.location_id AND l.type='store'
              AND EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id=orders.id AND f.type='STORE_PICKUP')) AS pickup_location_name,
           (SELECT status FROM cancellation_reviews r WHERE r.order_id=orders.id ORDER BY id DESC LIMIT 1) AS cancellation_review_status,
           (SELECT status FROM address_reviews r WHERE r.order_id=orders.id ORDER BY version DESC LIMIT 1) AS address_review_status
    FROM orders
    WHERE id = ${id}
    LIMIT 1`;
  if (!rows.length) return null;

  const items = await db`
    SELECT id, variant_id, sku_snapshot, product_name_snapshot, variant_snapshot,
           quantity, unit_price_minor, currency, line_total_minor
    FROM order_items
    WHERE order_id = ${id}
    ORDER BY id`;

  const reservations = await db`
    SELECT id, variant_id, location_id, quantity, status, expires_at, created_at, updated_at
    FROM inventory_reservations
    WHERE order_id = ${id}
    ORDER BY id`;

  return {...mapOrder(rows[0], items, reservations),pickupHold:await pickupHoldView(db,id)};
}

export async function releaseReservations(tx: DB, orderId: number, status: "RELEASED" | "EXPIRED") {
  const reservations = await tx`
    SELECT id, variant_id, location_id, quantity
    FROM inventory_reservations
    WHERE order_id = ${orderId} AND status = 'ACTIVE'
    ORDER BY variant_id
    FOR UPDATE`;

  for (const r of reservations) {
    const updated = await tx`
      UPDATE inventory
      SET reserved = reserved - ${Number(r.quantity)}, updated_at = NOW()
      WHERE variant_id = ${Number(r.variant_id)}
        AND location_id = ${Number(r.location_id)}
        AND reserved >= ${Number(r.quantity)}
      RETURNING variant_id`;
    if (!updated.length) throw new Error("reservation_invariant_failed");
  }

  if (reservations.length) {
    await tx`
      UPDATE inventory_reservations
      SET status = ${status}, updated_at = NOW()
      WHERE order_id = ${orderId} AND status = 'ACTIVE'`;
  }
}

async function consumeReservations(tx: DB, orderId: number) {
  const reservations = await tx`
    SELECT id, variant_id, location_id, quantity
    FROM inventory_reservations
    WHERE order_id = ${orderId} AND status = 'ACTIVE'
    ORDER BY variant_id
    FOR UPDATE`;

  for (const r of reservations) {
    const quantity = Number(r.quantity);
    const variantId = Number(r.variant_id);
    const locationId = Number(r.location_id);
    const updated = await tx`
      UPDATE inventory
      SET quantity = quantity - ${quantity},
          reserved = reserved - ${quantity},
          updated_at = NOW()
      WHERE variant_id = ${variantId}
        AND location_id = ${locationId}
        AND quantity >= ${quantity}
        AND reserved >= ${quantity}
      RETURNING variant_id`;
    if (!updated.length) throw new Error("inventory_consume_failed");

    await tx`
      INSERT INTO inventory_movements
        (variant_id, location_id, movement_type, quantity, reference, notes)
      VALUES
        (${variantId}, ${locationId}, 'SALE', ${-quantity}, ${"order:" + orderId}, 'Order inventory consumption')`;
  }

  if (reservations.length) {
    await tx`
      UPDATE inventory_reservations
      SET status = 'CONSUMED', updated_at = NOW()
      WHERE order_id = ${orderId} AND status = 'ACTIVE'`;
  }
}

// Caller holds the Order row lock. Only a not-yet-checked-out pending fulfillment is
// safe to cancel here; do not rewrite financial or advanced delivery states.
async function cancelPendingFulfillmentWithoutCheckout(tx:DB,orderId:number,actor:string,reason:string){
 const cancelled=await tx`
  UPDATE fulfillments f SET status='CANCELLED',updated_at=NOW()
  WHERE f.order_id=${orderId} AND f.status='PENDING'
    AND NOT EXISTS(SELECT 1 FROM checkout_sessions c WHERE c.order_id=f.order_id)
    AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.order_id=f.order_id)
  RETURNING id`;
 for(const row of cancelled){
  const id=Number(row.id);
  await tx`INSERT INTO fulfillment_status_history(fulfillment_id,from_status,to_status,actor,reason)
    VALUES(${id},'PENDING','CANCELLED',${actor},${reason})`;
  await tx`INSERT INTO fulfillment_tracking_events(fulfillment_id,event_type,status,description)
    VALUES(${id},'STATUS_CHANGED','CANCELLED',${reason})`;
 }
}

// Call only under the Order row lock, before any checkout or fulfillment write.
export async function expireOrderIfDueInTx(tx:DB,orderId:number){
 const due=await tx`SELECT r.id FROM inventory_reservations r JOIN orders o ON o.id=r.order_id
  WHERE o.id=${orderId} AND o.status='PENDING_CONFIRMATION' AND r.status='ACTIVE'
    AND r.expires_at IS NOT NULL AND r.expires_at<=clock_timestamp() LIMIT 1`;
 if(!due.length)return false;
 await releaseReservations(tx,orderId,"EXPIRED");
 await cancelPendingFulfillmentWithoutCheckout(tx,orderId,"system","reservation_expired");
 await tx`UPDATE orders SET status='CANCELLED',cancellation_reason='reservation_expired',updated_at=NOW() WHERE id=${orderId}`;
 await tx`INSERT INTO order_status_history(order_id,from_status,to_status,actor,reason)
   VALUES(${orderId},'PENDING_CONFIRMATION','CANCELLED','system','reservation_expired')`;
 return true;
}

export async function transitionOrderInTx(tx: DB, orderId: number, target: string, actor: string, reason?: string | null) {
  if (!ORDER_STATUSES.has(target)) return { error: "invalid_status", status: 400 };

  const rows = await tx`
    SELECT id, status
    FROM orders
    WHERE id = ${orderId}
    FOR UPDATE`;
  if (!rows.length) return { error: "not_found", status: 404 };

  const current = rows[0].status;
  if (!ALLOWED[current]?.has(target)) {
    return { error: "invalid_transition", status: 409, current, target };
  }

  const [managed] = await tx`SELECT p.status,p.amount_minor,p.currency,o.grand_total_minor,o.currency AS order_currency
    FROM checkout_sessions c JOIN orders o ON o.id=c.order_id JOIN payments p ON p.checkout_session_id=c.id
    WHERE c.order_id=${orderId} AND c.metadata->>'source'='staff_phone_pickup'`;
  if (managed) {
    if (actor !== "fulfillment") return { error: "managed_phone_pickup", status: 409 };
    if (target === "COMPLETED" && (managed.status !== "PAID" || String(managed.currency) !== String(managed.order_currency) || Number(managed.amount_minor) !== Number(managed.grand_total_minor))) return {error:"pickup_payment_required",status:409};
    if (target === "CANCELLED" && managed.status !== "CANCELLED") return {error:"managed_phone_pickup",status:409};
    if (!["PROCESSING","READY","COMPLETED","CANCELLED"].includes(target)) return {error:"managed_phone_pickup",status:409};
  }

  if(await hasActiveAddressReview(tx,orderId))return {error:"address_review_active",status:409};

  // Both customer review creation and physical handoff lock Order first.
  if(["PROCESSING","READY","SHIPPED","COMPLETED","DELIVERED"].includes(target)&&await hasActiveCancellationReview(tx,orderId))
    return {error:"cancellation_review_active",status:409};

  // Fulfillment owns preparation and handoff once it exists. Direct order
  // status changes must not bypass its authorization or payment checks.
  if(actor!=="fulfillment"&&["PROCESSING","READY","SHIPPED","DELIVERED","COMPLETED"].includes(target)){
    const [delivery]=await tx`SELECT status FROM fulfillments WHERE order_id=${orderId}`;
    if(delivery&&!(current==="DELIVERED"&&target==="COMPLETED"&&delivery.status==="DELIVERED"))
      return {error:"fulfillment_transition_required",status:409};
    // Legacy order-only sales remain compatible. A linked payment must be
    // confirmed for the exact historical total before consuming stock.
    if(!delivery&&current==="READY"&&["SHIPPED","COMPLETED"].includes(target)){
      const [payment]=await tx`SELECT p.status,p.method,p.amount_minor,p.currency,o.grand_total_minor,o.currency AS order_currency
        FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.order_id=${orderId} FOR UPDATE OF p`;
      const [checkout]=await tx`SELECT 1 AS present FROM checkout_sessions WHERE order_id=${orderId}`;
      if((checkout&&!payment)||(payment&&(payment.status!=="PAID"||payment.method==="CASH_ON_DELIVERY"||
        String(payment.currency)!==String(payment.order_currency)||String(payment.amount_minor)!==String(payment.grand_total_minor))))
        return {error:"order_payment_required",status:409};
    }
  }

  // A generic order or fulfillment transition is not financial reconciliation.
  // The dedicated staff pickup flow already atomically cancels its pending payment.
  if(target==="CANCELLED"&&!managed){
    const [linked]=await tx`SELECT EXISTS(SELECT 1 FROM checkout_sessions WHERE order_id=${orderId})
      OR EXISTS(SELECT 1 FROM payments WHERE order_id=${orderId}) AS present`;
    if(linked?.present)return {error:"cancellation_requires_payment_review",status:409};
  }

  if (target === "CONFIRMED") {
    if(await expireOrderIfDueInTx(tx,orderId))
      return { error:"reservation_expired",status:409,current:"CANCELLED" };
    await tx`
      UPDATE inventory_reservations
      SET expires_at = NULL, updated_at = NOW()
      WHERE order_id = ${orderId} AND status = 'ACTIVE'`;
  }

  if (target === "CANCELLED") {
    await releaseReservations(tx, orderId, "RELEASED");
    if(["PENDING_CONFIRMATION","CONFIRMED"].includes(current)&&actor!=="fulfillment")
      await cancelPendingFulfillmentWithoutCheckout(tx,orderId,actor,reason||"order_cancelled");

  }

  if (current === "READY" && (target === "SHIPPED" || target === "COMPLETED")) {
    await consumeReservations(tx, orderId);
  }

  await tx`
    UPDATE orders
    SET status = ${target},
        cancellation_reason = CASE WHEN ${target} = 'CANCELLED' THEN ${reason || null} ELSE cancellation_reason END,
        updated_at = NOW()
    WHERE id = ${orderId}`;

  await tx`
    INSERT INTO order_status_history(order_id, from_status, to_status, actor, reason)
    VALUES(${orderId}, ${current}, ${target}, ${actor}, ${reason || null})`;

  return { ok: true, current, target };
}

async function transitionOrder(db: DB, orderId: number, target: string, actor: string, reason?: string | null) {
  try {
    return await db.begin((tx: DB) => transitionOrderInTx(tx, orderId, target, actor, reason));
  } catch (error: any) {
    return { error: error?.message || "transition_failed", status: 409 };
  }
}

export async function expirePendingReservations(db: DB) {
  return db.begin(async (tx: DB) => {
    const expired = await tx`
      SELECT o.id AS order_id
      FROM orders o
      WHERE o.status = 'PENDING_CONFIRMATION'
        AND EXISTS (
          SELECT 1
          FROM inventory_reservations r
          WHERE r.order_id = o.id
            AND r.status = 'ACTIVE'
            AND r.expires_at IS NOT NULL
            AND r.expires_at <= clock_timestamp()
        )
      ORDER BY o.id
      FOR UPDATE OF o SKIP LOCKED`;

    let count = 0;
    for (const row of expired) {
      const orderId = Number(row.order_id);
      if(await expireOrderIfDueInTx(tx,orderId))count++;
    }
    return count;
  });
}

export async function ensureOrdersSchema(db: DB) {
  await db`
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      order_number TEXT UNIQUE NOT NULL,
      public_token TEXT UNIQUE NOT NULL,
      channel TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING_CONFIRMATION',
      currency CHAR(3) NOT NULL,
      subtotal_minor BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
      discount_total_minor BIGINT NOT NULL DEFAULT 0 CHECK (discount_total_minor >= 0),
      tax_total_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_total_minor >= 0),
      shipping_total_minor BIGINT NOT NULL DEFAULT 0 CHECK (shipping_total_minor >= 0),
      grand_total_minor BIGINT NOT NULL DEFAULT 0 CHECK (grand_total_minor >= 0),
      location_id BIGINT NOT NULL REFERENCES locations(id),
      customer_name TEXT,
      customer_phone TEXT,
      idempotency_key TEXT UNIQUE NOT NULL,
      idempotency_hash TEXT NOT NULL,
      cancellation_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (channel IN ('STORE','PHONE','WHATSAPP','WEB','APP','MARKETPLACE')),
      CHECK (status IN ('PENDING_CONFIRMATION','CONFIRMED','PROCESSING','READY','SHIPPED','DELIVERED','COMPLETED','CANCELLED'))
    )`;

  await db`
    CREATE TABLE IF NOT EXISTS order_items (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
      variant_id BIGINT REFERENCES product_variants(id) ON DELETE SET NULL,
      sku_snapshot TEXT NOT NULL,
      product_name_snapshot TEXT NOT NULL,
      variant_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
      currency CHAR(3) NOT NULL,
      line_total_minor BIGINT NOT NULL CHECK (line_total_minor >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`;

  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS seller_id BIGINT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS seller_agreement_id BIGINT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS seller_agreement_version INTEGER`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS commercial_mode TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS economic_owner_type TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS inventory_source_id BIGINT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS unit_cost_basis_minor BIGINT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS commission_basis TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS commission_rate_bps INTEGER`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS fixed_fee_minor BIGINT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS discount_allocation_rule TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS shipping_allocation_rule TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS payment_fee_allocation_rule TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS return_allocation_rule TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS shrinkage_liability_rule TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS settlement_frequency TEXT`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS settlement_delay_days INTEGER`;
  await db`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS commercial_snapshot_at TIMESTAMPTZ`;

  await db`
    CREATE TABLE IF NOT EXISTS inventory_reservations (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
      variant_id BIGINT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
      location_id BIGINT NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(order_id, variant_id, location_id),
      CHECK (status IN ('ACTIVE','RELEASED','CONSUMED','EXPIRED'))
    )`;

  await db`
    CREATE TABLE IF NOT EXISTS order_status_history (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
      from_status TEXT,
      to_status TEXT NOT NULL,
      actor TEXT NOT NULL,
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`;

  await db`CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at DESC)`;
  await db`CREATE INDEX IF NOT EXISTS idx_reservations_expiry ON inventory_reservations(status, expires_at) WHERE status = 'ACTIVE'`;

  await db.unsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'inventory_reserved_lte_quantity'
      ) THEN
        ALTER TABLE inventory
          ADD CONSTRAINT inventory_reserved_lte_quantity CHECK (reserved <= quantity);
      END IF;
    END $$;
  `);
}

async function createOrder(req: Request, db: DB, clean: (v: unknown, max: number) => string, staff?: { actor: StaffActor; expectedPriceMinor: number }) {
  const rawKey = clean(req.headers.get("idempotency-key"), 128);
  if (!staff && rawKey.startsWith("staff-phone:")) return json({ error: "reserved_idempotency_key" }, 400);
  const key = staff ? "staff-phone:" + staff.actor.userId + ":" + rawKey : rawKey;
  if (key.length < 8) return json({ error: "idempotency_key_required" }, 400);

  const length = Number(req.headers.get("content-length") || 0);
  if (length > 32768) return json({ error: "payload_too_large" }, 413);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }

  const normalized = canonicalize(body, clean);
  if ("error" in normalized) return json({ error: normalized.error }, 400);
  if (!CHANNELS.has(normalized.value.channel)) return json({ error: "invalid_channel" }, 400);

  const hash = requestHash(staff ? { ...normalized.value, expectedPriceMinor: staff.expectedPriceMinor } : normalized.value);

  const existing = await db`
    SELECT id, idempotency_hash
    FROM orders
    WHERE idempotency_key = ${key}
    LIMIT 1`;
  if (existing.length) {
    if (existing[0].idempotency_hash !== hash) return json({ error: "idempotency_conflict" }, 409);
    const order = await loadOrder(db, Number(existing[0].id));
    return json({ order, replayed: true }, 200);
  }

  await expirePendingReservations(db).catch(() => 0);
  await sweepPickupHolds(db).catch(()=>({expired:0,blocked:1}));

  try {
    const created = await db.begin(async (tx: DB) => {
      const locationId = await resolveReservationLocation(tx, normalized.value.locationId);
      if (locationId === null) return normalized.value.locationId === null
        ? { error: "no_active_location", status: 409 }
        : { error: "invalid_location", status: 400 };

      const lineSnapshots: any[] = [];
      let currency: string | null = null;
      let subtotalMinor = 0;

      for (const item of normalized.value.items) {
        const rows = await tx`
          SELECT pv.id, pv.sku, pv.size, pv.color,
                 ROUND(pv.price * 100)::bigint AS price_minor,
                 pv.currency, p.name AS product_name,
                 i.quantity, i.reserved,
                 src.id AS inventory_source_id,
                 src.commercial_mode,
                 src.economic_owner_type,
                 src.seller_id,
                 src.seller_agreement_id,
                 src.cost_basis_minor,
                 sa.agreement_version AS seller_agreement_version,
                 sa.commission_basis,
                 sa.commission_rate_bps,
                 sa.fixed_fee_minor,
                 sa.discount_allocation_rule,
                 sa.shipping_allocation_rule,
                 sa.payment_fee_allocation_rule,
                 sa.return_allocation_rule,
                 sa.shrinkage_liability_rule,
                 sa.settlement_frequency,
                 sa.settlement_delay_days
          FROM product_variants pv
          JOIN products p ON p.id = pv.product_id
          JOIN inventory i ON i.variant_id = pv.id AND i.location_id = ${locationId}
          LEFT JOIN inventory_sources src
            ON src.variant_id = pv.id
           AND src.location_id = ${locationId}
           AND src.status = 'ACTIVE'
          LEFT JOIN seller_agreements sa ON sa.id = src.seller_agreement_id
          WHERE pv.id = ${item.variantId}
            AND pv.active
            AND p.status = 'active'
          FOR UPDATE OF i`;

        if (!rows.length) return { error: "variant_not_available", status: 409, variantId: item.variantId };
        const row = rows[0];
        const available = Number(row.quantity) - Number(row.reserved);
        if (available < item.quantity) return { error: "insufficient_stock", status: 409, variantId: item.variantId, available };

        const lineCurrency = String(row.currency);
        if (currency && currency !== lineCurrency) return { error: "mixed_currency_not_supported", status: 409 };
        currency = lineCurrency;

        const unitPriceMinor = Number(row.price_minor);
        if (staff && (lineCurrency !== "HNL" || unitPriceMinor !== staff.expectedPriceMinor)) {
          return { error: "price_changed", status: 409, variantId: item.variantId };
        }
        const lineTotalMinor = unitPriceMinor * item.quantity;
        if (!Number.isSafeInteger(lineTotalMinor)) return { error: "amount_too_large", status: 400 };

        lineSnapshots.push({
          variantId: item.variantId,
          quantity: item.quantity,
          sku: row.sku,
          productName: row.product_name,
          variant: { size: row.size || null, color: row.color || null },
          unitPriceMinor,
          currency: lineCurrency,
          lineTotalMinor,
          inventorySourceId: row.inventory_source_id == null ? null : Number(row.inventory_source_id),
          sellerId: row.seller_id == null ? null : Number(row.seller_id),
          sellerAgreementId: row.seller_agreement_id == null ? null : Number(row.seller_agreement_id),
          sellerAgreementVersion: row.seller_agreement_version == null ? null : Number(row.seller_agreement_version),
          commercialMode: row.commercial_mode || null,
          economicOwnerType: row.economic_owner_type || null,
          unitCostBasisMinor: row.cost_basis_minor == null ? null : Number(row.cost_basis_minor),
          commissionBasis: row.commission_basis || null,
          commissionRateBps: row.commission_rate_bps == null ? null : Number(row.commission_rate_bps),
          fixedFeeMinor: row.fixed_fee_minor == null ? null : Number(row.fixed_fee_minor),
          discountAllocationRule: row.discount_allocation_rule || null,
          shippingAllocationRule: row.shipping_allocation_rule || null,
          paymentFeeAllocationRule: row.payment_fee_allocation_rule || null,
          returnAllocationRule: row.return_allocation_rule || null,
          shrinkageLiabilityRule: row.shrinkage_liability_rule || null,
          settlementFrequency: row.settlement_frequency || null,
          settlementDelayDays: row.settlement_delay_days == null ? null : Number(row.settlement_delay_days),
          commercialSnapshotAt: row.inventory_source_id == null ? null : new Date()
        });
        subtotalMinor += lineTotalMinor;
      }

      const number = orderNumber();
      const token = crypto.randomUUID();
      const configuredTtl = Number(Bun.env.ORDER_RESERVATION_TTL_MINUTES || 30);
      const ttlMinutes = Number.isFinite(configuredTtl) ? Math.min(1440, Math.max(1, Math.trunc(configuredTtl))) : 30;

      const inserted = await tx`
        INSERT INTO orders (
          order_number, public_token, channel, status, currency,
          subtotal_minor, discount_total_minor, tax_total_minor, shipping_total_minor, grand_total_minor,
          location_id, customer_name, customer_phone, idempotency_key, idempotency_hash
        )
        VALUES (
          ${number}, ${token}, ${normalized.value.channel}, 'PENDING_CONFIRMATION', ${currency || "HNL"},
          ${subtotalMinor}, 0, 0, 0, ${subtotalMinor},
          ${locationId}, ${normalized.value.customer.name}, ${normalized.value.customer.phone}, ${key}, ${hash}
        )
        RETURNING id`;
      const orderId = Number(inserted[0].id);

      for (const line of lineSnapshots) {
        await tx`
          INSERT INTO order_items (
            order_id, variant_id, sku_snapshot, product_name_snapshot, variant_snapshot,
            quantity, unit_price_minor, currency, line_total_minor,
            seller_id, seller_agreement_id, seller_agreement_version,
            commercial_mode, economic_owner_type, inventory_source_id,
            unit_cost_basis_minor, commission_basis, commission_rate_bps,
            fixed_fee_minor, discount_allocation_rule, shipping_allocation_rule,
            payment_fee_allocation_rule, return_allocation_rule, shrinkage_liability_rule,
            settlement_frequency, settlement_delay_days, commercial_snapshot_at
          )
          VALUES (
            ${orderId}, ${line.variantId}, ${line.sku}, ${line.productName}, ${JSON.stringify(line.variant)}::jsonb,
            ${line.quantity}, ${line.unitPriceMinor}, ${line.currency}, ${line.lineTotalMinor},
            ${line.sellerId}, ${line.sellerAgreementId}, ${line.sellerAgreementVersion},
            ${line.commercialMode}, ${line.economicOwnerType}, ${line.inventorySourceId},
            ${line.unitCostBasisMinor}, ${line.commissionBasis}, ${line.commissionRateBps},
            ${line.fixedFeeMinor}, ${line.discountAllocationRule}, ${line.shippingAllocationRule},
            ${line.paymentFeeAllocationRule}, ${line.returnAllocationRule}, ${line.shrinkageLiabilityRule},
            ${line.settlementFrequency}, ${line.settlementDelayDays}, ${line.commercialSnapshotAt}
          )`;

        const inv = await tx`
          UPDATE inventory
          SET reserved = reserved + ${line.quantity}, updated_at = NOW()
          WHERE variant_id = ${line.variantId}
            AND location_id = ${locationId}
            AND quantity - reserved >= ${line.quantity}
          RETURNING variant_id`;
        if (!inv.length) throw new Error("insufficient_stock");

        await tx`
          INSERT INTO inventory_reservations(order_id, variant_id, location_id, quantity, status, expires_at)
          VALUES(
            ${orderId}, ${line.variantId}, ${locationId}, ${line.quantity}, 'ACTIVE',
            NOW() + (${ttlMinutes} * INTERVAL '1 minute')
          )`;
      }

      await tx`
        INSERT INTO order_status_history(order_id, from_status, to_status, actor, reason)
        VALUES(${orderId}, NULL, 'PENDING_CONFIRMATION', ${staff ? "staff:" + staff.actor.userId : "public"}, 'order_created')`;

      if (staff) await writeAuditEvent(tx, {
        ...auditActor(staff.actor), action: "order.phone_created", resourceType: "Order",
        resourceId: orderId, locationId, outcome: "SUCCESS",
        metadata: { channel: "PHONE", variantId: normalized.value.items[0].variantId, quantity: normalized.value.items[0].quantity }
      });
      return { orderId };
    });

    if ((created as any).error) {
      const e: any = created;
      // A concurrent identical submission may reach the availability check after the first commit.
      if (staff) {
        const rows = await db`SELECT id, idempotency_hash FROM orders WHERE idempotency_key = ${key} LIMIT 1`;
        if (rows.length) return rows[0].idempotency_hash === hash
          ? json({ order: await loadOrder(db, Number(rows[0].id)), replayed: true })
          : json({ error: "idempotency_conflict" }, 409);
      }
      return json({ error: e.error, variantId: e.variantId, available: e.available }, e.status || 400);
    }

    const order = await loadOrder(db, Number((created as any).orderId));
    return json({ order, replayed: false }, 201);
  } catch (error: any) {
    if (error?.code === "23505") {
      const rows = await db`SELECT id, idempotency_hash FROM orders WHERE idempotency_key = ${key} LIMIT 1`;
      if (rows.length && rows[0].idempotency_hash === hash) {
        const order = await loadOrder(db, Number(rows[0].id));
        return json({ order, replayed: true }, 200);
      }
      return json({ error: "idempotency_conflict" }, 409);
    }
    if (String(error?.message || "").includes("insufficient_stock")) return json({ error: "insufficient_stock" }, 409);
    console.error("create_order_failed", error);
    return json({ error: "order_creation_failed" }, 500);
  }
}

export async function handleOrders(req: Request, url: URL, db: DB, clean: (v: unknown, max: number) => string) {
  if (url.pathname === "/v1/orders" && req.method === "POST") {
    return createOrder(req, db, clean);
  }

  if (url.pathname === "/v1/internal/orders/phone-options" && req.method === "GET") {
    const actor = await readStaffSession(req, db);
    if (!actor) return json({ error: "unauthorized" }, 401);
    const locations = (await db`SELECT id, name FROM locations WHERE active ORDER BY id`)
      .filter((r: any) => ["orders.create", "orders.read"].every(p => permissionAllowed(actor.grants, p, Number(r.id))));
    if (!locations.length) return json({ error: "forbidden" }, 403);
    const raw = url.searchParams.get("locationId");
    if (raw === null) return json({ locations, variants: [] });
    const locationId = Number(raw);
    if (!locations.some((r: any) => Number(r.id) === locationId)) return json({ error: "forbidden" }, 403);
    const q = clean(url.searchParams.get("q"), 100);
    const variants = await db`
      SELECT pv.id, pv.sku, pv.size, pv.color, p.name,
             ROUND(pv.price * 100)::bigint AS price_minor, i.quantity - i.reserved AS available
      FROM product_variants pv JOIN products p ON p.id = pv.product_id
      JOIN inventory i ON i.variant_id = pv.id AND i.location_id = ${locationId}
      WHERE pv.active AND p.status = 'active' AND pv.currency = 'HNL' AND i.quantity > i.reserved
        AND (${q} = '' OR strpos(lower(p.name), lower(${q})) > 0 OR strpos(lower(pv.sku), lower(${q})) > 0)
      ORDER BY p.name, pv.sku LIMIT 100`;
    const recent = await db`
      SELECT id, order_number, status, grand_total_minor, currency, created_at
      FROM orders WHERE channel = 'PHONE' AND location_id = ${locationId}
      ORDER BY created_at DESC LIMIT 20`;
    // Separate operational handoff from the last 20 orders. Do not infer a missed appointment.
    const readyPickupPending = permissionAllowed(actor.grants, "payments.read", locationId) ? await db`
      SELECT o.id, o.order_number, f.updated_at AS pickup_updated_at, count(*) OVER()::int AS total
      FROM orders o JOIN fulfillments f ON f.order_id=o.id
      JOIN checkout_sessions c ON c.order_id=o.id
      JOIN payments p ON p.order_id=o.id AND p.checkout_session_id=c.id
      WHERE o.location_id=${locationId} AND o.channel='PHONE' AND o.status='READY'
        AND o.idempotency_key LIKE 'staff-phone:%' AND f.type='STORE_PICKUP' AND f.status='READY'
        AND c.metadata->>'source'='staff_phone_pickup' AND c.payment_method='CASH'
        AND p.method='CASH' AND p.provider='OFFLINE' AND p.status='PENDING'
      ORDER BY f.updated_at, o.id LIMIT 50` : null;
    return json({ locations, variants, recent, readyPickupPending,
      readyPickupPendingTotal: readyPickupPending === null ? null : Number(readyPickupPending[0]?.total || 0) });
  }

  if (url.pathname === "/v1/internal/orders/phone" && req.method === "POST") {
    const rawKey = req.headers.get("idempotency-key") || "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawKey)) return json({ error: "idempotency_key_required" }, 400);
    if (Number(req.headers.get("content-length") || 0) > 32768) return json({ error: "payload_too_large" }, 413);
    let body: any;
    try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
    const locationId = body?.locationId;
    const expectedPriceMinor = body?.expectedPriceMinor;
    if (!Number.isSafeInteger(locationId) || locationId < 1 || !Number.isSafeInteger(expectedPriceMinor) || expectedPriceMinor < 0 ||
        !Array.isArray(body?.items) || body.items.length !== 1 || !clean(body?.customer?.name, 120) || !clean(body?.customer?.phone, 80)) {
      return json({ error: "invalid_phone_order" }, 400);
    }
    const auth = await requireStaffPermission(req, db, "orders.create", { locationId, requireCsrf: true });
    if (!auth.ok) return auth.response;
    if (!permissionAllowed(auth.actor.grants, "orders.read", locationId)) return json({ error: "forbidden" }, 403);
    // Force channel and location; never accept a staff key from the public endpoint.
    const orderReq = new Request(req.url, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": rawKey.toLowerCase() },
      body: JSON.stringify({ channel: "PHONE", locationId, customer: body.customer, items: body.items })
    });
    const response = await createOrder(orderReq, db, clean, { actor: auth.actor, expectedPriceMinor });
    const result = await response.json();
    if (result.order) {
      const { token, ...order } = result.order;
      return json({ order, replayed: result.replayed }, response.status);
    }
    return json(result, response.status);
  }

  const phoneDetail = url.pathname.match(/^\/v1\/internal\/orders\/phone\/(\d+)$/);
  if (phoneDetail && ["GET", "PATCH"].includes(req.method)) {
    const orderId = Number(phoneDetail[1]);
    const locationRows = await db`SELECT location_id FROM orders WHERE id=${orderId} AND channel='PHONE'`;
    if (!locationRows.length) return json({ error: "not_found" }, 404);
    const locationId = Number(locationRows[0].location_id);
    const read = await requireStaffPermission(req, db, "orders.read", { locationId, requireCsrf: req.method === "PATCH" });
    if (!read.ok) return read.response;
    const snapshot = async (client: DB, lock = false) => {
      if (lock) await client`SELECT id FROM orders WHERE id=${orderId} FOR UPDATE`;
      const [row] = await client`
        SELECT status, idempotency_key LIKE 'staff-phone:%' AS staff_registered,
          EXISTS(SELECT 1 FROM checkout_sessions WHERE order_id=${orderId}) OR
          EXISTS(SELECT 1 FROM payments WHERE order_id=${orderId}) OR
          EXISTS(SELECT 1 FROM fulfillments WHERE order_id=${orderId}) AS linked,
          EXISTS(SELECT 1 FROM inventory_reservations WHERE order_id=${orderId} AND status='ACTIVE') AS reserved,
          EXISTS(SELECT 1 FROM inventory_reservations WHERE order_id=${orderId} AND status='ACTIVE' AND expires_at IS NOT NULL AND expires_at <= clock_timestamp()) AS due
        FROM orders WHERE id=${orderId} AND channel='PHONE'`;
      return row;
    };
    const detail = async () => {
      const row = await snapshot(db);
      const order = await loadOrder(db, orderId);
      if (!row || !order) return json({ error: "not_found" }, 404);
      const { token, ...visible } = order;
      const allowed = row.staff_registered && !row.linked && row.reserved;
      return json({ order: visible, linkedWorkflow: Boolean(row.linked),
        canConfirm: Boolean(allowed && !row.due && order.status === "PENDING_CONFIRMATION" && permissionAllowed(read.actor.grants, "orders.confirm", locationId)),
        canCancel: Boolean(allowed && ["PENDING_CONFIRMATION","CONFIRMED"].includes(order.status) && permissionAllowed(read.actor.grants, "orders.cancel", locationId)) });
    };
    if (req.method === "GET") return detail();
    let body: any;
    try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
    const target = clean(body?.status, 24).toUpperCase();
    const reason = clean(body?.reason, 240);
    if (!["CONFIRMED","CANCELLED"].includes(target) || body?.confirmed !== true || (target === "CANCELLED" && !reason)) {
      return json({ error: "confirmation_required" }, 400);
    }
    if (!permissionAllowed(read.actor.grants, target === "CONFIRMED" ? "orders.confirm" : "orders.cancel", locationId)) return json({ error: "forbidden" }, 403);
    const result = await db.begin(async (tx: DB) => {
      const row = await snapshot(tx, true);
      if (!row?.staff_registered || row.linked) return { error: "linked_or_legacy_order", status: 409 };
      if (row.status === target) return { ok: true };
      if (!row.reserved || !["PENDING_CONFIRMATION","CONFIRMED"].includes(row.status)) return { error: "invalid_transition", status: 409 };
      const transitioned = await transitionOrderInTx(tx, orderId, target, "staff:" + read.actor.userId, reason || "customer_phone_confirmed");
      if (transitioned.error) return transitioned;
      await writeAuditEvent(tx, { ...auditActor(read.actor), action: "order.phone_status_changed", resourceType: "Order",
        resourceId: orderId, locationId, outcome: "SUCCESS", reason: reason || "customer_phone_confirmed",
        metadata: { fromStatus: transitioned.current, toStatus: transitioned.target } });
      return { ok: true };
    });
    if (result.error) return json(result, result.status || 409);
    return detail();
  }

  const publicOrder = url.pathname.match(/^\/v1\/orders\/(\d+)$/);
  if (publicOrder && req.method === "GET") {
    await expirePendingReservations(db).catch(() => 0);
    const id = Number(publicOrder[1]);
    const token = clean(url.searchParams.get("token"), 80);
    if (!token) return json({ error: "token_required" }, 401);
    const rows = await db`SELECT public_token FROM orders WHERE id = ${id} LIMIT 1`;
    if (!rows.length || rows[0].public_token !== token) return json({ error: "not_found" }, 404);
    await expirePickupHold(db,id).catch(()=>null);
    return json({ order: await loadOrder(db, id) });
  }

  const publicAction = url.pathname.match(/^\/v1\/orders\/(\d+)\/(confirm|cancel)$/);
  if (publicAction && req.method === "POST") {
    const id = Number(publicAction[1]);
    const action = publicAction[2];
    const token = clean(url.searchParams.get("token"), 80);
    if (!token) return json({ error: "token_required" }, 401);
    const rows = await db`SELECT public_token FROM orders WHERE id = ${id} LIMIT 1`;
    if (!rows.length || rows[0].public_token !== token) return json({ error: "not_found" }, 404);
    const result: any = await transitionOrder(db, id, action === "confirm" ? "CONFIRMED" : "CANCELLED", "public", action === "cancel" ? "customer_cancelled" : null);
    if (result.error) return json(result, result.status || 409);
    return json({ order: await loadOrder(db, id) });
  }

  if (url.pathname === "/v1/internal/orders" && req.method === "GET") {
    const auth = await authorizeInternal(req, db, "orders.read");
    if (!auth.ok) return auth.response;

    const status = clean(url.searchParams.get("status"), 32).toUpperCase();
    const rows = await db`
      SELECT id, order_number, channel, status, currency, grand_total_minor, location_id,
             customer_name, customer_phone, created_at, updated_at,
             EXISTS(SELECT 1 FROM fulfillments f WHERE f.order_id=orders.id) AS has_fulfillment,
             EXISTS(SELECT 1 FROM cancellation_reviews r WHERE r.order_id=orders.id AND r.status IN ('REQUESTED','REVIEWING')) AS cancellation_review_active,
             EXISTS(SELECT 1 FROM checkout_sessions c WHERE c.order_id=orders.id AND c.metadata->>'source'='staff_phone_pickup') AS managed_phone_pickup,
             (EXISTS(SELECT 1 FROM checkout_sessions c WHERE c.order_id=orders.id)
               OR EXISTS(SELECT 1 FROM payments p WHERE p.order_id=orders.id)) AS cancellation_requires_review
      FROM orders
      WHERE (${status || null}::text IS NULL OR status = ${status || null}::text)
      ORDER BY created_at DESC
      LIMIT 100`;
    return json({ data: rows });
  }

  const internalOrder = url.pathname.match(/^\/v1\/internal\/orders\/(\d+)$/);
  if (internalOrder && req.method === "GET") {
    const id = Number(internalOrder[1]);
    const order = await loadOrder(db, id);
    if (!order) return json({ error: "not_found" }, 404);

    const auth = await authorizeInternal(req, db, "orders.read", {
      locationId: order.locationId
    });
    if (!auth.ok) return auth.response;

    return json({ order });
  }

  const internalStatus = url.pathname.match(/^\/v1\/internal\/orders\/(\d+)\/status$/);
  if (internalStatus && req.method === "PATCH") {
    const id = Number(internalStatus[1]);
    const locationRows = await db`
      SELECT location_id
      FROM orders
      WHERE id = ${id}
      LIMIT 1`;
    if (!locationRows.length) return json({ error: "not_found" }, 404);

    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ error: "invalid_json" }, 400);
    }

    const target = clean(body?.status, 32).toUpperCase();
    const reason = clean(body?.reason, 240) || null;
    const permission = target === "CANCELLED" ? "orders.cancel" : "orders.confirm";
    const auth = await authorizeInternal(req, db, permission, {
      locationId: Number(locationRows[0].location_id),
      mutation: true
    });
    if (!auth.ok) return auth.response;

    const actorLabel =
      auth.actor.type === "USER" ? "staff:" + auth.actor.userId : "service:" + auth.actor.service;

    const result: any = await db.begin(async (tx: DB) => {
      const transitioned: any = await transitionOrderInTx(tx, id, target, actorLabel, reason);
      if (transitioned.error) return transitioned;

      await writeAuditEvent(tx, {
        ...auditActor(auth.actor),
        action: "order.status_changed",
        resourceType: "Order",
        resourceId: id,
        locationId: Number(locationRows[0].location_id),
        outcome: "SUCCESS",
        reason,
        metadata: {
          fromStatus: transitioned.current,
          toStatus: transitioned.target
        }
      });

      return transitioned;
    });

    if (result.error) return json(result, result.status || 409);
    return json({ order: await loadOrder(db, id) });
  }

  if (url.pathname === "/v1/internal/reservations/expire" && req.method === "POST") {
    const auth = await authorizeInternal(req, db, "orders.cancel", { mutation: true });
    if (!auth.ok) return auth.response;

    const expired = await expirePendingReservations(db);
    await writeAuditEvent(db, {
      ...auditActor(auth.actor),
      action: "reservations.expire",
      resourceType: "InventoryReservation",
      outcome: "SUCCESS",
      metadata: { expiredCount: expired }
    });
    const pickup=await sweepPickupHolds(db);
    return json({ expired,pickup });
  }

  if (url.pathname.startsWith("/v1/orders") || url.pathname.startsWith("/v1/internal/orders") || url.pathname.startsWith("/v1/internal/reservations")) {
    return json({ error: "method_not_allowed" }, 405);
  }

  return null;
}
