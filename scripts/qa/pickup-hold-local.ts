import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&["55678","55866"].includes(e.PGPORT||"")&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_pickup_hold_demo"&&e.PGPASSWORD&&((e.PGPORT==="55678"&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891")||(e.PGPORT==="55866"&&e.API_BASE_URL==="http://127.0.0.1:37911"&&e.PORT==="37911"))&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:Number(e.PGPORT),username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_pickup_hold_demo")}finally{await root.close()}
const db=sql("mr_pickup_hold_demo"),api=e.API_BASE_URL!,center="http://127.0.0.1:"+String(Number(e.PORT)+2);
const children:ReturnType<typeof Bun.spawn>[]=[];
const launch=(cmd:string[],env:Record<string,string>)=>{const p=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});children.push(p);return p};
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup");}
async function request(path:string,body?:any,method="POST",staff=false){
 const r=await fetch(api+path,{method:body===undefined&&method==="POST"&&!path.includes("/cancel")?"GET":method,headers:{"content-type":"application/json","idempotency-key":crypto.randomUUID(),...(staff?{"x-internal-key":e.INTERNAL_API_TOKEN!}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:r.status,body:await r.json()};
}
try{
 const first=launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e} as Record<string,string>);await ready(api+"/ready");
 const [loc]=await db`SELECT id FROM locations WHERE active ORDER BY id LIMIT 1`;
 const consent={version:1,locationId:Number(loc.id),durationMinutes:60,accepted:true};
 const configured=e.ENABLE_WEB_PICKUP_HOLD_EXPIRY==="true"&&e.WEB_PICKUP_HOLD_MINUTES_BY_LOCATION==='{"1":60}';
 async function order(name:string,method="CASH",withFulfillment=true,type="STORE_PICKUP",locationId=Number(loc.id),reviewConsent:any=consent) {
  const sku="DEMO-REVIEW-"+crypto.randomUUID();
  const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES(${name},${sku},'active','Ropa') RETURNING id`;
  const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},${sku},'10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${locationId},1,0)`;
  const o=(await request("/v1/orders",{channel:"WEB",locationId,items:[{variantId:Number(v.id),quantity:1}],customer:{name:"Cliente DEMO",phone:"00000000"}})).body.order;
  const f=withFulfillment?await request("/v1/fulfillments",{orderId:o.id,orderToken:o.token,type,...(type==="STORE_PICKUP"?{}:{department:"Cortés",municipality:"Puerto Cortés",addressLine:"Dirección DEMO",recipientName:"Cliente DEMO",recipientPhone:"00000000"})}):null;if(f)assert.equal(f.status,201);
  const checkoutBody={orderId:o.id,orderToken:o.token,paymentMethod:method,expectedAmountMinor:type==="STORE_PICKUP"?3000:9000,...(reviewConsent?{pickupHoldConsent:reviewConsent}:{})};
  const key=crypto.randomUUID(),checkout=async(body:any)=>{const res=await fetch(api+"/v1/checkouts",{method:"POST",headers:{"content-type":"application/json","idempotency-key":key},body:JSON.stringify(body)});return {status:res.status,body:await res.json()}};
  const c=await checkout(checkoutBody);assert.equal(c.status,201);
  assert.equal((await checkout(checkoutBody)).status,200);
  assert.equal((await checkout({...checkoutBody,pickupHoldConsent:{...consent,durationMinutes:reviewConsent?.durationMinutes===61?62:61}})).status,409);
  const [meta]=await db`SELECT metadata->'pickupHoldConsent' AS consent FROM checkout_sessions WHERE order_id=${o.id}`;
  const matches=configured&&method==="CASH"&&type==="STORE_PICKUP"&&locationId===Number(loc.id)&&reviewConsent?.locationId===Number(loc.id)&&reviewConsent?.durationMinutes===60;
  assert.equal(!!meta.consent,matches);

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
  launch(["bun","--no-env-file","run","services/control-center/index.ts"],{...e,PORT:String(Number(e.PORT)+2),CATALOG_API_URL:api} as Record<string,string>);await ready(center+"/ready");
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
  assert.equal(Number(loc.id),1);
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
 let checks=0;
 const ok=(actual:any,expected:any)=>{assert.deepEqual(actual,expected);checks++};
 const orderView=async(x:any,token=x.o.token)=>{const r=await fetch(api+"/v1/orders/"+x.o.id+"?token="+encodeURIComponent(token));return {status:r.status,body:await r.json()}};
 const readHold=async(x:any)=>(await orderView(x)).body.order.pickupHold;
 const rawHold=async(x:any)=>(await db`SELECT *,deadline_at<=clock_timestamp() AS due FROM web_pickup_holds WHERE order_id=${x.o.id}`)[0];
 // Move ONLY the disposable fixture's sealed clock fields, preserving the constraint.
 const due=async(x:any)=>{await db`WITH t AS MATERIALIZED (SELECT clock_timestamp()-interval '61 minutes' AS ready) UPDATE web_pickup_holds SET ready_at=t.ready,deadline_at=t.ready+duration_minutes*interval '1 minute' FROM t WHERE order_id=${x.o.id}`};
 const snapshot=async(x:any)=>(await db`SELECT o.status ord,o.cancellation_reason reason,f.status ful,p.status pay,c.status chk,i.quantity,i.reserved,
 (SELECT count(*)::int FROM inventory_movements m WHERE m.variant_id=${x.v} AND m.movement_type='SALE') sales,
 (SELECT count(*)::int FROM return_cases r WHERE r.order_id=o.id) returns,
 (SELECT status FROM inventory_reservations ir WHERE ir.order_id=o.id) reservation,
 (SELECT count(*)::int FROM web_pickup_cash_receipts w WHERE w.order_id=o.id) receipts
 FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN checkout_sessions c ON c.order_id=o.id JOIN payments p ON p.order_id=o.id
 JOIN inventory i ON i.variant_id=${x.v} AND i.location_id=o.location_id WHERE o.id=${x.o.id}`)[0];
 const expire=()=>request("/v1/internal/reservations/expire",{},"POST",true);
 const payCash=(x:any,over:any={})=>human("/v1/internal/web-pickup-cash/"+x.o.id,{confirmed:true,amountMinor:3000,reference:"HOLD-DEMO-"+x.o.id,...over},cashier);
 const base={ord:"READY",reason:null,ful:"READY",pay:"PENDING",chk:"COMPLETED",quantity:1,reserved:1,sales:0,returns:0,reservation:"ACTIVE",receipts:0};
 const closed={...base,ord:"CANCELLED",reason:"web_pickup_hold_expired",ful:"CANCELLED",pay:"CANCELLED",chk:"CANCELLED",reserved:0,reservation:"EXPIRED"};
 const x=await order("DEMO demora de preparación");
 ok(await rawHold(x),undefined);
 await db`UPDATE orders SET updated_at=clock_timestamp()-interval '5 days' WHERE id=${x.o.id}`;
 await db`UPDATE fulfillments SET updated_at=clock_timestamp()-interval '5 days' WHERE id=${x.f.id}`;
 ok((await expire()).status,200);ok((await snapshot(x)).ord,"CONFIRMED");ok((await snapshot(x)).reserved,1);
 ok((await advance(x,"PREPARING")).status,200);
 await db`UPDATE orders SET updated_at=clock_timestamp()-interval '4 days' WHERE id=${x.o.id}`;
 await db`UPDATE fulfillments SET updated_at=clock_timestamp()-interval '4 days' WHERE id=${x.f.id}`;
 ok((await expire()).status,200);ok((await snapshot(x)).ord,"PROCESSING");ok(await rawHold(x),undefined);
 ok((await advance(x,"READY")).status,200);
 ok({...await snapshot(x)},base);
 if(e.ENABLE_WEB_PICKUP_HOLD_EXPIRY!=="true"||e.WEB_PICKUP_HOLD_MINUTES_BY_LOCATION!=='{"1":60}'){
  ok(await rawHold(x),undefined);ok(await readHold(x),null);ok((await request("/v1/products")).body.pickupHoldPolicy,null);
  ok((await expire()).status,200);ok({...await snapshot(x)},base);
  console.log("PASS disabled/invalid configuration: no deadline, no changes, "+checks+" checks");
 }else{
 const catalog=await request("/v1/products");ok(catalog.body.pickupHoldPolicy,{version:1,locationId:Number(loc.id),durationMinutes:60});
 const otherCatalog=await request("/v1/products?locationId="+other.id);ok(otherCatalog.body.pickupHoldPolicy,null);
 const hold=await rawHold(x);ok(Number(hold.duration_minutes),60);
 assert(Math.abs(Date.now()-new Date(hold.ready_at).valueOf())<10000);checks++;
 ok(new Date(hold.deadline_at).valueOf()-new Date(hold.ready_at).valueOf(),60*60000);
 ok((await readHold(x)).state,"HOLD");
 ok((await expire()).body.pickup.expired,0);
 const queueView=await human("/v1/internal/pickup-holds?locationId="+loc.id,undefined,manager);ok(queueView.status,200);ok(queueView.body.data[0].pickupHold.state,"HOLD");
 ok((await human("/v1/internal/pickup-holds?locationId="+loc.id,undefined,outsider)).status,403);
 const staffPage=async(path:string)=>{const r=await fetch(center+path,{headers:{cookie:manager.cookie}});ok(r.status,200);return r.text()};
 assert((await staffPage("/payments/web-pickup/holds?locationId="+loc.id)).includes("Vigente, sin pago registrado"));checks++;
 assert((await staffPage("/payments/web-pickup/"+x.o.id)).includes("Reserva de retiro sin pago"));checks++;
 await due(x);ok((await orderView(x,"wrong-token")).status,404);ok((await snapshot(x)).ord,"READY");
 const race=await Promise.all([expire(),expire(),orderView(x)]);
 ok(race[0].status,200);ok(race[1].status,200);
 ok({...await snapshot(x)},closed);
 ok((await readHold(x)).state,"EXPIRED");
 assert((await staffPage("/payments/web-pickup/holds?locationId="+loc.id)).includes("Cancelado por vencimiento sin cobro registrado"));checks++;ok((await payCash(x)).status,409);ok((await advance(x,"DELIVERED")).status,409);
 const [history]=await db`SELECT
 (SELECT count(*)::int FROM order_status_history WHERE order_id=${x.o.id} AND to_status='CANCELLED') orders,
 (SELECT count(*)::int FROM fulfillment_status_history WHERE fulfillment_id=${x.f.id} AND to_status='CANCELLED') fulfills,
 (SELECT count(*)::int FROM payment_status_history WHERE payment_id=${x.c.payment.id} AND to_status='CANCELLED') payments`;
 ok({...history},{orders:1,fulfills:1,payments:1});
 ok((await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:x.v,quantity:1}],customer:{name:"DEMO nueva compra",phone:"00000000"}})).status,201);
 const paid=await readyPickup("DEMO cobro antes del límite",false);
 ok((await payCash(paid)).status,201);await due(paid);ok((await expire()).body.pickup.expired,0);
 ok((await readHold(paid)).state,"PAID");ok((await snapshot(paid)).pay,"PAID");ok((await snapshot(paid)).reserved,1);
 ok((await advance(paid,"DELIVERED")).status,200);ok((await snapshot(paid)).sales,1);
 const reviewOrder=await readyPickup("DEMO revisión activa",false),rid=await review(reviewOrder);await due(reviewOrder);
 ok((await expire()).body.pickup.expired,0);ok({...await snapshot(reviewOrder)},base);ok((await readHold(reviewOrder)).state,"REVIEW");
 ok((await payCash(reviewOrder)).status,409);
 ok((await post(reviewOrder,{confirmed:true,reviewId:rid},crypto.randomUUID(),"/withdraw")).status,200);
 ok((await expire()).body.pickup.expired,1);ok({...await snapshot(reviewOrder)},closed);
 const evidence=await readyPickup("DEMO evidencia anómala",false);await due(evidence);
 await db`UPDATE payments SET external_reference='DEMO-IRREGULAR' WHERE id=${evidence.c.payment.id}`;
 ok((await expire()).body.pickup.expired,0);ok((await snapshot(evidence)).reserved,1);ok((await snapshot(evidence)).pay,"PENDING");
 ok((await payCash(evidence)).status,409);
 // Old clients, other location, stale duration, all accepted checkout but never auto-expire.
 for(const [label,stale] of [["cliente antiguo",null],["plazo cambiado",{...consent,durationMinutes:61}],["ubicación distinta",{...consent,locationId:Number(other.id)}]] as const){
   const no=await order("DEMO "+label,"CASH",true,"STORE_PICKUP",Number(loc.id),stale);
   for(const step of ["PREPARING","READY"])ok((await advance(no,step)).status,200);
   ok(await rawHold(no),undefined);ok(await readHold(no),null);ok({...await snapshot(no)},base);
   ok((await expire()).status,200);ok({...await snapshot(no)},base);
 }
 // Historical hold created by legacy policy without customer consent is paused, not expired.
 const legacy=await readyPickup("DEMO plazo histórico sin consentimiento",false);
 await db`UPDATE checkout_sessions SET metadata=metadata-'pickupHoldConsent' WHERE order_id=${legacy.o.id}`;
 await due(legacy);ok((await expire()).body.pickup.expired,0);ok((await readHold(legacy)).state,"PAUSED");ok({...await snapshot(legacy)},base);
 const transfer=await order("DEMO transferencia","BANK_TRANSFER");for(const s of ["PREPARING","READY"])ok((await advance(transfer,s)).status,200);
 ok(await rawHold(transfer),undefined);
 const away=await order("DEMO otra tienda","CASH",true,"STORE_PICKUP",Number(other.id));for(const s of ["PREPARING","READY"])ok((await advance(away,s)).status,200);
 ok(await rawHold(away),undefined);
 const dueRace=await readyPickup("DEMO carrera cobro vencido",false);await due(dueRace);
 const contenders=await Promise.all([payCash(dueRace),expire(),advance(dueRace,"DELIVERED")]);
 ok(contenders[0].status,409);ok(contenders[1].status,200);ok(contenders[2].status,409);ok({...await snapshot(dueRace)},closed);
 const damaged=await readyPickup("DEMO reserva inconsistente",false);await due(damaged);
 await db`UPDATE inventory SET reserved=0 WHERE variant_id=${damaged.v}`;
 await expire();ok((await snapshot(damaged)).ord,"READY");ok((await snapshot(damaged)).pay,"PENDING");
 // Actual mobile checkout on the disposable storefront, not a mocked POST.
 const sku="DEMO-PICKUP-CONSENT-BROWSER";
 const [product]=await db`INSERT INTO products(name,slug,status,category) VALUES('DEMO consentimiento móvil',${sku},'active','Ropa') RETURNING id`;
 const [variant]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${product.id},${sku},'10','Negro',30,'HNL',TRUE) RETURNING id`;
 await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${variant.id},${loc.id},1,0)`;
 const storePort=String(Number(e.PORT)+1);
 launch(["node","web/storefront/server.js"],{...e,PORT:storePort,CATALOG_API_URL:api} as Record<string,string>);await ready("http://127.0.0.1:"+storePort+"/ready");
 const browser=Bun.spawn({cmd:["node","scripts/qa/pickup-hold-consent-browser.cjs"],env:{...e,MR_PICKUP_CONSENT_DEMO:JSON.stringify({product:Number(product.id),variant:Number(variant.id),location:Number(loc.id)})},stdout:"inherit",stderr:"inherit"});
 ok(await browser.exited,0);
 const [mobile]=await db`SELECT o.id,f.id as fulfillment_id,c.metadata->'pickupHoldConsent' AS consent,p.status AS payment_status
 FROM order_items i JOIN orders o ON o.id=i.order_id JOIN fulfillments f ON f.order_id=o.id JOIN checkout_sessions c ON c.order_id=o.id JOIN payments p ON p.order_id=o.id WHERE i.variant_id=${variant.id}`;
 ok(mobile.consent,consent);ok(mobile.payment_status,"PENDING");
 const mobileOrder={o:{id:Number(mobile.id)},f:{id:Number(mobile.fulfillment_id)}};
 for(const step of ["PREPARING","READY"])ok((await advance(mobileOrder,step)).status,200);
 ok(Number((await rawHold(mobileOrder)).duration_minutes),60);
 const cash=await human("/v1/internal/reports/cash-log?locationId="+loc.id,undefined,manager);ok(cash.status,200);ok(cash.body.report.received_minor,"3000");ok(cash.body.report.refunded_minor,"0");
 // A policy change after checkout may not enroll an already confirmed order
 // on terms different from those the customer saw. A previously sealed hold
 // retains its original duration, never the new one.
 const prechange=await order("DEMO checkout antes del cambio de política");
 first.kill();await first.exited;
 launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e,WEB_PICKUP_HOLD_MINUTES_BY_LOCATION:'{"1":61}'} as Record<string,string>);await ready(api+"/ready");
 ok((await request("/v1/products")).body.pickupHoldPolicy,{version:1,locationId:Number(loc.id),durationMinutes:61});
 for(const step of ["PREPARING","READY"])ok((await advance(prechange,step)).status,200);
 ok(await rawHold(prechange),undefined);ok({...await snapshot(prechange)},base);
 ok(Number((await rawHold(mobileOrder)).duration_minutes),60);
 ok((await orderView({o:{id:Number(mobile.id),token:"wrong-token"}})).status,404);
 console.log("PASS: expiry exact, READY start, delayed preparation, token scope, receipt race, active review, evidence/reservation anomaly, other location/transfer, new purchase, no money or SALE from expiry. "+checks+" checks");
 }
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
