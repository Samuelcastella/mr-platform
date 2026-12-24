import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_paid_cancel_demo"&&e.PGPASSWORD&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_paid_cancel_demo")}finally{await root.close()}
const db=sql("mr_paid_cancel_demo"),api=e.API_BASE_URL!,center="http://127.0.0.1:37893";
const children:ReturnType<typeof Bun.spawn>[]=[];
const launch=(cmd:string[],env:Record<string,string>)=>{const p=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});children.push(p);return p};
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup");}
async function request(path:string,body?:any,method="POST",staff=false){
 const r=await fetch(api+path,{method:body===undefined&&method==="POST"&&!path.includes("/cancel")?"GET":method,headers:{"content-type":"application/json","idempotency-key":crypto.randomUUID(),...(staff?{"x-internal-key":e.INTERNAL_API_TOKEN!}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:r.status,body:await r.json()};
}
try{
 launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e} as Record<string,string>);await ready(api+"/ready");
 const [loc]=await db`SELECT id FROM locations WHERE active ORDER BY id LIMIT 1`;
 async function order(name:string,method="CASH") {
  const sku="DEMO-CANCEL-"+crypto.randomUUID();
  const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES(${name},${sku},'active','Ropa') RETURNING id`;
  const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},${sku},'10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},1,0)`;
  const o=(await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:Number(v.id),quantity:1}],customer:{name:"Cliente DEMO",phone:"00000000"}})).body.order;
  const f=await request("/v1/fulfillments",{orderId:o.id,orderToken:o.token,type:"STORE_PICKUP"});assert.equal(f.status,201);
  const c=await request("/v1/checkouts",{orderId:o.id,orderToken:o.token,paymentMethod:method,expectedAmountMinor:3000});assert.equal(c.status,201);
  return {o,f:f.body.fulfillment,c:c.body.checkout,v:Number(v.id)};
 }
 const pay=(x:any)=>request("/v1/internal/payments/"+x.c.payment.id+"/status",{status:"PAID",reason:"DEMO efectivo recibido"},"PATCH",true);
 const publicCancel=(x:any)=>request("/v1/orders/"+x.o.id+"/cancel?token="+encodeURIComponent(x.o.token),{},"POST");
 const staffCancel=(x:any)=>request("/v1/internal/orders/"+x.o.id+"/status",{status:"CANCELLED",reason:"DEMO"},"PATCH",true);
 const deliveryCancel=(x:any)=>request("/v1/internal/fulfillments/"+x.f.id+"/status",{status:"CANCELLED",reason:"DEMO"},"PATCH",true);
 const snapshot=async(x:any)=>(await db`SELECT o.status AS ord,f.status AS ful,c.status AS chk,p.status AS pay,p.amount_minor,
     i.quantity,i.reserved,(SELECT count(*) FROM return_cash_receipts rc JOIN return_cases r ON r.id=rc.return_case_id WHERE r.order_id=o.id)::int AS refunds,
     (SELECT count(*) FROM inventory_movements m WHERE m.variant_id=${x.v} AND m.movement_type='SALE')::int AS sales
     FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN checkout_sessions c ON c.order_id=o.id JOIN payments p ON p.order_id=o.id
     JOIN inventory i ON i.variant_id=${x.v} AND i.location_id=o.location_id WHERE o.id=${x.o.id}`)[0];
 const paid=await order("DEMO pagado");assert.equal((await pay(paid)).status,200);
 const result=await publicCancel(paid);const after=await snapshot(paid);console.log("Public paid cancellation:",result.status,JSON.stringify(after));
 if(e.MR_QA_BASELINE==="1"){
  assert.equal(result.status,200);assert.equal(after.ord,"CANCELLED");assert.equal(after.pay,"PAID");assert.equal(after.ful,"PENDING");assert.equal(Number(after.reserved),0);
  console.log("BASELINE: paid order cancelled, money PAID, fulfillment PENDING and unit released");
 }else{
  assert.equal(result.status,409);assert.equal(result.body.error,"cancellation_requires_payment_review");
  assert.equal((await staffCancel(paid)).body.error,"cancellation_requires_payment_review");
  assert.equal((await deliveryCancel(paid)).body.error,"cancellation_requires_payment_review");
  assert.deepEqual({...after},{ord:"CONFIRMED",ful:"PENDING",chk:"COMPLETED",pay:"PAID",amount_minor:"3000",quantity:1,reserved:1,refunds:0,sales:0});
  const web=await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:paid.v,quantity:1}]});assert.equal(web.status,409);
  console.log("PASS: 3 cancellation entry points cannot release paid unit, no refund or SALE");
  // Real Control Center session verifies a user cannot use the fast-cancel controls.
  const email="demo-paid-qa@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
  const bootstrap=await request("/v1/security/bootstrap",{email,password,displayName:"DEMO Finanzas"},"POST",true);assert.equal(bootstrap.status,201);
  launch(["bun","--no-env-file","run","services/control-center/index.ts"],{...e,PORT:"37893",CATALOG_API_URL:api} as Record<string,string>);await ready(center+"/ready");
  const login=await fetch(center+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email,password})});assert.equal(login.status,303);
  const cookie=login.headers.getSetCookie().map(x=>x.split(";")[0]).join("; "),csrf=cookie.match(/mrcc_csrf=([^;]+)/)?.[1]||"",staffCookie=cookie.match(/mrstaff=([^;]+)/)?.[0]||"";assert(csrf&&staffCookie);
  const getCenter=async(path:string)=>(await fetch(center+path,{headers:{cookie}})).text();
  const card=(html:string,id:string)=>html.match(new RegExp('<article id="'+id+'"[\\s\\S]*?</article>'))?.[0]||"";
  const orderCard=card(await getCenter("/orders"),"order-"+paid.o.id),fulfillmentCard=card(await getCenter("/fulfillment"),"fulfillment-"+paid.f.id);
  for(const c of [orderCard,fulfillmentCard]){assert(c.includes("requiere revisión financiera"));assert(!c.includes(">CANCELLED<"))}
  const forged=await fetch(center+"/orders/"+paid.o.id+"/status",{method:"POST",redirect:"manual",headers:{cookie},body:new URLSearchParams({csrf,status:"CANCELLED",reason:"DEMO"})});assert.equal(forged.status,303);assert(forged.headers.get("location")?.includes("cancellation_review"));
  console.log("PASS: Control Center hides unsafe cancel action and rejects forged BFF form");
  const human=async(path:string,body?:any,key=crypto.randomUUID())=>{const response=await fetch(api+path,{method:body===undefined?"GET":"POST",headers:{cookie:staffCookie,"x-csrf-token":csrf,"content-type":"application/json","idempotency-key":key},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,body:await response.json()}};
  const [line]=await db`SELECT id FROM order_items WHERE order_id=${paid.o.id}`;
  const returnPayload={orderId:paid.o.id,requestedResolution:"REFUND",reasonCode:"FIT",items:[{orderItemId:Number(line.id),quantity:1}]};
  const notDelivered=await human("/v1/internal/returns",returnPayload);assert.equal(notDelivered.status,409);assert.equal(notDelivered.body.error,"order_not_returnable");
  // A legitimate delivered purchase follows physical return and a separate recorded financial handoff.
  for(const status of ["PREPARING","READY","DELIVERED"]){const step=await request("/v1/internal/fulfillments/"+paid.f.id+"/status",{status,reason:"DEMO entrega con efectivo confirmado"},"PATCH",true);assert.equal(step.status,200)}
  const delivered=await snapshot(paid);assert.equal(delivered.ord,"COMPLETED");assert.equal(delivered.sales,1);assert.equal(Number(delivered.quantity),0);
  const ret=await human("/v1/internal/returns",returnPayload);assert.equal(ret.status,201);
  const rc=ret.body.returnCase, rp="/v1/internal/returns/"+rc.id;
  assert.equal((await human(rp+"/approve",{})).status,200);
  assert.equal((await human(rp+"/receive",{locationId:Number(loc.id)})).status,201);
  assert.equal((await human(rp+"/inspect",{items:[{returnItemId:rc.items[0].id,dispositions:[{disposition:"RESTOCK",quantity:1,notes:"DEMO"}]}]})).status,201);
  assert.equal((await human(rp+"/complete",{})).status,200);
  const beforeReceipt=await snapshot(paid);assert.equal(beforeReceipt.pay,"PAID");assert.equal(beforeReceipt.refunds,0);assert.equal(Number(beforeReceipt.quantity),1);
  const quote=await human(rp+"/cash-receipt");assert.equal(quote.body.quote.amountMinor,3000);
  const date=quote.body.quote.paidOn,receiptKey=crypto.randomUUID();
  const payload={amountMinor:3000,disbursed:true,disbursedOn:date,receiptReference:"DEMO-"+crypto.randomUUID()};
  const changed=await human(rp+"/cash-receipt",{...payload,amountMinor:3100});assert.equal(changed.status,409);
  const receipts=await Promise.all([human(rp+"/cash-receipt",payload,receiptKey),human(rp+"/cash-receipt",payload,receiptKey)]);assert.equal(receipts.map(x=>x.status).sort().join(","),"200,201");
  const afterReceipt=await snapshot(paid);assert.equal(afterReceipt.pay,"REFUNDED");assert.equal(afterReceipt.refunds,1);assert.equal(afterReceipt.sales,1);assert.equal(Number(afterReceipt.quantity),1);
  assert.equal((await human(rp+"/cash-receipt",{...payload,receiptReference:"DEMO-"+crypto.randomUUID()})).status,409);
  console.log("PASS: completed return restocks once, no automatic refund; L30 receipt recorded once, wrong and duplicate disbursements blocked");

  const pending=await order("DEMO competencia sin pago");
  const competing=await Promise.all([publicCancel(pending),pay(pending)]);
  assert.equal(competing[0].status,409);assert.equal(competing[1].status,200);
  const state=await snapshot(pending);assert.equal(state.ord,"CONFIRMED");assert.equal(state.pay,"PAID");assert.equal(Number(state.reserved),1);
  console.log("PASS: race cannot cancel checkout while another operator confirms cash");
  const historical=await order("DEMO anomalía histórica");
  // Isolated fixture emulates previously cancelled order with unresolved payment; no retrospective production writes.
  await db`UPDATE orders SET status='CANCELLED',cancellation_reason='DEMO histórico' WHERE id=${historical.o.id}`;
  const wrong=await pay(historical);assert.equal(wrong.status,409);assert.equal(wrong.body.error,"payment_order_requires_review");assert.equal((await snapshot(historical)).pay,"PENDING");
  console.log("PASS: late manual payment on cancelled order cannot be recorded as a normal sale");
  const transfer=await order("DEMO transferencia pendiente","BANK_TRANSFER");assert.equal((await publicCancel(transfer)).body.error,"cancellation_requires_payment_review");assert.equal((await snapshot(transfer)).pay,"PENDING");
  const [counts]=await db`SELECT count(*)::int AS n FROM inventory_movements WHERE movement_type='SALE'`;assert.equal(counts.n,1);
  console.log("PASS: uncertain transfer remains pending for financial review; only the legitimate delivered order generated SALE");
 }
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
