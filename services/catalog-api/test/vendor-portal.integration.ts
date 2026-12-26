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
const serviceKey = Bun.env.INTERNAL_API_TOKEN || "ci-internal-token";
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

function cookieFrom(response: Response) {
  const raw = response.headers.get("set-cookie") || "";
  return raw.split(";")[0] || "";
}

const internalHeaders = {
  "content-type": "application/json",
  "x-internal-key": serviceKey
};

await db.unsafe(
  "TRUNCATE TABLE vendor_sessions, vendor_invitations, vendor_users, product_images, inventory_movements, inventory, product_variants, products, suppliers, locations RESTART IDENTITY CASCADE"
);

const supplierOne = await api("/v1/internal/suppliers", {
  method: "POST",
  headers: internalHeaders,
  body: JSON.stringify({
    name: "Boutique Aliada CI",
    countryCode: "HN",
    defaultCurrency: "HNL",
    email: "aliada@example.com"
  })
});
ok(supplierOne.response.status === 201, "crea proveedor aliado");
const supplierOneId = Number(supplierOne.body?.supplier?.id);
ok(supplierOneId > 0, "proveedor aliado recibe id");

const invite = await api("/v1/internal/vendor-invitations", {
  method: "POST",
  headers: internalHeaders,
  body: JSON.stringify({
    supplierId: supplierOneId,
    email: "vendor1@example.com",
    expiresHours: 24
  })
});
ok(invite.response.status === 201, "crea invitación privada de proveedor");
const token = String(invite.body?.invitation?.token || "");
ok(token.length > 30, "invitación entrega token de un solo uso");

const inspect = await api("/v1/vendor/invitation?token=" + encodeURIComponent(token));
ok(inspect.response.status === 200 && inspect.body?.invitation?.valid === true, "proveedor puede validar invitación");

const accepted = await api("/v1/vendor/invitation/accept", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    token,
    email: "vendor1@example.com",
    displayName: "Proveedor Uno",
    password: "Vendor-Strong-Password-2026"
  })
});
ok(accepted.response.status === 201, "proveedor activa su cuenta");

const reused = await api("/v1/vendor/invitation/accept", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    token,
    email: "vendor1@example.com",
    displayName: "Proveedor Uno",
    password: "Vendor-Strong-Password-2026"
  })
});
ok(reused.response.status === 410, "invitación no puede reutilizarse");

const login = await api("/v1/vendor/auth/login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    email: "vendor1@example.com",
    password: "Vendor-Strong-Password-2026"
  })
});
const vendorCookie = cookieFrom(login.response);
const vendorCsrf = String(login.body?.csrfToken || "");
ok(login.response.status === 200, "proveedor inicia sesión");
ok(vendorCookie.startsWith("mrvendor="), "portal emite cookie separada de StaffUser");
ok(vendorCsrf.length > 20, "portal emite CSRF");

const noCsrf = await api("/v1/vendor/catalog/products", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    cookie: vendorCookie
  },
  body: JSON.stringify({
    name: "Producto sin CSRF",
    sku: "VENDOR-NO-CSRF",
    price: 100
  })
});
ok(noCsrf.response.status === 403, "mutación de proveedor exige CSRF");

const product = await api("/v1/vendor/catalog/products", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    cookie: vendorCookie,
    "x-csrf-token": vendorCsrf
  },
  body: JSON.stringify({
    name: "Vestido Aliado CI",
    category: "Ropa",
    brand: "Boutique Aliada",
    sku: "ALIADA-CI-001",
    price: 950,
    cost: 450,
    stock: 4,
    size: "M",
    color: "Azul",
    imageUrl: "https://example.com/aliada-ci-001.jpg"
  })
});
ok(product.response.status === 201, "proveedor crea producto en borrador");
const productId = Number(product.body?.product?.id);
ok(product.body?.product?.review_status === "DRAFT", "producto externo nace en DRAFT");

const hidden = await api("/v1/products?status=active");
ok(
  !Array.isArray(hidden.body?.data) || !hidden.body.data.some((p: any) => Number(p.id) === productId),
  "producto externo no aparece público antes de aprobación"
);

const submit = await api("/v1/vendor/catalog/products/" + productId + "/submit", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    cookie: vendorCookie,
    "x-csrf-token": vendorCsrf
  },
  body: "{}"
});
ok(submit.response.status === 200, "proveedor envía producto a revisión");
ok(submit.body?.product?.review_status === "SUBMITTED", "revisión queda SUBMITTED");

const reviewQueue = await api("/v1/internal/vendor-products?status=SUBMITTED", {
  headers: { "x-internal-key": serviceKey }
});
ok(
  reviewQueue.response.status === 200 &&
  reviewQueue.body?.data?.some((p: any) => Number(p.id) === productId),
  "Control Center recibe producto enviado"
);
const queuedProduct = reviewQueue.body?.data?.find((p: any) => Number(p.id) === productId);
ok(queuedProduct?.commercialModel == null, "producto proveedor llega sin commercialModel inferido");
ok(queuedProduct?.defaultCondition == null, "producto proveedor llega sin condición inferida");

const approvalWithoutClassification = await api("/v1/internal/vendor-products/" + productId + "/review", {
  method: "POST",
  headers: internalHeaders,
  body: JSON.stringify({ decision: "APPROVE", note: "Intento sin clasificación" })
});
ok(
  approvalWithoutClassification.response.status === 409 &&
  approvalWithoutClassification.body?.error === "classification_required",
  "aprobación exige clasificación explícita del staff"
);

const stillSubmitted = await db`
  SELECT review_status,status,commercial_model,default_condition
  FROM products
  WHERE id=${productId}`;
ok(
  stillSubmitted[0]?.review_status === "SUBMITTED" &&
  stillSubmitted[0]?.status === "draft" &&
  stillSubmitted[0]?.commercial_model == null &&
  stillSubmitted[0]?.default_condition == null,
  "fallo de clasificación no publica ni infiere campos"
);

const approved = await api("/v1/internal/vendor-products/" + productId + "/review", {
  method: "POST",
  headers: internalHeaders,
  body: JSON.stringify({
    decision: "APPROVE",
    note: "Aprobado por CI",
    commercialModel: "curated",
    defaultCondition: "new"
  })
});
ok(approved.response.status === 200, "administrador clasifica y aprueba producto externo");
ok(
  approved.body?.product?.review_status === "APPROVED" &&
  approved.body?.product?.status === "active",
  "aprobación publica producto"
);
ok(
  approved.body?.product?.commercial_model === "curated" &&
  approved.body?.product?.default_condition === "new",
  "aprobación persiste clasificación del revisor"
);

const visible = await api("/v1/products?status=active");
const publicProduct = Array.isArray(visible.body?.data)
  ? visible.body.data.find((p: any) => Number(p.id) === productId)
  : null;
ok(Boolean(publicProduct), "producto aprobado llega al catálogo público");
ok(publicProduct?.commercialModel === "curated", "catálogo público expone clasificación revisada");
ok(publicProduct?.defaultCondition === "new", "catálogo público expone condición revisada");

const vendorLocation = await db`
  SELECT id, supplier_id, type
  FROM locations
  WHERE supplier_id = ${supplierOneId}
  LIMIT 1`;
ok(
  vendorLocation.length === 1 &&
  Number(vendorLocation[0].supplier_id) === supplierOneId &&
  vendorLocation[0].type === "vendor",
  "inventario externo queda aislado en ubicación del proveedor"
);

const vendorIsDefault=Number(visible.body.locationId)===Number(vendorLocation[0].id);
ok(Number(publicProduct?.stock)===(vendorIsDefault?4:0), "catálogo por defecto muestra stock del proveedor únicamente si su ubicación es la reservable por defecto");
const vendorScoped = await api("/v1/products?status=active&locationId=" + Number(vendorLocation[0].id));
const vendorProduct = vendorScoped.body?.data?.find((p:any)=>Number(p.id)===productId);
ok(vendorScoped.response.status===200&&Number(vendorScoped.body.locationId)===Number(vendorLocation[0].id)&&Number(vendorProduct?.stock)===4,
  "stock del proveedor permanece disponible en su ubicación reservable explícita");

const supplierTwo = await api("/v1/internal/suppliers", {
  method: "POST",
  headers: internalHeaders,
  body: JSON.stringify({
    name: "Segunda Boutique CI",
    countryCode: "HN",
    defaultCurrency: "HNL"
  })
});
const supplierTwoId = Number(supplierTwo.body?.supplier?.id);
const inviteTwo = await api("/v1/internal/vendor-invitations", {
  method: "POST",
  headers: internalHeaders,
  body: JSON.stringify({
    supplierId: supplierTwoId,
    email: "vendor2@example.com"
  })
});
const tokenTwo = String(inviteTwo.body?.invitation?.token || "");
await api("/v1/vendor/invitation/accept", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    token: tokenTwo,
    email: "vendor2@example.com",
    displayName: "Proveedor Dos",
    password: "Vendor-Two-Password-2026"
  })
});
const loginTwo = await api("/v1/vendor/auth/login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    email: "vendor2@example.com",
    password: "Vendor-Two-Password-2026"
  })
});
const catalogTwo = await api("/v1/vendor/catalog", {
  headers: { cookie: cookieFrom(loginTwo.response) }
});
ok(
  catalogTwo.response.status === 200 &&
  !catalogTwo.body?.data?.some((p: any) => Number(p.id) === productId),
  "un proveedor no puede ver el catálogo privado de otro"
);

// M11: a previously invited / authenticated supplier cannot continue onboarding or publish new listings after deactivation.
const vendorHeaders = { "content-type": "application/json", cookie: vendorCookie, "x-csrf-token": vendorCsrf };
const createDraft = (sku: string) => api("/v1/vendor/catalog/products", {
  method: "POST", headers: vendorHeaders,
  body: JSON.stringify({ name: sku, sku, price: 30, stock: 1, imageUrl: "https://example.com/demo.jpg" })
});
const pending = await createDraft("DEMO-INACTIVE-PENDING");
const pendingId = Number(pending.body?.product?.id);
ok(pending.response.status === 201 && pendingId > 0, "DEMO crea producto previo a desactivación");
const pendingSubmit = await api(`/v1/vendor/catalog/products/${pendingId}/submit`, {method: "POST", headers: vendorHeaders, body: "{}"});
ok(pendingSubmit.response.status === 200, "DEMO producto queda pendiente de revisión");
const oldDraft = await createDraft("DEMO-INACTIVE-DRAFT");
const oldDraftId = Number(oldDraft.body?.product?.id);
ok(oldDraft.response.status === 201 && oldDraftId > 0, "DEMO segundo borrador previo a desactivación");
const unusedInvite = await api("/v1/internal/vendor-invitations", {method: "POST", headers: internalHeaders,
  body: JSON.stringify({supplierId: supplierOneId, email: "demo-inactive@example.com"})});
const unusedToken = String(unusedInvite.body?.invitation?.token || "");
ok(unusedInvite.response.status === 201 && unusedToken.length > 30, "DEMO invitación no consumida antes de desactivación");
const beforeCounts = await db`SELECT (SELECT COUNT(*)::int FROM vendor_users) AS users, (SELECT COUNT(*)::int FROM vendor_sessions) AS sessions,
 (SELECT COUNT(*)::int FROM products) AS products, (SELECT COUNT(*)::int FROM inventory_movements) AS movements`;
const deactivated = await api(`/v1/internal/suppliers/${supplierOneId}`, {method: "PATCH", headers: internalHeaders, body: JSON.stringify({active: false})});
ok(deactivated.response.status === 200 && deactivated.body?.supplier?.active === false, "staff desactiva proveedor DEMO por ruta real");
const inactiveInspect = await api("/v1/vendor/invitation?token=" + encodeURIComponent(unusedToken));
ok(inactiveInspect.response.status === 410 && inactiveInspect.body?.invitation?.valid === false, "invitación anterior no está disponible tras desactivación");
const inactiveAccept = await api("/v1/vendor/invitation/accept", {method: "POST", headers: {"content-type": "application/json"},
 body: JSON.stringify({token: unusedToken, email: "demo-inactive@example.com", displayName: "DEMO", password: "Demo-Password-2026"})});
ok(inactiveAccept.response.status === 410, "no se activa usuario con invitación de proveedor inactivo");
const inactiveLogin = await api("/v1/vendor/auth/login", {method: "POST", headers: {"content-type": "application/json"},
 body: JSON.stringify({email: "vendor1@example.com", password: "Vendor-Strong-Password-2026"})});
ok(inactiveLogin.response.status === 401 && inactiveLogin.body?.error === "invalid_credentials" && !cookieFrom(inactiveLogin.response), "proveedor inactivo no inicia sesión ni obtiene cookie");
const inactiveMe = await api("/v1/vendor/auth/me", {headers: {cookie: vendorCookie}});
ok(inactiveMe.response.status === 401, "sesión previa pierde acceso a identidad tras desactivación");
const inactiveCatalog = await api("/v1/vendor/catalog", {headers: {cookie: vendorCookie}});
ok(inactiveCatalog.response.status === 401 && !inactiveCatalog.body?.data, "sesión previa pierde acceso a catálogo privado");
const blockedNew = await createDraft("DEMO-INACTIVE-BLOCKED");
ok(blockedNew.response.status === 401, "sesión previa no puede crear nuevo producto");
const blockedSubmit = await api(`/v1/vendor/catalog/products/${oldDraftId}/submit`, {method: "POST", headers: vendorHeaders, body: "{}"});
ok(blockedSubmit.response.status === 401, "sesión previa no puede enviar borrador de proveedor inactivo");
const blockedApproval = await api(`/v1/internal/vendor-products/${pendingId}/review`, {method: "POST", headers: internalHeaders,
 body: JSON.stringify({decision: "APPROVE", commercialModel: "curated", defaultCondition: "new"})});
ok(blockedApproval.response.status === 409 && blockedApproval.body?.error === "supplier_inactive", "staff no puede publicar nuevo producto de proveedor inactivo");
const bypassApproval = await api(`/v1/internal/catalog/products/${pendingId}`, {method: "PATCH", headers: internalHeaders,
 body: JSON.stringify({status: "active", commercialModel: "curated", defaultCondition: "new"})});
ok(bypassApproval.response.status === 409 && bypassApproval.body?.error === "vendor_review_required", "catálogo genérico no permite saltar revisión de ficha pendiente");
const afterCounts = await db`SELECT (SELECT COUNT(*)::int FROM vendor_users) AS users, (SELECT COUNT(*)::int FROM vendor_sessions) AS sessions,
 (SELECT COUNT(*)::int FROM products) AS products, (SELECT COUNT(*)::int FROM inventory_movements) AS movements`;
ok(JSON.stringify(beforeCounts[0]) === JSON.stringify(afterCounts[0]), "bloqueos no crean usuarios, sesiones, productos ni movimientos");
const persisted = await db`SELECT id,review_status,status FROM products WHERE id IN (${pendingId},${oldDraftId},${productId}) ORDER BY id`;
const persistedById = new Map(persisted.map((p: any) => [Number(p.id), p]));
ok(persistedById.get(oldDraftId)?.review_status === "DRAFT" && persistedById.get(pendingId)?.review_status === "SUBMITTED" && persistedById.get(pendingId)?.status === "draft", "borrador y pendiente conservan estado; no hay publicación");
ok(persistedById.get(productId)?.review_status === "APPROVED" && persistedById.get(productId)?.status === "active", "producto histórico aprobado conserva estado");
const publicAfterBlocked = await api("/v1/products?status=active");
ok(!publicAfterBlocked.body?.data?.some((p: any) => Number(p.id) === pendingId), "catálogo público no muestra ficha pendiente bloqueada");
const staffReject = await api(`/v1/internal/vendor-products/${pendingId}/review`, {method: "POST", headers: internalHeaders,
 body: JSON.stringify({decision: "REJECT", note: "DEMO proveedor inactivo"})});
ok(staffReject.response.status === 200 && staffReject.body?.product?.review_status === "REJECTED", "staff aún puede rechazar pendiente sin publicar");
const activeVendor = await api("/v1/vendor/catalog", {headers: {cookie: cookieFrom(loginTwo.response)}});
ok(activeVendor.response.status === 200, "segundo proveedor activo conserva acceso");

// Competing deactivation wins by taking the supplier row first. The session check
// sees the previously committed ACTIVE row; the write must wait and recheck.
const activeTwoHeaders={"content-type":"application/json",cookie:cookieFrom(loginTwo.response),"x-csrf-token":String(loginTwo.body?.csrfToken||"")};
let racingCreate: Promise<any> | undefined;
let observedWait=false;
await db.begin(async tx => {
  await tx`UPDATE suppliers SET active=FALSE WHERE id=${supplierTwoId}`;
  racingCreate=api("/v1/vendor/catalog/products",{method:"POST",headers:activeTwoHeaders,body:JSON.stringify({name:"DEMO race",sku:"DEMO-INACTIVE-RACE",price:30,stock:1})});
  for(let i=0;i<100;i++) {
    const waits=await tx`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM suppliers%FOR SHARE%'`;
    if(waits.length){observedWait=true;break;}
    // pg_stat_activity snapshots are transaction-cached unless cleared.
    await tx`SELECT pg_stat_clear_snapshot()`;
    await Bun.sleep(20);
  }
});
const racingResult=await racingCreate;
ok(observedWait,"carrera DEMO observa escritura de proveedor bloqueada por desactivación");
ok(racingResult?.response.status===401 && (await db`SELECT 1 FROM product_variants WHERE sku='DEMO-INACTIVE-RACE'`).length===0,"tras commit de desactivación, escritura concurrente revalida y no crea variante");

await db.end();

if (failures) {
  console.error("\nVendor portal integration failures:", failures);
  process.exit(1);
}
console.log("\nVendor portal integration OK");
