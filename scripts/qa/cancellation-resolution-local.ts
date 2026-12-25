import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_cancel_resolution_demo"&&e.PGPASSWORD&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_cancel_resolution_demo")}finally{await root.close()}
const db=sql("mr_cancel_resolution_demo"),api=e.API_BASE_URL!,center="http://127.0.0.1:37893";
const children:ReturnType<typeof Bun.spawn>[]=[];
const launch=(cmd:string[],env:Record<string,string>)=>{const p=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});children.push(p);return p};
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup");}
async function request(path:string,body?:any,method="POST",staff=false){
 const r=await fetch(api+path,{method:body===undefined&&method==="POST"&&!path.includes("/cancel")?"GET":method,headers:{"content-type":"application/json","idempotency-key":crypto.randomUUID(),...(staff?{"x-internal-key":e.INTERNAL_API_TOKEN!}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:r.status,body:await r.json()};
}
try{
 const first=launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e} as Record<string,string>);await ready(api+"/ready");
 if(e.MR_QA_BASELINE!=="1"){
  // Recreate the original CHECK in this disposable DB, restart through the real
  // boot migration, and prove the new status is accepted on an existing table.
  await db`ALTER TABLE cancellation_reviews DROP CONSTRAINT cancellation_reviews_status_check`;
  await db`ALTER TABLE cancellation_reviews ADD CONSTRAINT cancellation_reviews_status_check CHECK(status IN ('REQUESTED','REVIEWING','WITHDRAWN'))`;
  first.kill();await first.exited;
  launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e} as Record<string,string>);await ready(api+"/ready");
  const [check]=await db`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='cancellation_reviews'::regclass AND conname='cancellation_reviews_status_check'`;
  assert(check.def.includes("RESOLVED_UNPAID"));
 }

 const [loc]=await db`SELECT id FROM locations WHERE active ORDER BY id LIMIT 1`;
 async function order(name:string,method="CASH",withFulfillment=true,type="STORE_PICKUP") {
  const sku="DEMO-REVIEW-"+crypto.randomUUID();
  const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES(${name},${sku},'active','Ropa') RETURNING id`;
  const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},${sku},'10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},1,0)`;
  const o=(await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:Number(v.id),quantity:1}],customer:{name:"Cliente DEMO",phone:"00000000"}})).body.order;
  const f=withFulfillment?await request("/v1/fulfillments",{orderId:o.id,orderToken:o.token,type,...(type==="STORE_PICKUP"?{}:{department:"Cortés",municipality:"Puerto Cortés",addressLine:"Dirección DEMO",recipientName:"Cliente DEMO",recipientPhone:"00000000"})}):null;if(f)assert.equal(f.status,201);
  const c=await request("/v1/checkouts",{orderId:o.id,orderToken:o.token,paymentMethod:method,expectedAmountMinor:type==="STORE_PICKUP"?3000:9000});assert.equal(c.status,201);
  return {o,f:f?.body.fulfillment,c:c.body.checkout,v:Number(v.id)};
 }

 const pay=(x:any)=>request("/v1/internal/payments/"+x.c.payment.id+"/status",{status:"PAID",reason:"DEMO efectivo recibido"},"PATCH",true);
 const advance=(x:any,status:string)=>request("/v1/internal/fulfillments/"+x.f.id+"/status",{status,reason:"DEMO retiro"},"PATCH",true);
 async function readyPickup(name:string,paid=true){
  const x=await order(name);if(paid)assert.equal((await pay(x)).status,200);
  for(const status of ["PREPARING","READY"])assert.equal((await advance(x,status)).status,200);return x;
 }
 const route=(x:any)=>"/v1/orders/"+x.o.id+"/cancellation-review";
 const read=async(x:any,token=x.o.token)=>{const r=await fetch(api+route(x)+"?token="+encodeURIComponent(token));return {status:r.status,body:await r.json()}};
 const post=async(x:any,body:any,key=crypto.randomUUID(),suffix="")=>{const r=await fetch(api+route(x)+suffix,{method:"POST",headers:{"content-type":"application/json","idempotency-key":key},body:JSON.stringify({orderToken:x.o.token,...body})});return {status:r.status,body:await r.json()}};
  const email="demo-resolution-admin@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
  assert.equal((await request("/v1/security/bootstrap",{email,password,displayName:"DEMO Operaciones"},"POST",true)).status,201);
  launch(["bun","--no-env-file","run","services/control-center/index.ts"],{...e,PORT:"37893",CATALOG_API_URL:api} as Record<string,string>);await ready(center+"/ready");
  async function login(email:string,password:string){
   const r=await fetch(center+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email,password})});assert.equal(r.status,303);
   const cookie=r.headers.getSetCookie().map(x=>x.split(";")[0]).join("; "),csrf=cookie.match(/mrcc_csrf=([^;]+)/)?.[1]||"",staffCookie=cookie.match(/mrstaff=([^;]+)/)?.[0]||"";assert(csrf&&staffCookie);
   return {cookie,csrf,staffCookie};
  }
  const admin=await login(email,password);
  async function staff(role:string,locationId:number){
   const email=role.toLowerCase()+crypto.randomUUID()+"@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
   const hash=await Bun.password.hash(password,{algorithm:"argon2id"});
   const [u]=await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status,email_verified_at) VALUES(${email},'DEMO revisión',${hash},'ACTIVE',NOW()) RETURNING id`;
   const [r]=await db`SELECT id FROM roles WHERE code=${role}`;
   await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type,scope_location_id) VALUES(${u.id},${r.id},'LOCATION',${locationId})`;
   return login(email,password);
  }
  const [other]=await db`INSERT INTO locations(name,country_code,type,active) VALUES('DEMO otra revisión','HN','store',TRUE) RETURNING id`;
  const manager=await staff("MANAGER",Number(loc.id)),outsider=await staff("MANAGER",Number(other.id)),cashier=await staff("CASHIER",Number(loc.id));
  const human=async(path:string,body?:any,s=admin,csrf=true)=>{
   const r=await fetch(api+path,{method:body===undefined?"GET":"POST",headers:{cookie:s.staffCookie,"content-type":"application/json",...(csrf?{"x-csrf-token":s.csrf}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
   return {status:r.status,body:await r.json()};
  };

 const queue="/v1/internal/cancellation-reviews",payload={reasonCode:"CHANGED_MIND",confirmed:true};
 async function review(x:any){
   const r=await post(x,payload);assert.equal(r.status,201);
   const id=r.body.review.id;assert.equal((await human(queue+"/"+id+"/acknowledge",{confirmed:true},manager)).status,200);
   return id;
 }
 const x=await readyPickup("DEMO pendiente",false),id=await review(x);
 const snapshot=async(o:any)=>(await db`SELECT o.status ord,f.status ful,p.status pay,c.status chk,i.quantity,i.reserved,
 (SELECT count(*)::int FROM inventory_movements m WHERE m.variant_id=${o.v} AND m.movement_type='SALE') sales,
 (SELECT count(*)::int FROM return_cases r WHERE r.order_id=o.id) returns,
 (SELECT status FROM inventory_reservations ir WHERE ir.order_id=o.id) reservation
 FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN payments p ON p.order_id=o.id JOIN checkout_sessions c ON c.order_id=o.id
 JOIN inventory i ON i.variant_id=${o.v} AND i.location_id=o.location_id WHERE o.id=${o.o.id}`)[0];
 const resolve=(id:number,b:any,s=manager,csrf=true)=>human(queue+"/"+id+"/resolve-unpaid",b,s,csrf);
 const proof={confirmed:true,amountMinor:3000,currency:"HNL",reference:"DEMO CHECK 001"};
 const cashReport=async()=>{const r=await human("/v1/internal/reports/cash-log?locationId="+loc.id,undefined,manager);assert.equal(r.status,200);return r.body.report};

 if(e.MR_QA_BASELINE==="1"){
  const bad=await request("/v1/internal/payments/"+x.c.payment.id+"/status",{status:"CANCELLED",reason:"DEMO intento de cierre"},"PATCH",true);
  assert.equal(bad.status,200);
  assert.deepEqual({...await snapshot(x)},{ord:"READY",ful:"READY",pay:"CANCELLED",chk:"COMPLETED",quantity:1,reserved:1,sales:0,returns:0,reservation:"ACTIVE"});
  const missing=await resolve(id,proof);assert(!missing.body.resolution);assert.equal((await snapshot(x)).reserved,1);
  console.log("BASELINE: pago CANCELLED HTTP 200, pedido y entrega READY, checkout COMPLETED, reserva 1 sin salida, no cierre dedicado");
 }else{
  assert.equal((await request("/v1/internal/payments/"+x.c.payment.id+"/status",{status:"CANCELLED",reason:"DEMO intento de cierre"},"PATCH",true)).status,409);
  assert.equal((await resolve(id,proof,outsider)).status,403);
  assert.equal((await resolve(id,proof,cashier)).status,403);
  assert.equal((await resolve(id,proof,manager,false)).status,403);
  assert.equal((await request(queue+"/"+id+"/resolve-unpaid",proof,"POST",true)).status,401);
  assert.equal((await resolve(id,{...proof,confirmed:false})).status,400);
  assert.equal((await resolve(id,{...proof,amountMinor:2900})).status,409);
  assert.equal((await resolve(id,{...proof,currency:"USD"})).status,400);
  assert.equal((await resolve(id,{...proof,reference:""})).status,400);
  assert.equal((await advance(x,"DELIVERED")).status,409);
  const page=await fetch(center+"/cancellation-reviews?locationId="+loc.id,{headers:{cookie:manager.cookie}});assert.equal(page.status,200);assert((await page.text()).includes("Cerrar sin cobro"));
  const cashBefore=await cashReport();
  const duo=await Promise.all([resolve(id,proof),resolve(id,proof)]);
  assert.equal(duo.map(r=>r.status).sort().join(","),"200,201");
  assert.equal((await resolve(id,{...proof,reference:"DEMO OTHER"})).status,409);
  assert.deepEqual({...await snapshot(x)},{ord:"CANCELLED",ful:"CANCELLED",pay:"CANCELLED",chk:"CANCELLED",quantity:1,reserved:0,sales:0,returns:0,reservation:"RELEASED"});
  const readback=await human(queue+"?locationId="+loc.id,undefined,manager);
  assert.equal(readback.body.data.find((r:any)=>r.id===id).resolution.reference,proof.reference);
  const staffPage=await fetch(center+"/cancellation-reviews?locationId="+loc.id,{headers:{cookie:manager.cookie}});assert((await staffPage.text()).includes(proof.reference));
  const cashAfter=await cashReport();for(const key of ["received_minor","refunded_minor","net_minor","record_count","ledger_fingerprint"])assert.equal(cashAfter[key],cashBefore[key]);
  assert.equal(Number(cashAfter.pending_count),Number(cashBefore.pending_count)-1);
  assert.equal(Number(cashAfter.pending_minor),Number(cashBefore.pending_minor)-3000);
  const view=await read(x);assert.equal(view.body.review.status,"RESOLVED_UNPAID");assert.equal(view.body.canWithdraw,false);assert.equal(view.body.canRequest,false);assert(!JSON.stringify(view.body).includes(proof.reference));
  assert.equal((await post(x,{confirmed:true,reviewId:id},crypto.randomUUID(),"/withdraw")).status,409);
  assert.equal((await pay(x)).status,409);
  const [counts]=await db`SELECT (SELECT count(*)::int FROM cancellation_review_unpaid_resolutions WHERE review_id=${id}) closures,
   (SELECT count(*)::int FROM order_status_history WHERE order_id=${x.o.id} AND to_status='CANCELLED') orders,
   (SELECT count(*)::int FROM fulfillment_status_history WHERE fulfillment_id=${x.f.id} AND to_status='CANCELLED') fulfillments,
   (SELECT count(*)::int FROM payment_status_history WHERE payment_id=${x.c.payment.id} AND to_status='CANCELLED') payments`;
  assert.deepEqual({...counts},{closures:1,orders:1,fulfillments:1,payments:1});
  const next=await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:x.v,quantity:1}],customer:{name:"DEMO nuevo",phone:"00000000"}});assert.equal(next.status,201);
  const paid=await readyPickup("DEMO cobrado",false);
  assert.equal((await human("/v1/internal/web-pickup-cash/"+paid.o.id,{confirmed:true,amountMinor:3000,reference:"DEMO-PAID-001"},cashier)).status,201);
  const paidId=await review(paid);assert.equal((await resolve(paidId,{...proof,reference:"DEMO PAID"})).status,409);assert.equal((await snapshot(paid)).pay,"PAID");assert.equal((await snapshot(paid)).reserved,1);
  const evidence=await readyPickup("DEMO evidencia no conciliada",false);await db`UPDATE payments SET external_reference='DEMO-COMPROBANTE' WHERE id=${evidence.c.payment.id}`;
  const eid=await review(evidence);assert.equal((await resolve(eid,{...proof,reference:"DEMO EVIDENCE"})).status,409);assert.equal((await snapshot(evidence)).reserved,1);
  const transfer=await order("DEMO transferencia","BANK_TRANSFER"),tid=await review(transfer);assert.equal((await resolve(tid,{...proof,reference:"DEMO TRANSFER"})).status,409);
  const damaged=await readyPickup("DEMO reserva dañada",false),did=await review(damaged);await db`UPDATE inventory SET reserved=0 WHERE variant_id=${damaged.v}`;assert.equal((await resolve(did,{...proof,reference:"DEMO DAMAGE"})).status,409);assert.equal((await snapshot(damaged)).pay,"PENDING");
  const race=await readyPickup("DEMO carrera retirada",false),rid=await review(race);
  const both=await Promise.all([resolve(rid,{...proof,reference:"DEMO RACE"}),post(race,{confirmed:true,reviewId:rid},crypto.randomUUID(),"/withdraw")]);
  assert((both[0].status===201&&both[1].status===409)||(both[0].status===409&&both[1].status===200));
  const rstate=await snapshot(race);assert.equal(rstate.reserved,both[0].status===201?0:1);assert.equal(rstate.pay,both[0].status===201?"CANCELLED":"PENDING");
  for(const stage of ["CONFIRMED","PROCESSING"]){
   const pending=await order("DEMO etapa "+stage);
   if(stage==="PROCESSING")assert.equal((await advance(pending,"PREPARING")).status,200);
   const pid=await review(pending);assert.equal((await resolve(pid,{...proof,reference:"DEMO "+stage})).status,201);
   assert.equal((await snapshot(pending)).reserved,0);
  }
  const formOrder=await readyPickup("DEMO formulario",false),formId=await review(formOrder);
  const form=new URLSearchParams({csrf:manager.csrf,confirmed:"yes",locationId:String(loc.id),amountMinor:"3000",reference:"DEMO FORM"});
  const formRes=await fetch(center+"/cancellation-reviews/"+formId+"/resolve-unpaid",{method:"POST",redirect:"manual",headers:{cookie:manager.cookie},body:form});assert.equal(formRes.status,303);assert.equal((await snapshot(formOrder)).pay,"CANCELLED");
  if(e.NODE_PATH){
   const ref={id:x.o.id,orderNumber:x.o.orderNumber,token:x.o.token,status:"READY",createdAt:x.o.createdAt,
     checkoutId:x.c.id,checkoutToken:x.c.token,paymentMethod:"CASH",paymentStatus:"PENDING",grandTotalMinor:3000,currency:"HNL",fulfillmentId:x.f.id,fulfillmentToken:x.f.token,fulfillmentType:"STORE_PICKUP",fulfillmentStatus:"READY"};
   launch(["node","web/storefront/server.js"],{...e,PORT:"37892",CATALOG_API_URL:api} as Record<string,string>);await ready("http://127.0.0.1:37892/ready");
   const browser=Bun.spawn({cmd:["node","scripts/qa/cancellation-resolution-browser.cjs"],env:{...e,MR_BROWSER_REF:JSON.stringify(ref)},stdout:"inherit",stderr:"inherit"});assert.equal(await browser.exited,0);
  }
  console.log("PASS: cierre sin cobro, roles/CSRF, importe, evidencia única, reserva retornada a disponibilidad, caja sin cobro, pagado/transferencia bloqueados, carrera retirada, formulario real");
 }
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
