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
  max: 4
});

const apiBase = Bun.env.API_BASE_URL || "http://127.0.0.1:3011";
const centerBase = "http://127.0.0.1:3022";
const serviceKey = Bun.env.INTERNAL_API_TOKEN || "ci-service-token";
let failures = 0;

function ok(condition: unknown, message: string) {
  if (!condition) {
    failures++;
    console.error("FAIL", message);
  } else {
    console.log("ok  ", message);
  }
}

async function jsonApi(path: string, options: RequestInit = {}) {
  const response = await fetch(apiBase + path, options);
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

function setCookieValues(response: Response) {
  const headers: any = response.headers;
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const value = response.headers.get("set-cookie");
  return value ? [value] : [];
}

function cookieHeaderFrom(response: Response) {
  return setCookieValues(response)
    .map((value: string) => value.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

function cookieValue(header: string, name: string) {
  for (const item of header.split(";")) {
    const [key, ...rest] = item.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}

await db.unsafe(
  "TRUNCATE TABLE audit_events, staff_sessions, user_role_assignments, staff_users RESTART IDENTITY CASCADE"
);

const adminSecret = "CC-" + crypto.randomUUID() + "-9z!";
const bootstrap = await jsonApi("/v1/security/bootstrap", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-internal-key": serviceKey
  },
  body: JSON.stringify({
    email: "control-center-ci@example.test",
    displayName: "Control Center CI",
    password: adminSecret
  })
});
ok(bootstrap.response.status === 201, "crea StaffUser para Control Center");

const inquiry = await db`
  INSERT INTO public_inquiries(
    kind, name, contact, message, status, public_token
  )
  VALUES(
    'product_request', 'Cliente Control CI', '5555-1010',
    'Necesito producto de prueba', 'new', ${crypto.randomUUID()}
  )
  RETURNING id`;
const inquiryId = Number(inquiry[0].id);

const purchaseLocation = await db`
  INSERT INTO locations(name,country_code,type,active)
  VALUES(${"Control Center Store " + crypto.randomUUID().slice(0,6)},'HN','store',TRUE)
  RETURNING id`;
const purchaseLocationId = Number(purchaseLocation[0].id);

const purchaseSupplier = await db`
  INSERT INTO suppliers(name,country_code,active)
  VALUES('Proveedor Control Center CI','HN',TRUE)
  RETURNING id`;
const purchaseSupplierId = Number(purchaseSupplier[0].id);

const purchaseProduct = await db`
  INSERT INTO products(name,slug,category,brand,status)
  VALUES(
    'Producto Compra Control CI',
    ${"cc-purchase-" + crypto.randomUUID()},
    'Prueba',
    'MR',
    'active'
  )
  RETURNING id`;
const purchaseProductId = Number(purchaseProduct[0].id);

const purchaseVariant = await db`
  INSERT INTO product_variants(
    product_id,sku,size,color,cost,price,currency,active
  )
  VALUES(
    ${purchaseProductId},
    ${"CC-PUR-" + crypto.randomUUID().slice(0,8)},
    'M','Negro',0,300.00,'HNL',TRUE
  )
  RETURNING id`;
const purchaseVariantId = Number(purchaseVariant[0].id);

const child = Bun.spawn({
  cmd: ["bun", "run", "services/control-center/index.ts"],
  env: {
    ...Bun.env,
    PORT: "3022",
    CATALOG_API_URL: apiBase,
    CONTROL_CENTER_PASSWORD: "",
    CONTROL_CENTER_SESSION_SECRET: ""
  },
  stdout: "pipe",
  stderr: "pipe"
});

try {
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(centerBase + "/ready");
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await Bun.sleep(250);
  }
  ok(ready, "Control Center inicia usando Commerce Core sin contraseña compartida");

  const loginPage = await fetch(centerBase + "/login");
  const loginHtml = await loginPage.text();
  ok(
    loginPage.status === 200 &&
    loginHtml.includes('name="email"') &&
    loginHtml.includes("StaffUser"),
    "pantalla de acceso solicita identidad individual"
  );

  const loginResponse = await fetch(centerBase + "/login", {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      email: "control-center-ci@example.test",
      password: adminSecret
    }).toString()
  });
  const cookies = cookieHeaderFrom(loginResponse);
  const csrf = cookieValue(cookies, "mrcc_csrf");
  ok(loginResponse.status === 303, "login del Control Center autentica contra Catalog API");
  ok(
    cookies.includes("mrstaff=") && Boolean(csrf),
    "Control Center establece sesión StaffUser y CSRF"
  );

  // M11: actual StaffUser vendor review page and stale form on a disabled supplier.
  const vendorDisabledId=Number((await db`INSERT INTO suppliers(name,country_code,active) VALUES('Proveedor inactivo DEMO CC','HN',FALSE) RETURNING id`)[0].id);
  const reviewDisabledId=Number((await db`INSERT INTO products(name,slug,status,owner_supplier_id,review_status)
    VALUES('Ficha inactiva DEMO CC',${"vendor-inactive-cc-"+crypto.randomUUID()},'draft',${vendorDisabledId},'SUBMITTED') RETURNING id`)[0].id);
  const reviewActiveId=Number((await db`INSERT INTO products(name,slug,status,owner_supplier_id,review_status)
    VALUES('Ficha activa DEMO CC',${"vendor-active-cc-"+crypto.randomUUID()},'draft',${purchaseSupplierId},'SUBMITTED') RETURNING id`)[0].id);
  const reviewHtml=await (await fetch(centerBase+"/vendor-review",{headers:{cookie:cookies}})).text();
  ok(reviewHtml.includes("Proveedor inactivo. No se puede publicar la ficha.")&&!reviewHtml.includes(`/vendor-review/${reviewDisabledId}/approve`)&&reviewHtml.includes(`/vendor-review/${reviewDisabledId}/reject`),"Control Center informa proveedor inactivo, bloquea aprobación y permite rechazo");
  ok(reviewHtml.includes(`/vendor-review/${reviewActiveId}/approve`),"Control Center permite revisar proveedor activo");
  const staleApproval=await fetch(centerBase+`/vendor-review/${reviewDisabledId}/approve`,{method:"POST",redirect:"manual",headers:{cookie:cookies},body:new URLSearchParams({csrf,commercialModel:"curated",defaultCondition:"new"})});
  ok(staleApproval.status===303&&staleApproval.headers.get("location")?.includes("n=supplier_inactive"),"formulario anterior no publica proveedor ahora inactivo y muestra motivo");
  const blockedReview=await db`SELECT status,review_status FROM products WHERE id=${reviewDisabledId}`;
  ok(blockedReview[0]?.status==="draft"&&blockedReview[0]?.review_status==="SUBMITTED","intento desde Control Center conserva ficha pendiente");
  await db`DELETE FROM products WHERE id IN (${reviewDisabledId},${reviewActiveId})`;
  await db`DELETE FROM suppliers WHERE id=${vendorDisabledId}`;

  // M12 physical count: actual staff/BFF form, without granting global catalog/procurement.
  const countVariantId=Number((await db`INSERT INTO product_variants(product_id,sku,size,color,cost,price,currency,active)
    VALUES(${purchaseProductId},${"COUNT-DEMO-"+crypto.randomUUID()},'S','Azul',0,30,'HNL',TRUE) RETURNING id`)[0].id);
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${countVariantId},${purchaseLocationId},3,1)`;
  const otherCountLocation=Number((await db`INSERT INTO locations(name,country_code,type,active) VALUES('DEMO otra sucursal','HN','store',TRUE) RETURNING id`)[0].id);
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${countVariantId},${otherCountLocation},40,0)`;
  const countEmail="m12-count-"+crypto.randomUUID()+"@example.test", countPassword="M12-"+crypto.randomUUID()+"-9Z!";
  const countUser=Number((await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status,email_verified_at)
    VALUES(${countEmail},'DEMO Inventory Operator',${await Bun.password.hash(countPassword,{algorithm:"argon2id"})},'ACTIVE',NOW()) RETURNING id`)[0].id);
  await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type,scope_location_id)
    SELECT ${countUser},id,'LOCATION',${purchaseLocationId} FROM roles WHERE code='INVENTORY_OPERATOR'`;
  const countLogin=await fetch(centerBase+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email:countEmail,password:countPassword})});
  const countCookies=cookieHeaderFrom(countLogin),countCsrf=cookieValue(countCookies,"mrcc_csrf");
  const countPage="/inventory-adjustments?locationId="+purchaseLocationId+"&variantId="+countVariantId;
  const countHtml=await (await fetch(centerBase+countPage,{headers:{cookie:countCookies}})).text();
  ok(countLogin.status===303&&countHtml.includes("Físico registrado: <strong>3</strong> · Reservado: 1 · Disponible: 2"),"operadora acotada abre conteo exacto en Control Center");
  ok(!countHtml.includes("DEMO otra sucursal"),"selector no muestra sucursal ajena");
  const wrongCount=await (await fetch(centerBase+"/inventory-adjustments?locationId="+otherCountLocation+"&variantId="+countVariantId,{headers:{cookie:countCookies}})).text();
  ok(wrongCount.includes("Ubicación no autorizada")&&!wrongCount.includes("Físico registrado:"),"ubicación ajena no cae silenciosamente en otra");
  const countKey=countHtml.match(/name="key" value="([0-9a-f-]{36})"/)?.[1]||"";
  const countBody=new URLSearchParams({csrf:countCsrf,locationId:String(purchaseLocationId),variantId:String(countVariantId),expectedQuantity:"3",countedQuantity:"2",note:"DEMO conteo",key:countKey,confirmed:"yes"});
  const countSubmit=()=>fetch(centerBase+"/inventory-adjustments/count",{method:"POST",redirect:"manual",headers:{cookie:countCookies},body:countBody});
  const countResults=await Promise.all([countSubmit(),countSubmit()]);
  ok(countResults.every(r=>r.status===303&&r.headers.get("location")?.includes("n=created")),"formulario conteo reintenta mismo borrador");
  const countList=await (await fetch(centerBase+countPage,{headers:{cookie:countCookies}})).text();
  ok(countList.includes("Físico esperado 3 · Físico contado 2 · Diferencia -1")&&!countList.includes(">Aplicar al Kardex<"),"operadora ve diferencia sin permiso de aplicar");
  const countRows=await db`SELECT r.id FROM inventory_adjustment_requests r JOIN inventory_adjustment_lines l ON l.adjustment_request_id=r.id WHERE l.variant_id=${countVariantId}`;
  ok(countRows.length===1&&Number((await db`SELECT quantity FROM inventory WHERE variant_id=${countVariantId} AND location_id=${purchaseLocationId}`)[0].quantity)===3,"borrador único sin movimiento físico");
  const countRequestId=Number(countRows[0]?.id);
  const ccCountAction=(verb:string,cookie:string,token:string)=>fetch(centerBase+"/inventory-adjustments/"+countRequestId+"/"+verb,{method:"POST",redirect:"manual",headers:{cookie},body:new URLSearchParams({csrf:token,locationId:String(purchaseLocationId)})});
  ok((await ccCountAction("submit",countCookies,countCsrf)).headers.get("location")?.includes("n=submitted"),"operadora envía solicitud desde el panel");
  ok((await ccCountAction("approve",cookies,csrf)).headers.get("location")?.includes("n=approved"),"otro usuario aprueba en el panel");
  ok((await ccCountAction("post",cookies,csrf)).headers.get("location")?.includes("n=posted"),"supervisor aplica ajuste desde el panel");
  const physical=(await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${countVariantId} AND location_id=${purchaseLocationId}`)[0];
  ok(Number(physical.quantity)===2&&Number(physical.reserved)===1,"cantidad exacta y reserva intacta tras aplicar desde panel");

  const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8xUAAAAASUVORK5CYII="),c=>c.charCodeAt(0));
  const catalog = await fetch(centerBase + "/catalog", {headers:{cookie:cookies}});
  const catalogHtml = await catalog.text();
  ok(catalog.status === 200 && catalogHtml.includes('type="file" name="photo"') &&
     catalogHtml.includes('enctype="multipart/form-data"'), "catálogo ofrece selector de fotos nativo");

  const productName = "Foto catálogo CI " + crypto.randomUUID().slice(0,8);
  const photoForm = new FormData();
  for (const [key,value] of Object.entries({
    csrf,name:productName,category:"Pruebas",commercialModel:"third_party",defaultCondition:"new",
    status:"draft",sku:"PHOTO-"+crypto.randomUUID(),price:"550",stock:"0"
  })) photoForm.set(key,value);
  photoForm.set("photo",new Blob([png],{type:"image/png"}),"producto.png");
  const submitPhoto = async()=>fetch(centerBase+"/catalog/products",{
    method:"POST",headers:{cookie:cookies},body:photoForm,redirect:"manual"
  });
  photoForm.set("photo",new Blob(["No es una imagen."],{type:"image/png"}),"falsa.png");
  const rejectedPhoto = await submitPhoto();
  ok(rejectedPhoto.headers.get("location")==="/catalog?n=photo","rechaza archivo que no es imagen");
  photoForm.set("photo",new Blob([png],{type:"image/png"}),"producto.png");
  const createdPhoto = await submitPhoto();
  ok(createdPhoto.headers.get("location")==="/catalog?n=created","crea borrador con foto desde Control Center");
  const listing=await fetch(centerBase+"/catalog",{headers:{cookie:cookies}});
  const listingText=await listing.text();
  const key=listingText.match(/src="\/catalog\/photo\/([0-9a-f-]+)"/)?.[1]||"";
  ok(Boolean(key),"la ficha incluye vista previa privada");
  const adminPhoto=await fetch(centerBase+"/catalog/photo/"+key,{headers:{cookie:cookies}});
  ok(adminPhoto.ok&&adminPhoto.headers.get("content-type")==="image/png"&&
     Buffer.from(await adminPhoto.arrayBuffer()).equals(Buffer.from(png)),"vista privada recupera los bytes de la foto");
  const photoPath="/v1/catalog-photos/"+key;
  ok((await fetch(apiBase+photoPath)).status===404,"la foto de borrador no sale al público");
  const hiddenProducts=await jsonApi("/v1/products");
  ok(Array.isArray(hiddenProducts.body.data)&&!hiddenProducts.body.data.some((x:any)=>x.name===productName),
     "el listado público sin filtro oculta el borrador");
  const {body:privateCatalog}=await jsonApi("/v1/internal/catalog",{headers:{cookie:cookies}});
  const photoProduct=privateCatalog.data?.find((x:any)=>x.name===productName);
  const id=Number(photoProduct?.id||0);
  const extraForm=new FormData();
  extraForm.set("csrf",csrf);
  extraForm.set("photo",new Blob([png],{type:"image/png"}),"segunda.png");
  const added=await fetch(centerBase+"/catalog/products/"+id+"/images",{
    method:"POST",headers:{cookie:cookies},body:extraForm,redirect:"manual"
  });
  ok(added.headers.get("location")==="/catalog?n=image","agrega otra foto a una ficha existente");
  const publish=await fetch(centerBase+"/catalog/products/"+id+"/status",{
    method:"POST",headers:{cookie:cookies},body:new URLSearchParams({csrf,status:"active"}),redirect:"manual"
  });
  ok(publish.headers.get("location")==="/catalog?n=updated","publica producto desde Control Center");
  const publicProducts=await jsonApi("/v1/products?status=active");
  const publishedPhoto=publicProducts.body.data?.find((x:any)=>x.name===productName);
  ok(publishedPhoto?.images?.length===2&&publishedPhoto.images[0].url==="/api"+photoPath,
     "listado muestra ambas fotos cuando se publica");
  const publicPhoto=await fetch(apiBase+photoPath);
  ok(publicPhoto.ok&&publicPhoto.headers.get("content-type")==="image/png","foto publicada disponible al público");
  await fetch(centerBase+"/catalog/products/"+id+"/status",{
    method:"POST",headers:{cookie:cookies},body:new URLSearchParams({csrf,status:"draft"}),redirect:"manual"
  });
  ok((await fetch(apiBase+photoPath)).status===404,"al retirar publicación la foto vuelve a estar oculta");

  const dashboard = await fetch(centerBase + "/", {
    headers: { cookie: cookies }
  });
  const dashboardHtml = await dashboard.text();
  ok(
    dashboard.status === 200 &&
    dashboardHtml.includes("Control Center CI") &&
    dashboardHtml.includes("Cliente Control CI"),
    "dashboard consume datos autorizados del Commerce Core"
  );

  const purchasesPage = await fetch(centerBase + "/purchases", {
    headers: { cookie: cookies }
  });
  const purchasesHtml = await purchasesPage.text();
  ok(
    purchasesPage.status === 200 &&
    purchasesHtml.includes("Registrar compra de mercadería") &&
    purchasesHtml.includes("Proveedor Control Center CI") &&
    purchasesHtml.includes("Producto Compra Control CI"),
    "Compras muestra formulario con proveedor, ubicación y variante"
  );

  const createPurchase = await fetch(centerBase + "/purchases", {
    method: "POST",
    redirect: "manual",
    headers: {
      cookie: cookies,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      csrf,
      supplierId: String(purchaseSupplierId),
      destinationLocationId: String(purchaseLocationId),
      variantId: String(purchaseVariantId),
      quantityOrdered: "3",
      unitCost: "125.50",
      supplierSku: "SUP-CC-001",
      originCountryCode: "HN",
      supplierReference: "CC-PO-INTEGRATION",
      shippingEstimate: "10",
      taxEstimate: "5",
      otherCosts: "2.50"
    }).toString()
  });
  ok(createPurchase.status === 303, "Control Center crea orden de compra");

  const poRows = await db`
    SELECT id,status,subtotal_minor,grand_total_minor
    FROM purchase_orders
    WHERE supplier_reference='CC-PO-INTEGRATION'
    ORDER BY id DESC
    LIMIT 1`;
  const purchaseOrderId = Number(poRows[0]?.id);
  ok(
    purchaseOrderId > 0 &&
    poRows[0]?.status === "DRAFT" &&
    Number(poRows[0]?.subtotal_minor) === 37650 &&
    Number(poRows[0]?.grand_total_minor) === 39400,
    "orden creada desde UI conserva cálculo server-side"
  );

  const approvePurchase = await fetch(
    centerBase + "/purchases/" + purchaseOrderId + "/approve",
    {
      method: "POST",
      redirect: "manual",
      headers: {
        cookie: cookies,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ csrf }).toString()
    }
  );
  ok(approvePurchase.status === 303, "Control Center aprueba orden de compra");

  const orderPurchase = await fetch(
    centerBase + "/purchases/" + purchaseOrderId + "/order",
    {
      method: "POST",
      redirect: "manual",
      headers: {
        cookie: cookies,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ csrf }).toString()
    }
  );
  ok(orderPurchase.status === 303, "Control Center marca compra como ordenada");

  const orderedPage = await fetch(centerBase + "/purchases", {
    headers: { cookie: cookies }
  });
  const orderedHtml = await orderedPage.text();
  ok(
    orderedPage.status === 200 &&
    orderedHtml.includes("Recibir mercadería") &&
    orderedHtml.includes("Producto Compra Control CI"),
    "orden ORDERED habilita recepción de mercadería"
  );

  const poItemRows = await db`
    SELECT id
    FROM purchase_order_items
    WHERE purchase_order_id=${purchaseOrderId}
    LIMIT 1`;
  const purchaseOrderItemId = Number(poItemRows[0]?.id);

  const receivePurchase = await fetch(
    centerBase + "/purchases/" + purchaseOrderId + "/receive",
    {
      method: "POST",
      redirect: "manual",
      headers: {
        cookie: cookies,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        csrf,
        supplierDeliveryReference: "CC-DELIVERY-1",
        ["qty_" + purchaseOrderItemId]: "3"
      }).toString()
    }
  );
  ok(receivePurchase.status === 303, "Control Center registra recepción");

  const receivedPo = await db`
    SELECT status
    FROM purchase_orders
    WHERE id=${purchaseOrderId}`;
  const receivedInventory = await db`
    SELECT quantity,reserved
    FROM inventory
    WHERE variant_id=${purchaseVariantId}
      AND location_id=${purchaseLocationId}`;
  ok(
    receivedPo[0]?.status === "RECEIVED" &&
    Number(receivedInventory[0]?.quantity) === 3 &&
    Number(receivedInventory[0]?.reserved) === 0,
    "recepción desde UI suma inventario y completa la orden"
  );

  const invalidUpdate = await fetch(centerBase + "/inquiries/" + inquiryId + "/update", {
    method: "POST",
    redirect: "manual",
    headers: {
      cookie: cookies,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      csrf: "invalid",
      status: "reviewing",
      priority: "2"
    }).toString()
  });
  ok(invalidUpdate.status === 403, "BFF rechaza formulario con CSRF inválido");

  const update = await fetch(centerBase + "/inquiries/" + inquiryId + "/update", {
    method: "POST",
    redirect: "manual",
    headers: {
      cookie: cookies,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      csrf,
      status: "qualified",
      priority: "2",
      assigned_to: "Equipo CI",
      internal_notes: "Validado por integración"
    }).toString()
  });
  ok(update.status === 303, "mutación autorizada se procesa por API");

  const updated = await db`
    SELECT status, priority, assigned_to, internal_notes
    FROM public_inquiries
    WHERE id = ${inquiryId}`;
  ok(
    updated[0]?.status === "qualified" &&
    Number(updated[0]?.priority) === 2 &&
    updated[0]?.assigned_to === "Equipo CI",
    "API persiste campos operativos del Control Center"
  );

  const opportunity = await fetch(
    centerBase + "/inquiries/" + inquiryId + "/opportunity",
    {
      method: "POST",
      redirect: "manual",
      headers: {
        cookie: cookies,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ csrf }).toString()
    }
  );
  ok(opportunity.status === 303, "StaffUser puede crear oportunidad con permiso");

  const opportunityRows = await db`
    SELECT inquiry_id, owner, status
    FROM sourcing_opportunities
    WHERE inquiry_id = ${inquiryId}`;
  ok(
    opportunityRows.length === 1 &&
    String(opportunityRows[0].owner).startsWith("staff:"),
    "oportunidad registra actor StaffUser"
  );

  const auditRows = await db`
    SELECT actor_type, actor_user_id, action
    FROM audit_events
    WHERE action IN ('inquiry.updated','inquiry.opportunity_created')
    ORDER BY id`;
  ok(
    auditRows.length >= 2 &&
    auditRows.every((row: any) => row.actor_type === "USER"),
    "acciones del panel quedan auditadas como usuario humano"
  );

  // M09: a customer request reaches the actual staff UI, and physical/financial stages remain separate.
  const returnToken=crypto.randomUUID();
  const [retOrder]=await db`
    INSERT INTO orders(order_number,public_token,channel,status,currency,subtotal_minor,discount_total_minor,tax_total_minor,shipping_total_minor,grand_total_minor,location_id,idempotency_key,idempotency_hash)
    VALUES(${"MR-RETURN-DEMO-"+crypto.randomUUID()},${returnToken},'WEB','COMPLETED','HNL',60000,0,0,0,60000,${purchaseLocationId},${crypto.randomUUID()},${crypto.randomUUID()}) RETURNING id`;
  const [retItem]=await db`
    INSERT INTO order_items(order_id,variant_id,sku_snapshot,product_name_snapshot,variant_snapshot,quantity,unit_price_minor,currency,line_total_minor)
    VALUES(${retOrder.id},${purchaseVariantId},'RETURN-DEMO','Prenda DEMO posventa','{}'::jsonb,2,30000,'HNL',60000) RETURNING id`;
  const publicReturn=await jsonApi("/v1/orders/"+retOrder.id+"/returns",{method:"POST",headers:{"content-type":"application/json","idempotency-key":crypto.randomUUID()},body:JSON.stringify({orderToken:returnToken,items:[{orderItemId:Number(retItem.id),quantity:2}],reasonCode:"FIT",reasonNote:"DEMO <img src=x>",requestedResolution:"REFUND"})});
  ok(publicReturn.response.status===201,"solicitud pública creada para control center");
  const rId=publicReturn.body.returnCase.id,detail="/returns/"+rId;
  const getDetail=async()=>await (await fetch(centerBase+detail,{headers:{cookie:cookies}})).text();
  const queueHtml=await (await fetch(centerBase+"/returns",{headers:{cookie:cookies}})).text();
  ok(queueHtml.includes(publicReturn.body.returnCase.returnNumber)&&queueHtml.includes(detail),"cola incluye solicitud pública y enlace exacto");
  const firstDetail=await getDetail();
  ok(firstDetail.includes("Prenda DEMO posventa")&&firstDetail.includes("DEMO &lt;img src=x&gt;")&&!firstDetail.includes("DEMO <img src=x>")&&firstDetail.includes("Aprobar solicitud"),"detalle muestra prenda y motivo escapado antes de aprobar");
  const postAction=async(action:string,fields:Record<string,string>)=>fetch(centerBase+detail+"/"+action,{method:"POST",headers:{cookie:cookies},body:new URLSearchParams({csrf,...fields}),redirect:"manual"});
  const [beforeReturnStock]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${purchaseVariantId} AND location_id=${purchaseLocationId}`;
  const missingApprove=await postAction("approve",{});
  ok(missingApprove.headers.get("location")?.includes("n=error"),"no aprueba sin confirmación explícita");
  const approveReturn=await postAction("approve",{confirmed:"yes"});
  ok(approveReturn.headers.get("location")?.includes("n=action")&&(await getDetail()).includes("Registrar recepción completa"),"aprueba y habilita recepción física");
  const receiveReturn=await postAction("receive",{confirmed:"yes"});
  ok(receiveReturn.headers.get("location")?.includes("n=action")&&(await getDetail()).includes("Registrar inspección"),"registra recepción y habilita inspección");
  const [returnLine]=await db`SELECT id FROM return_items WHERE return_case_id=${rId}`;
  const fields={confirmed:"yes",["disp_"+returnLine.id+"_RESTOCK"]:"1",["disp_"+returnLine.id+"_DAMAGED"]:"0",["disp_"+returnLine.id+"_QUARANTINE"]:"1",["disp_"+returnLine.id+"_RETURN_TO_SUPPLIER"]:"0"};
  const badInspect=await postAction("inspect",{...fields,["disp_"+returnLine.id+"_QUARANTINE"]:"0"});
  ok(badInspect.headers.get("location")?.includes("n=error"),"inspección rechaza suma distinta de unidades recibidas");
  const inspect=await postAction("inspect",fields);
  ok(inspect.headers.get("location")?.includes("n=action"),"inspección registra disposición explícita");
  const [stockAfter]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${purchaseVariantId} AND location_id=${purchaseLocationId}`;
  ok(stockAfter.quantity===beforeReturnStock.quantity+1&&stockAfter.reserved===beforeReturnStock.reserved,"solo repone la unidad apta para venta");
  const retryInspect=await postAction("inspect",fields);
  const [stockRetried]=await db`SELECT quantity FROM inventory WHERE variant_id=${purchaseVariantId} AND location_id=${purchaseLocationId}`;
  ok(retryInspect.headers.get("location")?.includes("n=action")&&stockRetried.quantity===stockAfter.quantity,"reintento inspección no duplica reposición");
  const closeReturn=await postAction("complete",{confirmed:"yes"});
  ok(closeReturn.headers.get("location")?.includes("n=action"),"control center completa gestión física");
  const history=await jsonApi("/v1/orders/"+retOrder.id+"/returns?token="+returnToken);
  ok(history.body.returns?.[0]?.status==="COMPLETED"&&history.body.returns?.[0]?.resolutionStatus==="PENDING_HANDOFF","cliente ve cierre físico y resolución económica pendiente");
  // M09-M03 cash return: actual checkout, pickup, receipt and reconciliation, no provider disbursement.
  const [cashProduct]=await db`INSERT INTO products(name,slug,category,brand,status,default_condition) VALUES('Jean DEMO efectivo',${"demo-cash-"+crypto.randomUUID()},'Pantalones','DEMO','active','second_hand') RETURNING id`;
  const [cashVariant]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${cashProduct.id},${"DEMO-CASH-"+crypto.randomUUID()},'10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${cashVariant.id},${purchaseLocationId},2,0)`;
  const publicPost=async(path:string,body:any)=>jsonApi(path,{method:"POST",headers:{"content-type":"application/json","idempotency-key":crypto.randomUUID()},body:JSON.stringify(body)});
  const adminPost=async(path:string,body:any,method="POST")=>jsonApi(path,{method,headers:{"content-type":"application/json","idempotency-key":crypto.randomUUID(),"x-internal-key":serviceKey},body:JSON.stringify(body)});
  const cashOrder=(await publicPost("/v1/orders",{locationId:purchaseLocationId,channel:"WEB",customer:{name:"DEMO",phone:"5555-3333"},items:[{variantId:Number(cashVariant.id),quantity:2}]})).body.order;
  const cashFul=(await publicPost("/v1/fulfillments",{orderId:cashOrder.id,orderToken:cashOrder.token,type:"STORE_PICKUP"})).body.fulfillment;
  const cashCheckout=(await publicPost("/v1/checkouts",{orderId:cashOrder.id,orderToken:cashOrder.token,paymentMethod:"CASH"})).body.checkout;
  ok(cashCheckout.amountMinor===6000&&cashCheckout.payment.status==="PENDING","pedido real de prueba L60: cobro pendiente");
  for(const status of ["PREPARING","READY"]){
    const step=await adminPost("/v1/internal/fulfillments/"+cashFul.id+"/status",{status},"PATCH");
    ok(step.response.status===200,"retiro DEMO "+status);
  }
  ok((await adminPost("/v1/internal/fulfillments/"+cashFul.id+"/status",{status:"DELIVERED"},"PATCH")).response.status===409,"retiro sin cobro bloqueado");
  ok((await adminPost("/v1/internal/payments/"+cashCheckout.payment.id+"/status",{status:"PAID",reason:"cash test"},"PATCH")).response.status===200,"cobro L60 confirmado");
  ok((await adminPost("/v1/internal/fulfillments/"+cashFul.id+"/status",{status:"DELIVERED"},"PATCH")).response.status===200,"retiro DEMO DELIVERED");
  // Fault injection in disposable fixture: emulate legacy delivered order with
  // unresolved payment. New production API cannot create this state.
  await db`UPDATE payments SET status='PENDING' WHERE id=${cashCheckout.payment.id}`;
  const cashReturn=async(disposition:string)=>{
    const made=await publicPost("/v1/orders/"+cashOrder.id+"/returns",{orderToken:cashOrder.token,requestedResolution:"REFUND",reasonCode:"FIT",items:[{orderItemId:cashOrder.items[0].id,quantity:1}]});
    ok(made.response.status===201,"solicitud de una unidad");
    const id=made.body.returnCase.id;
    const d="/v1/internal/returns/"+id;
    for(const [step,body] of [["approve",{}],["receive",{locationId:purchaseLocationId}]] as const)ok((await adminPost(d+"/"+step,body)).response.ok,"devolución "+step);
    const line=(await jsonApi(d,{headers:{"x-internal-key":serviceKey}})).body.returnCase.items[0];
    ok((await adminPost(d+"/inspect",{items:[{returnItemId:line.id,dispositions:[{disposition,quantity:1}]}]})).response.status===201,"inspección "+disposition);
    ok((await adminPost(d+"/complete",{})).response.status===200,"cierre físico separado de efectivo");
    return id;
  };
  const firstCashReturn=await cashReturn("RESTOCK");
  const fPath="/v1/internal/returns/"+firstCashReturn+"/cash-receipt",fUi="/returns/"+firstCashReturn;
  const staffRead=async(path:string)=>jsonApi(path,{headers:{cookie:cookies}});
  const directStaff=async(path:string,body:any,key:string)=>jsonApi(path,{method:"POST",headers:{cookie:cookies,"content-type":"application/json","x-csrf-token":csrf,"idempotency-key":key},body:JSON.stringify(body)});
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Tegucigalpa",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const ref="DEMO-RC-"+crypto.randomUUID(),ev={amountMinor:3000,receiptReference:ref,disbursedOn:today,disbursed:true};
  const unpaid=await staffRead(fPath);
  ok(!unpaid.body.eligible&&unpaid.body.reason==="payment_not_paid","no se presenta reembolso de efectivo no cobrado");
  ok((await directStaff(fPath,ev,"demo-unpaid-key")).response.status===409,"no permite constancia antes del pago");
  ok((await adminPost(fPath,ev)).response.status===403,"credencial de servicio no puede registrar efectivo");
  // Restore the previously confirmed fixture state without generating a second
  // payment confirmation. The refund still uses the historical L30 price.
  await db`UPDATE payments SET status='PAID' WHERE id=${cashCheckout.payment.id}`;
  await db`UPDATE product_variants SET price=80 WHERE id=${cashVariant.id}`;
  const quote=await staffRead(fPath);
  ok(quote.body.eligible&&quote.body.quote.amountMinor===3000&&quote.body.quote.collectedMinor===6000,"importe histórico L30, nunca precio actual L80");
  ok((await directStaff(fPath,{...ev,amountMinor:3100},"demo-bad-amount")).response.status===409,"importe alterado rechazado");
  ok((await directStaff(fPath,{...ev,disbursedOn:"2099-01-01"},"demo-future-date")).response.status===400,"fecha futura rechazada");
  const cashHtml=await (await fetch(centerBase+fUi,{headers:{cookie:cookies}})).text();
  ok(cashHtml.includes("Registrar constancia de reembolso")&&cashHtml.includes("L 30.00"),"Control Center muestra importe y confirmación explícita");
  const postReceipt=async(id:number,values:Record<string,string>)=>fetch(centerBase+"/returns/"+id+"/cash-receipt",{method:"POST",headers:{cookie:cookies},body:new URLSearchParams({csrf,...values}),redirect:"manual"});
  const form={confirmed:"yes",amountMinor:"3000",receiptReference:ref,disbursedOn:today};
  ok((await postReceipt(firstCashReturn,{...form,confirmed:"no"})).headers.get("location")?.includes("n=error"),"sin confirmación de desembolso no registra");
  const [stockBeforeCash]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${cashVariant.id} AND location_id=${purchaseLocationId}`;
  const retries=await Promise.all([postReceipt(firstCashReturn,form),postReceipt(firstCashReturn,form)]);
  ok(retries.every(r=>r.headers.get("location")?.includes("n=action")),"doble envío devuelve la misma constancia");
  const [oneReceipt]=await db`SELECT count(*)::int n,sum(amount_minor)::int amount FROM return_cash_receipts WHERE payment_id=${cashCheckout.payment.id}`;
  const [partialPayment]=await db`SELECT status,amount_minor FROM payments WHERE id=${cashCheckout.payment.id}`;
  const [stockAfterCash]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${cashVariant.id} AND location_id=${purchaseLocationId}`;
  ok(oneReceipt.n===1&&oneReceipt.amount===3000&&partialPayment.status==="PARTIALLY_REFUNDED"&&Number(partialPayment.amount_minor)===6000,"una constancia de L30 y cobro original L60 intacto");
  ok(JSON.stringify(stockBeforeCash)===JSON.stringify(stockAfterCash),"el registro financiero nunca mueve stock");
  const partialSummary=await staffRead(fPath);
  ok(partialSummary.body.paymentSummary?.retainedMinor===3000&&partialSummary.body.paymentSummary?.refundedMinor===3000,"resumen financiero: efectivo neto L30, no margen");
  ok((await postReceipt(firstCashReturn,{...form,amountMinor:"2900"})).headers.get("location")?.includes("n=error"),"reintento con importe distinto rechazado");
  const customerHistory=await jsonApi("/v1/orders/"+cashOrder.id+"/returns?token="+cashOrder.token);
  const firstHistory=customerHistory.body.returns.find((c:any)=>c.id===firstCashReturn);
  ok(firstHistory.resolutionStatus==="RESOLVED"&&firstHistory.cashReceipt.amountMinor===3000&&firstHistory.cashReceipt.method==="CASH"&&firstHistory.cashReceipt.items[0].amountMinor===3000&&!JSON.stringify(firstHistory).includes(ref.toUpperCase()),"cliente ve importe por artículo y método sin comprobante interno");
  const secondCashReturn=await cashReturn("DAMAGED");
  ok((await postReceipt(secondCashReturn,form)).headers.get("location")?.includes("n=error"),"referencia de recibo duplicada no se acepta en otra devolución");
  ok((await postReceipt(secondCashReturn,{...form,receiptReference:"DEMO-RC-"+crypto.randomUUID()})).headers.get("location")?.includes("n=action"),"segundo desembolso distinto devuelve saldo restante");
  const [fullPayment]=await db`SELECT status,amount_minor FROM payments WHERE id=${cashCheckout.payment.id}`;
  const [finalCashStock]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${cashVariant.id} AND location_id=${purchaseLocationId}`;
  const [fullReceipts]=await db`SELECT count(*)::int n,sum(amount_minor)::int amount FROM return_cash_receipts WHERE payment_id=${cashCheckout.payment.id}`;
  ok(fullPayment.status==="REFUNDED"&&Number(fullPayment.amount_minor)===6000&&fullReceipts.n===2&&fullReceipts.amount===6000,"reembolso acumulado L60 exacto; pago histórico intacto");
  ok(Number(finalCashStock.quantity)===1&&Number(finalCashStock.reserved)===0,"prenda dañada no se reincorpora aunque se reembolse");
  const fullSummary=await staffRead(fPath);
  ok(fullSummary.body.paymentSummary?.retainedMinor===0&&fullSummary.body.paymentSummary?.refundedMinor===6000,"saldo neto final cero calculado del ledger");
  const [auditCash]=await db`SELECT count(*)::int n FROM audit_events WHERE action='return.cash_receipt_recorded'`;
  ok(auditCash.n===2,"dos registros financieros con auditoría de operador");
  // M09 exchange: the physical case is not a replacement order or a refund.
  const [exchangeProduct]=await db`INSERT INTO products(name,slug,category,brand,status,default_condition) VALUES('Prenda DEMO cambio',${"demo-exchange-"+crypto.randomUUID()},'Pantalones','DEMO','active','second_hand') RETURNING id`;
  const [exchangeVariant]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${exchangeProduct.id},${"DEMO-EXCHANGE-"+crypto.randomUUID()},'10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${exchangeVariant.id},${purchaseLocationId},2,0)`;
  const xo=(await publicPost("/v1/orders",{locationId:purchaseLocationId,channel:"WEB",customer:{name:"DEMO",phone:"0000-0000"},items:[{variantId:Number(exchangeVariant.id),quantity:2}]})).body.order;
  const xf=(await publicPost("/v1/fulfillments",{orderId:xo.id,orderToken:xo.token,type:"STORE_PICKUP"})).body.fulfillment;
  const xc=(await publicPost("/v1/checkouts",{orderId:xo.id,orderToken:xo.token,paymentMethod:"CASH"})).body.checkout;
  for(const status of ["PREPARING","READY"])ok((await adminPost("/v1/internal/fulfillments/"+xf.id+"/status",{status},"PATCH")).response.ok,"retiro cambio DEMO "+status);
  ok((await adminPost("/v1/internal/payments/"+xc.payment.id+"/status",{status:"PAID",reason:"DEMO exchange"},"PATCH")).response.ok,"cobro L60 cambio DEMO");
  ok((await adminPost("/v1/internal/fulfillments/"+xf.id+"/status",{status:"DELIVERED"},"PATCH")).response.ok,"retiro cambio DEMO DELIVERED");
  const snapshot=async()=> (await db`SELECT (SELECT count(*)::int FROM orders) AS orders,(SELECT count(*)::int FROM inventory_reservations) AS reservations,(SELECT count(*)::int FROM payments) AS payments,(SELECT count(*)::int FROM return_cash_receipts) AS receipts`)[0];
  const beforeExchange=await snapshot();
  const madeExchange=await publicPost("/v1/orders/"+xo.id+"/returns",{orderToken:xo.token,requestedResolution:"EXCHANGE",reasonCode:"FIT",items:[{orderItemId:xo.items[0].id,quantity:1}]});
  ok(madeExchange.response.status===201,"cliente solicita cambio exacto");
  const xi=madeExchange.body.returnCase.id,xpath="/returns/"+xi;
  const exchangeHtml=async()=>await (await fetch(centerBase+xpath,{headers:{cookie:cookies}})).text();
  const firstExchange=await exchangeHtml();
  ok(firstExchange.includes("Cambio solicitado · disponibilidad por confirmar")&&firstExchange.includes("Estado del cambio")&&!firstExchange.includes("Registrar constancia de reembolso"),"panel distingue disponibilidad pendiente de reembolso");
  const qExchange=await (await fetch(centerBase+"/returns",{headers:{cookie:cookies}})).text();
  ok(qExchange.includes(madeExchange.body.returnCase.returnNumber)&&qExchange.includes("Cambio solicitado · disponibilidad por confirmar"),"cola muestra petición de cambio");
  const xpost=(action:string,fields:Record<string,string>)=>fetch(centerBase+xpath+"/"+action,{method:"POST",headers:{cookie:cookies},body:new URLSearchParams({csrf,...fields}),redirect:"manual"});
  for(const action of ["approve","receive"])ok((await xpost(action,{confirmed:"yes"})).headers.get("location")?.includes("n=action"),"cambio "+action);
  const [xiLine]=await db`SELECT id FROM return_items WHERE return_case_id=${xi}`;
  ok((await xpost("inspect",{confirmed:"yes",["disp_"+xiLine.id+"_RESTOCK"]:"0",["disp_"+xiLine.id+"_DAMAGED"]:"0",["disp_"+xiLine.id+"_QUARANTINE"]:"1",["disp_"+xiLine.id+"_RETURN_TO_SUPPLIER"]:"0"})).headers.get("location")?.includes("n=action"),"cambio cuarentena no repone");
  ok((await xpost("complete",{confirmed:"yes"})).headers.get("location")?.includes("n=action"),"gestión física cambio completa");
  const endExchange=await exchangeHtml();
  ok(endExchange.includes("Gestión física finalizada")&&endExchange.includes("Cambio solicitado · disponibilidad por confirmar")&&!endExchange.includes("Registrar constancia de reembolso"),"cierre físico mantiene cambio pendiente");
  const exchangeHistory=await jsonApi("/v1/orders/"+xo.id+"/returns?token="+xo.token);
  const xCase=exchangeHistory.body.returns.find((x:any)=>x.id===xi);
  ok(xCase.status==="COMPLETED"&&xCase.requestedResolution==="EXCHANGE"&&xCase.resolutionStatus==="PENDING_HANDOFF"&&!xCase.cashReceipt,"cliente conserva cambio pendiente sin reintegro");
  ok(JSON.stringify(beforeExchange)===JSON.stringify(await snapshot()),"cambio no crea pedido, reserva, pago ni constancia");
  const exchangePayment=(await db`SELECT status,amount_minor FROM payments WHERE id=${xc.payment.id}`)[0];
  const exchangeStock=(await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${exchangeVariant.id} AND location_id=${purchaseLocationId}`)[0];
  ok(exchangePayment.status==="PAID"&&Number(exchangePayment.amount_minor)===6000&&Number(exchangeStock.quantity)===0&&Number(exchangeStock.reserved)===0,"cobro original y stock sin sustituto preservados");
  ok((await directStaff("/v1/internal/returns/"+xi+"/cash-receipt",ev,"demo-exchange-cash-refusal")).response.status===409,"cambio no se convierte a reembolso automáticamente");
  const logout = await fetch(centerBase + "/logout", {
    method: "POST",
    redirect: "manual",
    headers: {
      cookie: cookies,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({ csrf }).toString()
  });
  ok(logout.status === 303, "logout revoca sesión mediante Commerce Core");

  const afterLogout = await fetch(centerBase + "/", {
    headers: { cookie: cookies }
  });
  ok(afterLogout.status === 401, "sesión revocada ya no abre Control Center");
} finally {
  child.kill();
  await child.exited;
  await db.close();
}

if (failures) {
  console.error(failures + " fallo(s)");
  process.exit(1);
}

console.log("Todo correcto — Control Center StaffUser/BFF");
