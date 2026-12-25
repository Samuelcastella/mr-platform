import {SQL} from "bun";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_web_cash_demo"&&e.PGPASSWORD&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_web_cash_demo")}finally{await root.close()}
const db=sql("mr_web_cash_demo"),api=e.API_BASE_URL!,center="http://127.0.0.1:37893";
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
 async function order(name:string,method="CASH",withFulfillment=true) {
  const sku="DEMO-WEB-CASH-"+crypto.randomUUID();
  const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES(${name},${sku},'active','Ropa') RETURNING id`;
  const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},${sku},'10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},1,0)`;
  const o=(await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:Number(v.id),quantity:1}],customer:{name:"Cliente DEMO",phone:"00000000"}})).body.order;
  const f=withFulfillment?await request("/v1/fulfillments",{orderId:o.id,orderToken:o.token,type:"STORE_PICKUP"}):null;if(f)assert.equal(f.status,201);
  const c=await request("/v1/checkouts",{orderId:o.id,orderToken:o.token,paymentMethod:method,expectedAmountMinor:3000});assert.equal(c.status,201);
  return {o,f:f?.body.fulfillment,c:c.body.checkout,v:Number(v.id)};
 }

 const advance=(x:any,status:string)=>request("/v1/internal/fulfillments/"+x.f.id+"/status",{status,reason:"DEMO retiro"},"PATCH",true);
 async function readyPickup(name:string,method="CASH"){
  const x=await order(name,method);
  for(const status of ["PREPARING","READY"])assert.equal((await advance(x,status)).status,200);
  return x;
 }
 const x=await readyPickup("DEMO web caja");
 const y=await readyPickup("DEMO web otra referencia");
 const transfer=await readyPickup("DEMO transferencia","BANK_TRANSFER");
 const email="demo-web-cash-admin@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
 assert.equal((await request("/v1/security/bootstrap",{email,password,displayName:"DEMO Operaciones"},"POST",true)).status,201);
 launch(["bun","--no-env-file","run","services/control-center/index.ts"],{...e,PORT:"37893",CATALOG_API_URL:api} as Record<string,string>);await ready(center+"/ready");
 async function login(email:string,password:string){
  const r=await fetch(center+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email,password})});assert.equal(r.status,303);
  const cookie=r.headers.getSetCookie().map(x=>x.split(";")[0]).join("; "),csrf=cookie.match(/mrcc_csrf=([^;]+)/)?.[1]||"",staffCookie=cookie.match(/mrstaff=([^;]+)/)?.[0]||"";assert(csrf&&staffCookie);
  return {cookie,csrf,staffCookie};
 }
 const admin=await login(email,password);
 const human=async(path:string,body?:any,s=admin,method="POST",csrf=true)=>{
   const r=await fetch(api+path,{method:body===undefined?"GET":method,headers:{cookie:s.staffCookie,"content-type":"application/json",...(csrf?{"x-csrf-token":s.csrf}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
   return {status:r.status,body:await r.json()};
 };
 const direct=await human("/v1/internal/payments/"+x.c.payment.id+"/status",{status:"PAID"},admin,"PATCH");
 const queue="/v1/internal/web-pickup-cash";
 const queueBefore=await human(queue);
 console.log("Generic human confirmation without evidence",direct.status,"dedicated queue",queueBefore.status);
 if(e.MR_QA_BASELINE==="1"){
  assert.equal(direct.status,200);assert(!Array.isArray(queueBefore.body.locations));
  const [p]=await db`SELECT status,external_reference FROM payments WHERE id=${x.c.payment.id}`;
  assert.equal(p.status,"PAID");assert.equal(p.external_reference,null);
  console.log("BASELINE: human generic payment PAID with no reference, dedicated queue absent");
 }else{
  assert.equal(direct.status,409);assert.equal(direct.body.error,"web_pickup_cash_receipt_required");assert.equal(queueBefore.status,200);
  async function staff(role:string,locationId:number){
   const email=role.toLowerCase()+crypto.randomUUID()+"@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
   const hash=await Bun.password.hash(password,{algorithm:"argon2id"});
   const [u]=await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status,email_verified_at) VALUES(${email},'DEMO Caja',${hash},'ACTIVE',NOW()) RETURNING id`;
   const [r]=await db`SELECT id FROM roles WHERE code=${role}`;
   await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type,scope_location_id) VALUES(${u.id},${r.id},'LOCATION',${locationId})`;
   return {...await login(email,password),email,password};
  }
  const [other]=await db`INSERT INTO locations(name,country_code,type,active) VALUES('DEMO otra caja','HN','store',TRUE) RETURNING id`;
  const cashier=await staff("CASHIER",Number(loc.id)),outsider=await staff("CASHIER",Number(other.id)),viewer=await staff("ANALYST",Number(loc.id));
  const details=(o:any)=>queue+"/"+o.o.id;
  const payload={confirmed:true,amountMinor:3000,reference:"DEMO-WEB-"+crypto.randomUUID()};
  assert.equal((await human(details(x),undefined,outsider)).status,403);
  assert.equal((await human(details(x),payload,outsider)).status,403);
  assert.equal((await human(details(x),payload,viewer)).status,403);
  assert.equal((await human(details(x),payload,cashier,"POST",false)).status,403);
  assert.equal((await request(details(x),payload,"POST",true)).status,401);
  assert.equal((await request(queue+"/999999999",payload,"POST",true)).status,401);
  assert.equal((await human(details(transfer),payload,cashier)).status,409);
  assert.equal((await human(details(x),{...payload,confirmed:false},cashier)).status,400);
  assert.equal((await human(details(x),{...payload,amountMinor:2900},cashier)).status,409);
  const [before]=await db`SELECT status FROM payments WHERE id=${x.c.payment.id}`;assert.equal(before.status,"PENDING");
  const page=await fetch(center+"/payments/web-pickup?locationId="+loc.id,{headers:{cookie:cashier.cookie}});assert.equal(page.status,200);const markup=await page.text();
  assert(markup.includes(x.o.orderNumber)&&markup.includes("Registrar efectivo recibido")&&!markup.includes(transfer.o.orderNumber));
  const form=new URLSearchParams({csrf:cashier.csrf,confirmed:"yes",amount:"30.00",reference:payload.reference});
  const send=()=>fetch(center+"/payments/web-pickup/"+x.o.id,{method:"POST",redirect:"manual",headers:{cookie:cashier.cookie},body:form});
  const two=await Promise.all([send(),send()]);assert(two.every(r=>r.status===303));
  const receipt=await human(details(x),undefined,cashier);assert.equal(receipt.body.receipt.amountMinor,3000);
  assert.equal((await human(details(x),{...payload,reference:"OTHER"},cashier)).status,409);
  assert.equal((await human(details(y),payload,cashier)).status,409);
  const [p]=await db`SELECT status,external_reference FROM payments WHERE id=${x.c.payment.id}`;
  assert.equal(p.status,"PAID");assert.equal(p.external_reference,payload.reference.toUpperCase());
  const [counts]=await db`SELECT (SELECT count(*)::int FROM web_pickup_cash_receipts WHERE payment_id=${x.c.payment.id}) AS receipts,
    (SELECT count(*)::int FROM payment_status_history WHERE payment_id=${x.c.payment.id} AND to_status='PAID') AS events,
    (SELECT count(*)::int FROM audit_events WHERE action='web_pickup.cash_recorded' AND resource_id=${String(x.o.id)}) AS audits`;
  assert.equal(counts.receipts,1);assert.equal(counts.events,1);assert.equal(counts.audits,1);
  const [inventory]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${x.v}`;assert.equal(Number(inventory.quantity),1);assert.equal(Number(inventory.reserved),1);
  const [ful]=await db`SELECT status FROM fulfillments WHERE id=${x.f.id}`;assert.equal(ful.status,"READY");
  const readback=await fetch(center+"/payments/web-pickup/"+x.o.id,{headers:{cookie:cashier.cookie}});assert.equal(readback.status,200);assert((await readback.text()).includes("Efectivo registrado"));
  const report=await human("/v1/internal/reports/cash-log?locationId="+loc.id);assert.equal(report.status,200);assert.equal(report.body.report.received_minor,"3000");assert.equal(report.body.report.received_count,"1");
  assert.equal((await advance(x,"DELIVERED")).status,200);
  assert.equal((await advance(x,"DELIVERED")).status,409);
  const [sold]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${x.v}`;assert.equal(Number(sold.quantity),0);assert.equal(Number(sold.reserved),0);
  const replay=await human(details(x),{...payload,reference:payload.reference.toLowerCase()},cashier);assert.equal(replay.status,200);
  // A true cross-order race on one reference has a single winner.
  const z=await readyPickup("DEMO otra orden concurrente"),q=await readyPickup("DEMO referencia concurrente");
  const shared={...payload,reference:"DEMO-RACE-"+crypto.randomUUID()};
  const race=await Promise.all([human(details(z),shared,cashier),human(details(q),shared,cashier)]);
  assert.equal(race.map(r=>r.status).sort().join(","),"201,409");
  const [raceCount]=await db`SELECT count(*)::int AS n FROM web_pickup_cash_receipts WHERE receipt_reference=${shared.reference.toUpperCase()}`;assert.equal(raceCount.n,1);
  const lost=await readyPickup("DEMO reserva incoherente");
  await db`UPDATE inventory_reservations SET status='RELEASED' WHERE order_id=${lost.o.id}`;
  assert.equal((await human(details(lost),{...payload,reference:"DEMO-OTHER"},cashier)).status,409);
  const historical=await readyPickup("DEMO registro técnico legado");
  assert.equal((await request("/v1/internal/payments/"+historical.c.payment.id+"/status",{status:"PAID",reason:"DEMO legacy"},"PATCH",true)).status,200);
  const legacy=await human(details(historical),undefined,cashier);assert.equal(legacy.body.canRecord,false);assert.equal(legacy.body.needsReview,true);assert.equal(legacy.body.receipt,null);
  assert.equal((await human(details(historical),{...payload,reference:"DEMO-HISTORICAL"},cashier)).status,409);
  const reviewed=await human("/v1/internal/reports/cash-log?locationId="+loc.id);
  assert.equal(reviewed.body.report.received_minor,"6000");assert.equal(reviewed.body.report.review_minor,"3000");
  console.log("PASS: legacy service payment remains separated for review, not documented cash");
  if(e.NODE_PATH){
   const dir=mkdtempSync(join(tmpdir(),"mr-web-cash-tls-"));let relay:ReturnType<typeof Bun.serve>|undefined;
   try{
    const cert=join(dir,"cert.pem"),key=join(dir,"key.pem");
    assert.equal(Bun.spawnSync(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1,DNS:localhost","-keyout",key,"-out",cert],{stdout:"ignore",stderr:"ignore"}).exitCode,0);
    relay=Bun.serve({hostname:"127.0.0.1",port:0,tls:{key:Bun.file(key),cert:Bun.file(cert)},fetch(req){const u=new URL(req.url);return fetch(center+u.pathname+u.search,{method:req.method,headers:req.headers,body:req.body,redirect:"manual"})}});
    const child=Bun.spawn({cmd:["node","scripts/qa/web-pickup-cash-browser.cjs"],env:{...e,MR_QA_WEB_CASH_ORIGIN:"https://127.0.0.1:"+relay.port,MR_QA_WEB_CASH_EMAIL:cashier.email,MR_QA_WEB_CASH_PASSWORD:cashier.password,MR_QA_WEB_CASH_LOCATION:String(loc.id),MR_QA_WEB_CASH_ORDER:String(y.o.id),MR_QA_WEB_CASH_REFERENCE:"DEMO-BROWSER-"+crypto.randomUUID()},stdout:"inherit",stderr:"inherit"});
    assert.equal(await child.exited,0);
   }finally{relay?.stop(true);rmSync(dir,{recursive:true,force:true})}
   const browserReport=await human("/v1/internal/reports/cash-log?locationId="+loc.id);assert.equal(browserReport.body.report.received_minor,"9000");assert.equal(browserReport.body.report.received_count,"3");
   const [unchanged]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${y.v}`;assert.equal(Number(unchanged.quantity),1);assert.equal(Number(unchanged.reserved),1);
  }
  console.log("PASS: scoped cashier, CSRF, service denial, transfer exclusion, exact receipt, double submit and cross-order duplicate, one cash ledger entry per receipt, cross-order race, invalid reservation, separate handoff");
 }
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
