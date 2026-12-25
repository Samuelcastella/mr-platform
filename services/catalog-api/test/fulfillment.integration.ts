import { SQL } from "bun";

if (Bun.env.ALLOW_DESTRUCTIVE_TEST_DB !== "true") {
  throw new Error("Refusing destructive integration test without ALLOW_DESTRUCTIVE_TEST_DB=true");
}

const db = new SQL({
  hostname: Bun.env.PGHOST!,
  port: Number(Bun.env.PGPORT || 5432),
  username: Bun.env.PGUSER!,
  password: Bun.env.PGPASSWORD!,
  database: Bun.env.PGDATABASE!,
  tls: false,
  max: 5
});

const base = Bun.env.API_BASE_URL || "http://127.0.0.1:3011";
const internalKey = Bun.env.INTERNAL_API_TOKEN || "ci-internal-token";
let failures = 0;

function ok(condition: unknown, message: string) {
  if (!condition) {
    failures++;
    console.error("FAIL", message);
  } else {
    console.log("ok  ", message);
  }
}

async function api(path: string, options: RequestInit = {}) {
  const response = await fetch(base + path, options);
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

async function createOrder(key: string, variantId: number) {
  return api("/v1/orders", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({
      channel: "WEB",
      customer: { name: "Cliente Fulfillment CI", phone: "9999-3333" },
      items: [{ variantId, quantity: 1 }]
    })
  });
}

async function createFulfillment(key: string, order: any, type = "LOCAL_DELIVERY") {
  const body: any = {
    orderId: order.id,
    orderToken: order.token,
    type,
    recipientName: "Cliente Fulfillment CI",
    recipientPhone: "9999-3333"
  };
  if (type !== "STORE_PICKUP") {
    body.department = "Cortés";
    body.municipality = "Puerto Cortés";
    body.addressLine = "Barrio CI, calle principal";
    body.addressReference = "Frente a referencia CI";
  }
  return api("/v1/fulfillments", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify(body)
  });
}

async function createCheckout(key: string, order: any, method: string) {
  return api("/v1/checkouts", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({
      orderId: order.id,
      orderToken: order.token,
      paymentMethod: method
    })
  });
}

async function confirmManualPayment(checkout: any) {
  return api("/v1/internal/payments/" + checkout.payment.id + "/status", {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-internal-key": internalKey },
    body: JSON.stringify({ status: "PAID", reason: "ci_verified_payment" })
  });
}

async function transitionFulfillment(id: number, status: string, extra: any = {}) {
  return api("/v1/internal/fulfillments/" + id + "/status", {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-internal-key": internalKey },
    body: JSON.stringify({ status, ...extra })
  });
}

await db.unsafe("TRUNCATE TABLE return_inspections, cod_collection_history, cod_collections, delivery_attempts, fulfillment_tracking_events, fulfillment_status_history, fulfillments, delivery_zones, payment_status_history, payment_attempts, payments, checkout_sessions, order_status_history, inventory_reservations, order_items, orders, inventory_movements, inventory, product_variants, products, locations RESTART IDENTITY CASCADE");

const loc = await db`
  INSERT INTO locations(name, country_code, type, active)
  VALUES('Tienda Fulfillment CI', 'HN', 'store', TRUE)
  RETURNING id`;
const locationId = Number(loc[0].id);

const product = await db`
  INSERT INTO products(name, slug, category, brand, status)
  VALUES('Producto Fulfillment CI', 'producto-fulfillment-ci', 'Ropa', 'MR', 'active')
  RETURNING id`;
const productId = Number(product[0].id);

const variants = await db`
  INSERT INTO product_variants(product_id, sku, size, color, price, currency, active)
  VALUES
    (${productId}, 'FUL-DELIVERY', 'M', 'Negro', 300.00, 'HNL', TRUE),
    (${productId}, 'FUL-RETURN', 'L', 'Azul', 350.00, 'HNL', TRUE),
    (${productId}, 'FUL-COD', 'S', 'Blanco', 400.00, 'HNL', TRUE),
    (${productId}, 'FUL-PICKUP', 'XL', 'Gris', 250.00, 'HNL', TRUE)
  RETURNING id, sku`;
const deliveryVariant = Number(variants[0].id);
const returnVariant = Number(variants[1].id);
const codVariant = Number(variants[2].id);
const pickupVariant = Number(variants[3].id);

await db`
  INSERT INTO inventory(variant_id, location_id, quantity, reserved)
  VALUES
    (${deliveryVariant}, ${locationId}, 2, 0),
    (${returnVariant}, ${locationId}, 2, 0),
    (${codVariant}, ${locationId}, 2, 0),
    (${pickupVariant}, ${locationId}, 2, 0)`;

const geography = await api("/v1/geography/countries/HN/subdivisions");
ok(
  geography.response.status === 200 &&
  geography.body.countryCode === "HN" &&
  Array.isArray(geography.body.subdivisions) &&
  geography.body.subdivisions.length === 18 &&
  geography.body.subdivisions.some((x: any) => x.name === "Cortés"),
  "geography endpoint expone los 18 departamentos canónicos de Honduras"
);

const noZone = await api("/v1/fulfillment/options?department=" + encodeURIComponent("Cortés"));
ok(noZone.response.status === 200 && noZone.body.options?.[0]?.quoteRequired === true, "departamento sin configuración retorna cotización requerida");

const unauthorizedZone = await api("/v1/internal/delivery-zones/" + encodeURIComponent("Cortés"), {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ serviceType: "LOCAL_DELIVERY", shippingMinor: 6000, etaMinDays: 1, etaMaxDays: 2 })
});
ok(unauthorizedZone.response.status === 401, "configuración de zona requiere autorización");

const zone = await api("/v1/internal/delivery-zones/" + encodeURIComponent("Cortés"), {
  method: "PUT",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({
    serviceType: "LOCAL_DELIVERY",
    shippingMinor: 6000,
    currency: "HNL",
    etaMinDays: 1,
    etaMaxDays: 2,
    provider: "MR"
  })
});
ok(zone.response.status === 200, "operador configura zona de entrega");

const configured = await api("/v1/fulfillment/options?department=" + encodeURIComponent("Cortés"));
ok(configured.response.status === 200, "cliente consulta opciones por departamento");
ok(configured.body.options?.[0]?.shippingMinor === 6000 && configured.body.options?.[0]?.etaMinDays === 1, "API devuelve tarifa y ETA server-side");

// Empty form values must not silently become zero-cost/same-day shipping.
const zoneUrl = "/v1/internal/delivery-zones/" + encodeURIComponent("Cortés");
const updateZone = (extra: any) => api(zoneUrl, {
  method: "PUT", headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({ serviceType: "LOCAL_DELIVERY", shippingMinor: 6000, currency: "HNL", etaMinDays: 1, etaMaxDays: 2, provider: "DEMO", ...extra })
});
for (const invalid of [
  { field: "shippingMinor", value: "", error: "invalid_shipping" },
  { field: "shippingMinor", value: false, error: "invalid_shipping" },
  { field: "etaMinDays", value: "", error: "invalid_eta" },
  { field: "etaMaxDays", value: false, error: "invalid_eta" },
  { field: "etaMaxDays", value: 2147483648, error: "invalid_eta" },
  { field: "currency", value: "USD", error: "invalid_currency" },
  { field: "currency", value: "HNLNOTVALID", error: "invalid_currency" },
  { field: "active", value: "false", error: "invalid_active" }
]) {
  const result = await updateZone({ [invalid.field]: invalid.value });
  ok(result.response.status === 400 && result.body.error === invalid.error,
    "zona rechaza valor inválido " + invalid.field + "=" + JSON.stringify(invalid.value));
  const retained = await api("/v1/fulfillment/options?department=" + encodeURIComponent("Cortés"));
  ok(retained.body.options?.[0]?.shippingMinor === 6000 && retained.body.options?.[0]?.etaMinDays === 1
    && retained.body.options?.[0]?.etaMaxDays === 2 && retained.body.options?.[0]?.currency === "HNL",
    "zona conserva configuración tras valor inválido " + invalid.field);
}
const afterInvalid = await api("/v1/fulfillment/options?department=" + encodeURIComponent("Cortés"));
ok(afterInvalid.body.options?.[0]?.shippingMinor === 6000 && afterInvalid.body.options?.[0]?.etaMinDays === 1
  && afterInvalid.body.options?.[0]?.currency === "HNL", "configuración válida se conserva tras entradas inválidas");
const incompleteZone = await updateZone({ shippingMinor: null, etaMinDays: null, etaMaxDays: null });
ok(incompleteZone.response.status === 200, "operador puede dejar tarifa desconocida");
const incomplete = await api("/v1/fulfillment/options?department=" + encodeURIComponent("Cortés"));
ok(incomplete.body.options?.[0]?.quoteRequired === true && incomplete.body.options?.[0]?.shippingMinor === null,
  "tarifa desconocida sigue requiriendo cotización");
const explicitFree = await updateZone({ shippingMinor: 0, etaMinDays: 0, etaMaxDays: 0 });
ok(explicitFree.response.status === 200, "cero explícito autorizado sigue permitido");
const free = await api("/v1/fulfillment/options?department=" + encodeURIComponent("Cortés"));
ok(free.body.options?.[0]?.quoteRequired === false && free.body.options?.[0]?.shippingMinor === 0, "envío gratuito explícito no se confunde con tarifa desconocida");
await updateZone({});

const deliveryOrderResp = await createOrder("ci-fulfillment-order-delivery", deliveryVariant);
const deliveryOrder = deliveryOrderResp.body.order;

const tampered = await api("/v1/fulfillments", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "ci-fulfillment-tampered" },
  body: JSON.stringify({
    orderId: deliveryOrder.id,
    orderToken: deliveryOrder.token,
    type: "LOCAL_DELIVERY",
    department: "Cortés",
    municipality: "Puerto Cortés",
    addressLine: "Dirección CI",
    shippingMinor: 1
  })
});
ok(tampered.response.status === 400 && tampered.body.error === "client_delivery_quote_not_allowed", "cliente no puede fijar tarifa de entrega");

const deliveryFulfillmentResp = await createFulfillment("ci-fulfillment-delivery-001", deliveryOrder);
ok(deliveryFulfillmentResp.response.status === 201, "crea fulfillment con dirección snapshot");
const deliveryFulfillment = deliveryFulfillmentResp.body.fulfillment;
ok(deliveryFulfillment.quote?.shippingMinor === 6000 && deliveryFulfillment.quote?.etaMaxDays === 2, "fulfillment congela tarifa y ETA");
ok(deliveryFulfillment.destination?.department === "Cortés" && deliveryFulfillment.destination?.municipality === "Puerto Cortés", "fulfillment conserva destino");
ok(/^MRF-/.test(deliveryFulfillment.trackingReference || ""), "fulfillment genera tracking normalizado");

const orderWithShipping = await api("/v1/orders/" + deliveryOrder.id + "?token=" + encodeURIComponent(deliveryOrder.token));
ok(orderWithShipping.body.order?.shippingTotalMinor === 6000, "selección de fulfillment actualiza shipping del Order");
ok(orderWithShipping.body.order?.grandTotalMinor === 36000, "Order recalcula total server-side con envío");

const replay = await createFulfillment("ci-fulfillment-delivery-001", deliveryOrder);
ok(replay.response.status === 200 && replay.body.replayed === true, "fulfillment creation es idempotente");
ok(Number(replay.body.fulfillment?.id) === Number(deliveryFulfillment.id), "retry no duplica fulfillment");

const publicTracking = await api("/v1/fulfillments/" + deliveryFulfillment.id + "?token=" + encodeURIComponent(deliveryFulfillment.token));
ok(publicTracking.response.status === 200 && publicTracking.body.fulfillment?.events?.length >= 1, "tracking público requiere token y expone eventos normalizados");

const deliveryCheckout = await createCheckout("ci-fulfillment-checkout-delivery", deliveryOrder, "CASH");
ok(deliveryCheckout.response.status === 201 && deliveryCheckout.body.checkout?.amountMinor === 36000, "checkout usa total con envío");

for (const status of ["PREPARING", "READY"]) {
  const step = await transitionFulfillment(deliveryFulfillment.id, status);
  ok(step.response.status === 200 && step.body.fulfillment?.status === status, "fulfillment transiciona a " + status);
}
const unpaidDispatch = await transitionFulfillment(deliveryFulfillment.id, "DISPATCHED");
ok(unpaidDispatch.response.status === 409 && unpaidDispatch.body.error === "dispatch_payment_required", "no despacha prepago sin confirmación");
const paidDelivery = await confirmManualPayment(deliveryCheckout.body.checkout);
ok(paidDelivery.response.status === 200 && paidDelivery.body.payment?.status === "PAID", "pago manual confirmado antes de despacho");
const duplicateConfirmation = await confirmManualPayment(deliveryCheckout.body.checkout);
ok(duplicateConfirmation.response.status === 409 && duplicateConfirmation.body.error === "invalid_transition", "confirmación manual repetida no duplica pago");
await db`UPDATE payments SET amount_minor=35999 WHERE id=${deliveryCheckout.body.checkout.payment.id}`;
ok((await transitionFulfillment(deliveryFulfillment.id,"DISPATCHED")).body.error==="dispatch_payment_required","despacho bloquea pago con importe incorrecto");
await db`UPDATE payments SET amount_minor=36000 WHERE id=${deliveryCheckout.body.checkout.payment.id}`;
for (const status of ["DISPATCHED", "OUT_FOR_DELIVERY"]) {
  const step = await transitionFulfillment(deliveryFulfillment.id, status);
  ok(step.response.status === 200 && step.body.fulfillment?.status === status, "fulfillment transiciona a " + status);
}

const consumed = await db`SELECT quantity, reserved FROM inventory WHERE variant_id = ${deliveryVariant} AND location_id = ${locationId}`;
ok(Number(consumed[0].quantity) === 1 && Number(consumed[0].reserved) === 0, "DISPATCHED consume inventario reservado");

const trackingEvent = await api("/v1/internal/fulfillments/" + deliveryFulfillment.id + "/tracking-events", {
  method: "POST",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({
    eventType: "COURIER_SCAN",
    status: "OUT_FOR_DELIVERY",
    description: "Escaneo CI",
    providerEventId: "provider-event-ci-1",
    locationText: "Puerto Cortés"
  })
});
ok(trackingEvent.response.status === 201, "agrega evento de tracking normalizado");

const trackingReplay = await api("/v1/internal/fulfillments/" + deliveryFulfillment.id + "/tracking-events", {
  method: "POST",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({
    eventType: "COURIER_SCAN",
    status: "OUT_FOR_DELIVERY",
    description: "Escaneo CI",
    providerEventId: "provider-event-ci-1",
    locationText: "Puerto Cortés"
  })
});
ok(trackingReplay.response.status === 200 && trackingReplay.body.replayed === true, "evento externo duplicado se deduplica");

const attempt = await api("/v1/internal/fulfillments/" + deliveryFulfillment.id + "/attempts", {
  method: "POST",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({ status: "FAILED", reason: "Cliente no disponible", actor: "courier-ci" })
});
ok(attempt.response.status === 201 && attempt.body.fulfillment?.status === "FAILED", "intento fallido queda auditado y cambia fulfillment a FAILED");
ok(attempt.body.fulfillment?.orderStatus === "SHIPPED", "intento fallido no revierte Order SHIPPED");

const retry = await transitionFulfillment(deliveryFulfillment.id, "OUT_FOR_DELIVERY", {
  reason: "segundo intento"
});
ok(retry.response.status === 200, "FAILED puede reintentarse");

// Simulate a historical state mismatch (old deployment/interruption) in this DEMO DB.
// A rejected transition must not persist an attempt or use a sequence number.
await db`UPDATE orders SET status='READY' WHERE id=${deliveryOrder.id}`;
const rejectedAttempt = await api("/v1/internal/fulfillments/" + deliveryFulfillment.id + "/attempts", {
  method: "POST", headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({ status: "SUCCESS", reason: "DEMO transición rechazada" })
});
ok(rejectedAttempt.response.status === 409 && rejectedAttempt.body.error === "order_state_mismatch",
  "intento incompatible se rechaza");
const rejectedRows = await db`SELECT count(*)::int AS n FROM delivery_attempts WHERE fulfillment_id=${deliveryFulfillment.id}`;
ok(rejectedRows[0].n === 1, "intento rechazado no deja entrega fantasma");
await db`UPDATE orders SET status='SHIPPED' WHERE id=${deliveryOrder.id}`;

const delivered = await api("/v1/internal/fulfillments/" + deliveryFulfillment.id + "/attempts", {
  method: "POST",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({
    status: "SUCCESS",
    reason: "Entregado al destinatario",
    actor: "courier-ci",
    proof: { receivedBy: "Cliente CI", note: "Entrega CI" }
  })
});
ok(delivered.response.status === 201 && delivered.body.fulfillment?.status === "DELIVERED", "intento exitoso finaliza fulfillment");
ok(delivered.body.attemptNumber === 2, "intento legítimo conserva secuencia tras rechazo");
ok(delivered.body.fulfillment?.proofOfDelivery?.receivedBy === "Cliente CI", "proof of delivery se conserva como metadata");
ok(delivered.body.fulfillment?.orderStatus === "DELIVERED", "fulfillment avanza Order mediante transición controlada");

const returnOrderResp = await createOrder("ci-fulfillment-order-return", returnVariant);
const returnOrder = returnOrderResp.body.order;
const returnFulfillmentResp = await createFulfillment("ci-fulfillment-return-001", returnOrder);
const returnFulfillment = returnFulfillmentResp.body.fulfillment;
const returnCheckout = await createCheckout("ci-fulfillment-checkout-return", returnOrder, "CASH");
const paidReturn = await confirmManualPayment(returnCheckout.body.checkout);
ok(paidReturn.response.status === 200, "pago de pedido de devolución confirmado");
for (const status of ["PREPARING", "READY", "DISPATCHED", "FAILED", "RETURNING", "RETURNED"]) {
  const step = await transitionFulfillment(returnFulfillment.id, status);
  ok(step.response.status === 200, "ruta de retorno acepta " + status);
}
const returnedInventory = await db`SELECT quantity, reserved FROM inventory WHERE variant_id = ${returnVariant} AND location_id = ${locationId}`;
ok(Number(returnedInventory[0].quantity) === 1 && Number(returnedInventory[0].reserved) === 0, "RETURNED no restockea automáticamente inventario vendido");

const inspections = await api("/v1/internal/return-inspections", {
  headers: { "x-internal-key": internalKey }
});
const inspection = inspections.body.data?.find((x: any) => Number(x.order_id) === Number(returnOrder.id));
ok(inspection?.status === "PENDING", "RETURNED crea inspección PENDING");

const restock = await api("/v1/internal/return-inspections/" + inspection.id, {
  method: "PATCH",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({ disposition: "RESTOCK", notes: "Aprobado por CI" })
});
ok(restock.response.status === 200 && restock.body.returnInspection?.status === "COMPLETED", "inspección autoriza restock");

const restockedInventory = await db`SELECT quantity, reserved FROM inventory WHERE variant_id = ${returnVariant} AND location_id = ${locationId}`;
ok(Number(restockedInventory[0].quantity) === 2 && Number(restockedInventory[0].reserved) === 0, "RESTOCK devuelve inventario solo después de inspección");

const returnMovement = await db`
  SELECT movement_type, quantity
  FROM inventory_movements
  WHERE reference = ${"return_inspection:" + inspection.id}
  ORDER BY id DESC
  LIMIT 1`;
ok(returnMovement[0]?.movement_type === "CUSTOMER_RETURN" && Number(returnMovement[0]?.quantity) === 1, "restock crea movimiento CUSTOMER_RETURN");

const doubleRestock = await api("/v1/internal/return-inspections/" + inspection.id, {
  method: "PATCH",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({ disposition: "RESTOCK" })
});
ok(doubleRestock.response.status === 409, "inspección completada no restockea dos veces");

const pickupOrderResp = await createOrder("ci-fulfillment-order-pickup", pickupVariant);
const pickupOrder = pickupOrderResp.body.order;
const pickupPayload={orderId:pickupOrder.id,orderToken:pickupOrder.token,type:"STORE_PICKUP",department:"Cortés",municipality:"DEMO",addressLine:"DEMO",addressReference:"DEMO"};
const pickupFulfillmentResp=await api("/v1/fulfillments",{method:"POST",headers:{"content-type":"application/json","idempotency-key":"ci-fulfillment-pickup-001"},body:JSON.stringify(pickupPayload)});
const cleanDestination=pickupFulfillmentResp.body.fulfillment?.destination;
ok(cleanDestination&&[cleanDestination.department,cleanDestination.municipality,cleanDestination.addressLine,cleanDestination.addressReference].every(x=>x===null),"API elimina dirección residual de retiro");
const retryPickup=await api("/v1/fulfillments",{method:"POST",headers:{"content-type":"application/json","idempotency-key":"ci-fulfillment-pickup-001"},body:JSON.stringify(pickupPayload)});
ok(retryPickup.response.status===200&&retryPickup.body.replayed===true,"reintento de retiro normalizado no crea otra entrega");

ok(pickupFulfillmentResp.response.status === 201 && pickupFulfillmentResp.body.fulfillment?.quote?.shippingMinor === 0, "store pickup funciona sin dirección ni envío");
const pickupFulfillment = pickupFulfillmentResp.body.fulfillment;
const pickupCheckout = await createCheckout("ci-fulfillment-checkout-pickup", pickupOrder, "CASH");
for (const status of ["PREPARING", "READY"]) {
  const step = await transitionFulfillment(pickupFulfillment.id, status);
  ok(step.response.status === 200, "store pickup transiciona a " + status);
}
const unpaidPickup = await transitionFulfillment(pickupFulfillment.id, "DELIVERED");
ok(unpaidPickup.response.status === 409 && unpaidPickup.body.error === "pickup_payment_required", "retiro sin efectivo confirmado no se entrega");
const pickupPaid = await confirmManualPayment(pickupCheckout.body.checkout);
ok(pickupPaid.response.status === 200, "retiro confirma efectivo antes de entregar");
ok((await transitionFulfillment(pickupFulfillment.id, "DELIVERED")).response.status === 200, "retiro pagado se entrega");
const pickupOrderDone = await api("/v1/orders/" + pickupOrder.id + "?token=" + encodeURIComponent(pickupOrder.token));
ok(pickupOrderDone.body.order?.status === "COMPLETED", "pickup entregado completa Order y consume inventario");

const codOrderResp = await createOrder("ci-fulfillment-order-cod", codVariant);
const codOrder = codOrderResp.body.order;
const codFulfillmentResp = await createFulfillment("ci-fulfillment-cod-001", codOrder);
const codFulfillment = codFulfillmentResp.body.fulfillment;
const codCheckoutResp = await createCheckout("ci-fulfillment-checkout-cod", codOrder, "CASH_ON_DELIVERY");
const codCheckout = codCheckoutResp.body.checkout;
ok(codCheckout.payment?.status === "PENDING", "COD Payment inicia PENDING");
const codBeforeDelivery = await db`SELECT id, status, expected_amount_minor FROM cod_collections WHERE payment_id = ${codCheckout.payment.id}`;
ok(codBeforeDelivery[0]?.status === "PENDING", "CODCollection inicia PENDING y separado de Payment");
const codCollectionId = Number(codBeforeDelivery[0].id);
for (const status of ["PREPARING", "READY"]) {
  ok((await transitionFulfillment(codFulfillment.id,status)).response.status===200,"COD fulfillment avanza a "+status);
}
await db`UPDATE cod_collections SET expected_amount_minor=expected_amount_minor-1 WHERE id=${codCollectionId}`;
ok((await transitionFulfillment(codFulfillment.id,"DISPATCHED")).body.error==="dispatch_payment_required","COD con importe de cobro incorrecto no despacha");
await db`UPDATE cod_collections SET expected_amount_minor=expected_amount_minor+1 WHERE id=${codCollectionId}`;
for (const status of ["DISPATCHED", "OUT_FOR_DELIVERY"]) {
  const step = await transitionFulfillment(codFulfillment.id, status);
  ok(step.response.status === 200, "COD fulfillment avanza a " + status);
}

const codDelivery = await api("/v1/internal/fulfillments/" + codFulfillment.id + "/attempts", {
  method: "POST",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({
    status: "SUCCESS",
    reason: "Entrega COD CI",
    actor: "courier-ci",
    codCollected: true,
    collectorReference: "courier-ci-cash",
    proof: { receivedBy: "Cliente COD CI" }
  })
});
ok(codDelivery.response.status === 201 && codDelivery.body.fulfillment?.status === "DELIVERED", "entrega COD se registra mediante intento exitoso");
const codAfterDelivery = await db`SELECT id, status, expected_amount_minor, collected_amount_minor FROM cod_collections WHERE payment_id = ${codCheckout.payment.id}`;
ok(codAfterDelivery[0]?.status === "COLLECTED", "entrega con cobro deja CODCollection COLLECTED");

const paymentAfterDelivery = await api("/v1/internal/payments/" + codCheckout.payment.id, {
  headers: { "x-internal-key": internalKey }
});
ok(paymentAfterDelivery.body.payment?.status === "PENDING", "DELIVERED/COLLECTED no marca Payment PAID automáticamente");

const reconciled = await api("/v1/internal/cod-collections/" + codCollectionId + "/status", {
  method: "PATCH",
  headers: { "content-type": "application/json", "x-internal-key": internalKey },
  body: JSON.stringify({ status: "RECONCILED", reason: "conciliacion_ci" })
});
ok(reconciled.response.status === 200 && reconciled.body.collection?.status === "RECONCILED", "COD se reconcilia en acción separada");

const paymentAfterReconcile = await api("/v1/internal/payments/" + codCheckout.payment.id, {
  headers: { "x-internal-key": internalKey }
});
ok(paymentAfterReconcile.body.payment?.status === "PAID", "Payment pasa a PAID solo al reconciliar COD");

const unauthorizedInternal = await api("/v1/internal/fulfillments");
ok(unauthorizedInternal.response.status === 401, "rutas internas de fulfillment requieren autorización");

// Simulate a saved legacy pickup hash from before address sanitization in DEMO only.
const legacyNormalized={orderId:pickupOrder.id,orderToken:pickupOrder.token,type:"STORE_PICKUP",department:null,municipality:"DEMO",addressLine:"DEMO",addressReference:"DEMO",recipientName:null,recipientPhone:null,heavyQuoteId:null};
const legacyPickupHash=new Bun.CryptoHasher("sha256").update(JSON.stringify(legacyNormalized)).digest("hex");
await db`UPDATE fulfillments SET idempotency_hash=${legacyPickupHash},municipality='DEMO',address_line='DEMO',address_reference='DEMO' WHERE order_id=${pickupOrder.id}`;
const oldRetry=await api("/v1/fulfillments",{method:"POST",headers:{"content-type":"application/json","idempotency-key":"ci-fulfillment-pickup-001"},body:JSON.stringify(pickupPayload)});
ok(oldRetry.response.status===200&&oldRetry.body.replayed===true,"replay histórico con dirección residual conserva entrega original");
const oldRow=await db`SELECT count(*)::int n,min(address_line) line FROM fulfillments WHERE order_id=${pickupOrder.id}`;
ok(oldRow[0]?.n===1&&oldRow[0]?.line==="DEMO","no se reescribe ni duplica una entrega histórica");
// DEMO: 101 newer shipments at another location test filtering before LIMIT.
// The scoped operator must not receive an empty list just because foreign rows
// occupy the most recent page.
const otherLocation = Number((await db`
  INSERT INTO locations(name,country_code,type,active) VALUES('Sucursal logística DEMO B','HN','store',TRUE)
  RETURNING id`)[0].id);
const scopeTag = crypto.randomUUID();
await db`
  INSERT INTO orders(order_number,public_token,channel,status,currency,location_id,idempotency_key,idempotency_hash,created_at)
  SELECT ${scopeTag} || '-order-' || g, ${scopeTag} || '-token-' || g, 'WEB','PENDING_CONFIRMATION','HNL',
    ${otherLocation},${scopeTag} || '-order-idem-' || g,'DEMO',NOW()+INTERVAL '1 day'
  FROM generate_series(1,101) g`;
await db`
  INSERT INTO fulfillments(public_token,order_id,type,provider,tracking_reference,idempotency_key,idempotency_hash,created_at)
  SELECT ${scopeTag} || '-ful-token-' || id,id,'STORE_PICKUP','DEMO',${scopeTag} || '-ref-' || id,
    ${scopeTag} || '-ful-idem-' || id,'DEMO',NOW()+INTERVAL '1 day'
  FROM orders WHERE location_id=${otherLocation}`;
const [foreign] = await db`SELECT f.id FROM fulfillments f JOIN orders o ON o.id=f.order_id WHERE o.location_id=${otherLocation} LIMIT 1`;
async function scopeStaff(role: string, location: number | null) {
  const email = role.toLowerCase() + "-" + scopeTag + "@example.test";
  const password = "DEMO-" + crypto.randomUUID() + "-A9!";
  const hash = await Bun.password.hash(password, { algorithm: "argon2id" });
  const [{id}] = await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status,email_verified_at)
    VALUES(${email},'DEMO logística',${hash},'ACTIVE',NOW()) RETURNING id`;
  const [r] = await db`SELECT id FROM roles WHERE code=${role}`;
  await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type,scope_location_id)
    VALUES(${id},${r.id},${location === null ? "GLOBAL" : "LOCATION"},${location})`;
  const login = await api("/v1/auth/login", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email,password})});
  ok(login.response.status === 200, "sesión DEMO " + role);
  return { cookie: (login.response.headers.get("set-cookie") || "").split(";")[0] };
}
const scopeOperator = await scopeStaff("FULFILLMENT_OPERATOR",locationId);
const scopeManager = await scopeStaff("MANAGER",locationId);
const scopeAnalyst = await scopeStaff("ANALYST",locationId);
const scopeInventory = await scopeStaff("INVENTORY_OPERATOR",locationId);
const scopeGlobal = await scopeStaff("ADMIN",null);
const listPath="/v1/internal/fulfillments";
for (const [name,headers] of [["operador",scopeOperator],["encargada",scopeManager],["analista",scopeAnalyst]] as const) {
  const list=await api(listPath,{headers});
  ok(list.response.status===200 && list.body.data?.some((f:any)=>Number(f.id)===Number(deliveryFulfillment.id)) &&
     list.body.data.every((f:any)=>Number(f.location_id)===locationId),
    name+" ve solo su sucursal incluso con 101 entregas ajenas más recientes");
  const own=await api(listPath+"?locationId="+locationId+"&status=DELIVERED",{headers});
  ok(own.response.status===200 && own.body.data?.length>0 && own.body.data.every((f:any)=>Number(f.location_id)===locationId&&f.status==="DELIVERED"),
    name+" filtra estado y sucursal propia");
  ok((await api(listPath+"?locationId="+otherLocation,{headers})).response.status===403,name+" no enumera sucursal ajena");
  ok((await api(listPath+"/"+foreign.id,{headers})).response.status===403,name+" no accede detalle ajeno");
  ok((await api(listPath+"/"+deliveryFulfillment.id,{headers})).response.status===200,name+" conserva detalle propio");
}
ok((await api(listPath,{headers:scopeInventory})).response.status===403,"rol sin fulfillment.read no puede listar");
const globalList=await api(listPath,{headers:scopeGlobal});
ok(globalList.response.status===200&&globalList.body.data?.length===100&&globalList.body.data.every((f:any)=>Number(f.location_id)===otherLocation),
  "administrador global conserva listado reciente y límite");
const globalOwn=await api(listPath+"?locationId="+locationId,{headers:scopeGlobal});
ok(globalOwn.response.status===200&&globalOwn.body.data?.length>0&&globalOwn.body.data.every((f:any)=>Number(f.location_id)===locationId),
  "administrador global puede filtrar sucursal");
ok((await api(listPath+"?locationId=bad",{headers:scopeGlobal})).response.status===400,"ubicación inválida no abre consulta global");

// Remove only the synthetic newer queue rows. Other integration suites share
// this disposable database and must not inherit the future-date crowding fixture.
await db`DELETE FROM fulfillments WHERE order_id IN (
  SELECT id FROM orders WHERE location_id=${otherLocation} AND idempotency_hash='DEMO'
)`;
await db`DELETE FROM orders WHERE location_id=${otherLocation} AND idempotency_hash='DEMO'`;

if (failures) {
  console.error(failures + " fallo(s)");
  process.exit(1);
}

console.log("Todo correcto — fulfillment/logistics");
await db.close();
