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

const internalHeaders = {
  "content-type": "application/json",
  "x-internal-key": serviceKey
};

await db.unsafe(
  "TRUNCATE TABLE inventory_movements, inventory, product_variants, products, locations RESTART IDENTITY CASCADE"
);

const created = await api("/v1/internal/catalog/products", {
  method: "POST",
  headers: internalHeaders,
  body: JSON.stringify({
    name: "Vestido Prueba CI",
    category: "Ropa",
    brand: "MR",
    commercialModel: "curated",
    defaultCondition: "new",
    status: "draft",
    imageUrl: "https://example.com/vestido-prueba-ci.jpg",
    variants: [{
      sku: "MR-CI-VEST-001",
      size: "M",
      color: "Negro",
      cost: 400,
      price: 850,
      currency: "HNL",
      stock: 5
    }]
  })
});

ok(created.response.status === 201, "crea producto en borrador");
const productId = Number(created.body?.product?.id);
const variantId = Number(created.body?.variants?.[0]?.id);
ok(productId > 0, "producto recibe id");
ok(variantId > 0, "variante recibe id");
ok(Number(created.body?.variants?.[0]?.stock) === 5, "stock inicial registrado");

const hidden = await api("/v1/products?status=active");
ok(hidden.response.status === 200, "catálogo público responde");
ok(
  !Array.isArray(hidden.body?.data) || !hidden.body.data.some((p: any) => Number(p.id) === productId),
  "borrador no aparece públicamente"
);

const published = await api("/v1/internal/catalog/products/" + productId, {
  method: "PATCH",
  headers: internalHeaders,
  body: JSON.stringify({ status: "active" })
});
ok(published.response.status === 200, "publica producto");
ok(published.body?.product?.status === "active", "estado cambia a active");

const visible = await api("/v1/products?status=active");
const publicProduct = Array.isArray(visible.body?.data)
  ? visible.body.data.find((p: any) => Number(p.id) === productId)
  : null;
ok(Boolean(publicProduct), "producto publicado aparece en storefront API");
ok(Number(publicProduct?.stock) === 5, "storefront API expone stock autoritativo");
ok(publicProduct?.variants?.[0]?.sku === "MR-CI-VEST-001", "storefront API expone SKU");
ok(publicProduct?.commercialModel === "curated", "storefront API expone commercialModel");
ok(publicProduct?.defaultCondition === "new", "storefront API expone defaultCondition");
ok(
  publicProduct?.images?.[0]?.url === "https://example.com/vestido-prueba-ci.jpg",
  "storefront API expone imagen principal"
);

const adjusted = await api("/v1/internal/catalog/variants/" + variantId + "/stock", {
  method: "POST",
  headers: internalHeaders,
  body: JSON.stringify({ quantity: 8 })
});
ok(adjusted.response.status === 200, "ajusta stock desde ruta interna");
ok(Number(adjusted.body?.quantity) === 8, "stock queda en 8");

const refreshed = await api("/v1/products?status=active");
const refreshedProduct = Array.isArray(refreshed.body?.data)
  ? refreshed.body.data.find((p: any) => Number(p.id) === productId)
  : null;
ok(Number(refreshedProduct?.stock) === 8, "nuevo stock llega al catálogo público");

const movements = await db`
  SELECT movement_type, quantity
  FROM inventory_movements
  WHERE variant_id=${variantId}
  ORDER BY id`;
ok(
  movements.some((x: any) => x.movement_type === "INITIAL_STOCK" && Number(x.quantity) === 5),
  "registra movimiento de stock inicial"
);
ok(
  movements.some((x: any) => x.movement_type === "ADJUSTMENT" && Number(x.quantity) === 3),
  "registra movimiento de ajuste"
);

// DEMO multisite: the storefront and order must refer to the same stock
// location. Another branch (and inactive locations) cannot inflate the default.
const [{location_id: primaryId}] = await db`SELECT location_id FROM inventory WHERE variant_id=${variantId}`;
const [{id: otherId}] = await db`INSERT INTO locations(name,country_code,type,active) VALUES('Sucursal DEMO B','HN','store',true) RETURNING id`;
const [{id: inactiveId}] = await db`INSERT INTO locations(name,country_code,type,active) VALUES('Sucursal DEMO inactiva','HN','store',false) RETURNING id`;
await db`UPDATE inventory SET quantity=0,reserved=0 WHERE variant_id=${variantId} AND location_id=${primaryId}`;
await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${variantId},${otherId},3,1),(${variantId},${inactiveId},10,0)`;
const activePath = "/v1/products?status=active";
const getStock = async (query = "") => {
  const result = await api(activePath + query);
  const product = result.body.data?.find((x:any)=>Number(x.id)===productId);
  return { ...result, product, available: product?.variants?.find((v:any)=>Number(v.id)===variantId)?.available };
};
const makeOrder = (extra:any={}) => api("/v1/orders", {method:"POST",headers:{"content-type":"application/json","idempotency-key":"ci-scope-"+crypto.randomUUID()},
  body:JSON.stringify({channel:"WEB",items:[{variantId,quantity:1}],...extra})});
const defaultScope=await getStock();
ok(defaultScope.response.status===200 && Number(defaultScope.body.locationId)===Number(primaryId) && defaultScope.product?.stock===0 && defaultScope.available===0,
  "catálogo por defecto muestra cero de la ubicación reservable, no suma sucursales");
const defaultOrder=await makeOrder();
ok(defaultOrder.response.status===409 && defaultOrder.body.error==="insufficient_stock",
  "pedido sin ubicación respeta cero stock de ubicación por defecto");
const explicitA=await getStock("&locationId="+primaryId);
ok(explicitA.response.status===200&&explicitA.available===0,"catálogo explícito de ubicación A no suma B");
const explicitB=await getStock("&locationId="+otherId);
ok(explicitB.response.status===200&&Number(explicitB.body.locationId)===Number(otherId)&&explicitB.available===2&&explicitB.product?.stock===2,
  "catálogo explícito de B excluye reservas e inventario inactivo");
const explicitOrder=await makeOrder({locationId:Number(otherId)});
ok(explicitOrder.response.status===201&&Number(explicitOrder.body.order?.locationId)===Number(otherId),"pedido explícito reserva B");
ok((await getStock("&locationId="+otherId)).available===1,"reserva B disminuye solo disponibilidad B");
ok((await getStock()).available===0,"reserva B no cambia disponibilidad A");
ok((await getStock("&locationId="+inactiveId)).response.status===400,"catálogo no expone ubicaciones inactivas");
ok((await makeOrder({locationId:Number(inactiveId)})).response.status===400,"pedido tampoco acepta ubicación inactiva");
for(const bad of ["","0","oops","-1","1.2"]){
  ok((await getStock("&locationId="+encodeURIComponent(bad))).response.status===400,"catálogo rechaza ubicación malformada "+JSON.stringify(bad));
  ok((await makeOrder({locationId:bad})).response.status===400,"pedido no convierte ubicación malformada en omisión "+JSON.stringify(bad));
}
ok((await getStock("&locationId=999999")).response.status===400,"catálogo rechaza ubicación inexistente");
ok((await makeOrder({locationId:999999})).response.status===400,"pedido rechaza ubicación inexistente");
ok((await makeOrder({locationId:false})).response.status===400,"pedido rechaza ubicación booleana");
await db`UPDATE locations SET active=false WHERE id=${primaryId}`;
const nextDefault=await getStock();
ok(nextDefault.response.status===200&&Number(nextDefault.body.locationId)===Number(otherId)&&nextDefault.available===1,
  "desactivar A desplaza catálogo por defecto a la nueva primera activa");
const nextOrder=await makeOrder();
ok(nextOrder.response.status===201&&Number(nextOrder.body.order?.locationId)===Number(otherId),"pedido por defecto reserva la misma nueva primera activa");
ok((await getStock()).available===0,"agotamiento de B muestra cero, sin stock fantasma de inactiva");
await db`UPDATE locations SET active=false WHERE id=${otherId}`;
const noActive=await getStock();
ok(noActive.response.status===200&&noActive.body.locationId===null&&noActive.available===0,"sin ubicación activa catálogo conserva fichas con disponibilidad cero");
ok((await makeOrder()).body.error==="no_active_location","sin ubicación activa pedido no reserva");
await db`UPDATE locations SET active=true WHERE id=${primaryId}`;
await db`DELETE FROM inventory WHERE location_id=${primaryId} AND variant_id=${variantId}`;
const missingRow=await getStock();
ok(missingRow.response.status===200&&missingRow.available===0&&missingRow.product?.stock===0,"variante sin fila en ubicación seleccionada sigue visible con cero");
ok((await makeOrder()).body.error==="variant_not_available","reserva sin fila de inventario se rechaza");

// Restore the test's original fixture so later CI suites sharing this temporary
// database do not inherit artificial future stock or inactive stores.
await db.begin(async tx=>{
  await tx`DELETE FROM inventory_reservations WHERE order_id IN (SELECT id FROM orders WHERE idempotency_key LIKE 'ci-scope-%')`;
  await tx`DELETE FROM order_status_history WHERE order_id IN (SELECT id FROM orders WHERE idempotency_key LIKE 'ci-scope-%')`;
  await tx`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE idempotency_key LIKE 'ci-scope-%')`;
  await tx`DELETE FROM orders WHERE idempotency_key LIKE 'ci-scope-%'`;
  await tx`DELETE FROM inventory WHERE variant_id=${variantId} AND location_id IN (${otherId},${inactiveId})`;
  await tx`DELETE FROM locations WHERE id IN (${otherId},${inactiveId})`;
  await tx`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${variantId},${primaryId},8,0)`;
});
await db.end();

if (failures) {
  console.error("\nCatalog integration failures:", failures);
  process.exit(1);
}
console.log("\nCatalog integration OK");
