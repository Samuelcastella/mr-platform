import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&["55866","55678"].includes(e.PGPORT||"")&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_paid_resolution_demo"&&e.PGPASSWORD&&((e.PGPORT==="55866"&&e.API_BASE_URL==="http://127.0.0.1:37911"&&e.PORT==="37911")||(e.PGPORT==="55678"&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"))&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:Number(e.PGPORT),username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_paid_resolution_demo")}finally{await root.close()}
const db=sql("mr_paid_resolution_demo"),api=e.API_BASE_URL!,center="http://127.0.0.1:"+String(Number(e.PORT)+2);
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
  assert(check.def.includes("RESOLVED_UNPAID")&&check.def.includes("RESOLVED_CASH"));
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
 const snapshot=async(x:any)=>(await db`SELECT o.status ord,f.status ful,p.status pay,c.status chk,i.quantity,i.reserved,
 (SELECT count(*)::int FROM inventory_movements m WHERE m.variant_id=${x.v} AND m.movement_type='SALE') sales,
 (SELECT count(*)::int FROM return_cases r WHERE r.order_id=o.id) returns,
 (SELECT status FROM inventory_reservations ir WHERE ir.order_id=o.id) reservation
 FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN payments p ON p.order_id=o.id JOIN checkout_sessions c ON c.order_id=o.id
 JOIN inventory i ON i.variant_id=${x.v} AND i.location_id=o.location_id WHERE o.id=${x.o.id}`)[0];
 const cashReport=async()=>{const r=await human("/v1/internal/reports/cash-log?locationId="+loc.id,undefined,manager);assert.equal(r.status,200);return r.body.report};
 let n=0;
 const checked=(actual:any,expected:any)=>{assert.deepEqual(actual,expected);n++};
 async function paid(name:string){
  const x=await readyPickup(name,false);
  const reference="DEMO-COLLECT-"+crypto.randomUUID();
  checked((await human("/v1/internal/web-pickup-cash/"+x.o.id,{confirmed:true,amountMinor:3000,reference},cashier)).status,201);
  const id=await review(x);return {...x,id,reference};
 }
 const authorization=(x:any,over:any={},s=manager,csrf=true)=>human(queue+"/"+x.id+"/authorize-cash",{confirmed:true,amountMinor:3000,currency:"HNL",reference:"DEMO-AUTH-"+x.id,...over},s,csrf);
 const today=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"America/Tegucigalpa",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day};
 const receipt=(x:any,id:number,over:any={},s=admin,csrf=true)=>human(queue+"/"+x.id+"/record-cash",{confirmed:true,disbursed:true,amountMinor:3000,currency:"HNL",reference:"DEMO-DISBURSE-"+x.id,disbursedOn:today(),authorizationId:id,...over},s,csrf);
 const x=await paid("DEMO retiro cobrado");
 const initial={ord:"READY",ful:"READY",pay:"PAID",chk:"COMPLETED",quantity:1,reserved:1,sales:0,returns:0,reservation:"ACTIVE"};
 checked({...await snapshot(x)},initial);
 checked((await receipt(x,1)).status,409);
 checked((await authorization(x,{},outsider)).status,403);
 checked((await authorization(x,{},cashier)).status,403);
 checked((await authorization(x,{},manager,false)).status,403);
 checked((await authorization(x,{amountMinor:2999})).status,409);
 checked((await authorization(x,{currency:"USD"})).status,400);
 checked((await authorization(x,{confirmed:false})).status,400);
 if(e.ENABLE_PAID_PICKUP_CANCELLATION!=="true"){
  checked((await authorization(x)).status,409);
  checked({...await snapshot(x)},initial);
  console.log("PASS: disabled by default, remains paid/held",n);
 }else{
 const before=await cashReport();
 const oldDir=e.MR_PAID_BASELINE_DIR,oldPort=String(Number(e.PORT)+3),oldBase="http://127.0.0.1:"+oldPort;
 if(oldDir){
  assert(oldDir.startsWith("/tmp/mr-paid-baseline-"));
  const old=Bun.spawn({cmd:["bun","--no-env-file","run","services/catalog-api/index.ts"],cwd:oldDir,env:{...e,PORT:oldPort},stdout:"inherit",stderr:"inherit"});children.push(old);
  await ready(oldBase+"/ready");
  const oldAuthorization=await fetch(oldBase+queue+"/"+x.id+"/authorize-cash",{method:"POST",headers:{cookie:manager.staffCookie,"x-csrf-token":manager.csrf,"content-type":"application/json"},body:JSON.stringify({confirmed:true,amountMinor:3000,currency:"HNL",reference:"DEMO-OLD"})});
  const oldBody=await oldAuthorization.json();assert(!oldBody.authorization);n++;
  const [oldAuthCount]=await db`SELECT count(*)::int AS n FROM cancellation_review_cash_authorizations WHERE review_id=${x.id}`;checked(oldAuthCount.n,0);
  console.log("BASELINE paid authorization missing, HTTP",oldAuthorization.status);
  checked({...await snapshot(x)},initial);
 }

 const page=async(s:any)=>{const r=await fetch(center+"/cancellation-reviews?locationId="+loc.id,{headers:{cookie:s.cookie}});checked(r.status,200);return r.text()};
 assert((await page(manager)).includes("Autorizar devolución manual"));n++;
 const duo=await Promise.all([authorization(x),authorization(x)]);
 checked(duo.map(r=>r.status).sort(),[200,201]);
 const id=duo[0].body.authorization.id;
 checked((await authorization(x,{reference:"DEMO-OTHER"})).status,409);
 checked({...await snapshot(x)},initial);
 checked((await read(x)).body.canWithdraw,false);
 checked((await post(x,{confirmed:true,reviewId:x.id},crypto.randomUUID(),"/withdraw")).status,409);
 // Simulate pre-feature R6/R7 withdrawal update, bypassing new route check. Must abort at DB.
 await assert.rejects(()=>db`UPDATE cancellation_reviews SET status='WITHDRAWN',withdrawn_at=clock_timestamp() WHERE id=${x.id}`);n++;
 checked((await advance(x,"DELIVERED")).status,409);
 if(oldDir){
 const oldWithdraw=await fetch(oldBase+route(x)+"/withdraw",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({orderToken:x.o.token,reviewId:x.id,confirmed:true})});
 checked(oldWithdraw.status,409);
 }
 assert((await page(admin)).includes("Registrar efectivo ya devuelto"));n++;
 assert(!(await page(manager)).includes("Registrar efectivo ya devuelto"));n++;
 // Emula escritura de arqueo desde API antigua (sin campo para cancelaciones cobradas).
 const [u]=await db`SELECT id FROM staff_users ORDER BY id LIMIT 1`;
 await assert.rejects(()=>db`INSERT INTO cash_count_reviews(location_id,review_date,staff_user_id,opening_minor,counted_minor,other_minor,expected_minor,difference_minor,review_required,note,report_digest,report_summary,idempotency_key,idempotency_hash) VALUES(${loc.id},${today()}::date,${u.id},0,0,0,0,0,FALSE,'DEMO viejo','digest','{}'::jsonb,'demo-old','demo-old')`);n++;
 const hold=await cashReport();checked(hold.received_minor,before.received_minor);checked(hold.refunded_minor,before.refunded_minor);
 checked(Number(hold.unresolved_paid_cancellations_count),Number(before.unresolved_paid_cancellations_count)+1);
 checked((await receipt(x,id,{},manager)).status,403);
 checked((await receipt(x,id,{},admin,false)).status,403);
 checked((await receipt(x,id,{amountMinor:2999})).status,409);
 checked((await receipt(x,id,{currency:"USD"})).status,400);
 checked((await receipt(x,id,{disbursed:false})).status,400);
 checked((await receipt(x,id,{reference:x.reference})).status,409);
 checked((await receipt(x,id,{disbursedOn:"2000-01-01"})).status,409);
 checked({...await snapshot(x)},initial);
 const rr=await Promise.all([receipt(x,id),receipt(x,id)]);
 checked(rr.map(r=>r.status).sort(),[200,201]);
 checked((await receipt(x,id,{reference:"DEMO-CONFLICT"})).status,409);
 checked({...await snapshot(x)},{ord:"CANCELLED",ful:"CANCELLED",pay:"REFUNDED",chk:"CANCELLED",quantity:1,reserved:0,sales:0,returns:0,reservation:"RELEASED"});
 const end=await cashReport();checked(end.received_minor,before.received_minor);checked(Number(end.refunded_minor),Number(before.refunded_minor)+3000);
 checked(Number(end.net_minor),Number(before.net_minor)-3000);checked(Number(end.unresolved_paid_cancellations_count),Number(before.unresolved_paid_cancellations_count));
 if(oldDir){
  const oldReport=await fetch(oldBase+"/v1/internal/reports/cash-log?locationId="+loc.id,{headers:{cookie:manager.staffCookie}});
  checked(oldReport.status,200);const legacy=await oldReport.json();
  // Exhibit the rollback limit, not treating prior reader as trustworthy.
  checked(Number(legacy.report.refunded_minor),Number(before.refunded_minor));
  const oldWrite=await fetch(oldBase+"/v1/internal/reports/cash-log/reviews",{method:"POST",headers:{cookie:manager.staffCookie,"x-csrf-token":manager.csrf,"content-type":"application/json","idempotency-key":crypto.randomUUID()},body:JSON.stringify({locationId:Number(loc.id),date:legacy.date,previousId:null,reportDigest:legacy.reportDigest,openingMinor:"0",countedMinor:"3000",otherMinor:"0",confirmed:true,note:"DEMO versión vieja"})});
  assert(oldWrite.status>=400);n++;
 }
 const customer=await read(x);checked(customer.body.review.status,"RESOLVED_CASH");checked(customer.body.canWithdraw,false);checked(customer.body.canRequest,false);
 assert(!JSON.stringify(customer.body).includes("DEMO-DISBURSE"));n++;
 const staffView=await human(queue+"?locationId="+loc.id,undefined,admin);
 checked(staffView.body.data.find((v:any)=>v.id===x.id).cashReceipt.reference,"DEMO-DISBURSE-"+x.id);
 checked((await advance(x,"DELIVERED")).status,409);
 const [count]=await db`SELECT (SELECT count(*)::int FROM cancellation_review_cash_receipts WHERE authorization_id=${id}) receipts,
 (SELECT count(*)::int FROM payment_status_history WHERE payment_id=${x.c.payment.id} AND to_status='REFUNDED') refunds`;
 checked({...count},{receipts:1,refunds:1});
 const y=await paid("DEMO race retiro y autorización");
 const race=await Promise.all([authorization(y),post(y,{confirmed:true,reviewId:y.id},crypto.randomUUID(),"/withdraw")]);
 assert((race[0].status===201&&race[1].status===409)||(race[0].status===409&&race[1].status===200));n++;
 checked({...await snapshot(y)},initial);
 const legacyPaid=await readyPickup("DEMO pago sin constancia R5",true),legacyId=await review(legacyPaid);checked((await authorization({...legacyPaid,id:legacyId})).status,409);
 const corrupted=await paid("DEMO evidencia original cambiada");await db`UPDATE payments SET external_reference='DEMO-IRREGULAR' WHERE id=${corrupted.c.payment.id}`;checked((await authorization(corrupted)).status,409);
 const z=await paid("DEMO evidencia dañada");await db`UPDATE inventory SET reserved=0 WHERE variant_id=${z.v}`;
 checked((await authorization(z)).status,409);
 const same=await paid("DEMO separación de actores");const aa=await authorization(same,{},admin);checked(aa.status,201);
 checked((await receipt(same,aa.body.authorization.id)).status,409);
 // Partial or conflicting evidence cannot release stock.
 const another=await paid("DEMO referencia duplicada"),a2=await authorization(another);
 checked(a2.status,201);
 checked((await receipt(another,a2.body.authorization.id,{reference:"DEMO-DISBURSE-"+x.id})).status,409);
 checked({...await snapshot(another)},initial);
 const forms=await paid("DEMO formularios");
 const f1=await fetch(center+"/cancellation-reviews/"+forms.id+"/authorize-cash",{method:"POST",redirect:"manual",headers:{cookie:manager.cookie},body:new URLSearchParams({csrf:manager.csrf,confirmed:"yes",locationId:String(loc.id),amountMinor:"3000",reference:"DEMO-FORM-AUTH"})});checked(f1.status,303);
 const fRead=await human(queue+"?locationId="+loc.id,undefined,admin),fId=fRead.body.data.find((v:any)=>v.id===forms.id).cashAuthorization.id;
 const f2=await fetch(center+"/cancellation-reviews/"+forms.id+"/record-cash",{method:"POST",redirect:"manual",headers:{cookie:admin.cookie},body:new URLSearchParams({csrf:admin.csrf,confirmed:"yes",disbursed:"yes",disbursedOn:today(),locationId:String(loc.id),amountMinor:"3000",reference:"DEMO-FORM-REFUND",authorizationId:String(fId)})});checked(f2.status,303);
 checked((await snapshot(forms)).pay,"REFUNDED");
 assert((await page(admin)).includes("DEMO-FORM-REFUND"));n++;
 // New order may reserve exact released piece; no SALE or restocking was created.
 checked((await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:x.v,quantity:1}],customer:{name:"Cliente DEMO siguiente",phone:"00000000"}})).status,201);
 if(e.NODE_PATH){
  const ref=(x:any)=>({id:x.o.id,orderNumber:x.o.orderNumber,token:x.o.token,status:"READY",createdAt:x.o.createdAt,
    checkoutId:x.c.id,checkoutToken:x.c.token,paymentMethod:"CASH",paymentStatus:"PAID",grandTotalMinor:3000,currency:"HNL",fulfillmentId:x.f.id,fulfillmentToken:x.f.token,fulfillmentType:"STORE_PICKUP",fulfillmentStatus:"READY"});
  const webPort=String(Number(e.PORT)+1);
  launch(["node","web/storefront/server.js"],{...e,PORT:webPort,CATALOG_API_URL:api} as Record<string,string>);await ready("http://127.0.0.1:"+webPort+"/ready");
  const browser=Bun.spawn({cmd:["node","scripts/qa/paid-pickup-resolution-browser.cjs"],env:{...e,MR_BROWSER_REFS:JSON.stringify([ref(x),ref(another)])},stdout:"inherit",stderr:"inherit"});
  checked(await browser.exited,0);
 }
 console.log("PASS: paid cancellation exact receipt, separate authorization, pause, mixed old withdrawal, race, cash report, no SALE/restock, "+n+" checks");
 }
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
