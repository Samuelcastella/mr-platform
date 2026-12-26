import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGDATABASE===(e.MR_ADDRESS_REVIEW_OFF==="1"?"mr_address_review_off_demo":"mr_address_review_demo")&&e.PGPASSWORD&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE "+e.PGDATABASE)}finally{await root.close()}
const db=sql(e.PGDATABASE!),api=e.API_BASE_URL!,center="http://127.0.0.1:37893";
const children:ReturnType<typeof Bun.spawn>[]=[];
const launch=(cmd:string[],env:Record<string,string>)=>{const p=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});children.push(p);return p};
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup");}
async function request(path:string,body?:any,method="POST",staff=false,key=crypto.randomUUID()){
 const r=await fetch(api+path,{method,headers:{"content-type":"application/json","idempotency-key":key,...(staff?{"x-internal-key":e.INTERNAL_API_TOKEN!}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,body:await r.json()};
}
try{
 launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e,ENABLE_WEB_ADDRESS_REVIEW:e.MR_ADDRESS_REVIEW_OFF==="1"?"false":"true"} as Record<string,string>);await ready(api+"/ready");
 const [loc]=await db`SELECT id FROM locations WHERE active ORDER BY id LIMIT 1`;
 await db`INSERT INTO delivery_zones(department,service_type,active,shipping_minor,currency,eta_min_days,eta_max_days,provider) VALUES('Cortés','LOCAL_DELIVERY',TRUE,6000,'HNL',1,2,'DEMO') ON CONFLICT(department,service_type) DO UPDATE SET active=TRUE,shipping_minor=6000,currency='HNL',eta_min_days=1,eta_max_days=2,provider='DEMO'`;
 async function order(name:string,type="LOCAL_DELIVERY"){
  const sku="DEMO-ADDRESS-"+crypto.randomUUID();
  const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES(${name},${sku},'active','Ropa') RETURNING id`;
  const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},${sku},'10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},1,0)`;
  const orderResult=await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:Number(v.id),quantity:1}],customer:{name:"Cliente DEMO",phone:"00000000"}});
  assert.equal(orderResult.status,201);const o=orderResult.body.order;
  const f=await request("/v1/fulfillments",{orderId:o.id,orderToken:o.token,type,...(type==="STORE_PICKUP"?{}:{department:"Cortés",municipality:"Puerto Cortés",addressLine:"Dirección DEMO original",recipientName:"Cliente DEMO",recipientPhone:"00000000"})});assert.equal(f.status,201);
  const c=await request("/v1/checkouts",{orderId:o.id,orderToken:o.token,paymentMethod:"CASH",expectedAmountMinor:type==="STORE_PICKUP"?3000:9000});assert.equal(c.status,201);
  return {o,f:f.body.fulfillment,c:c.body.checkout,v:Number(v.id)};
 }
 const route=(x:any)=>"/v1/orders/"+x.o.id+"/address-review";
 const payload={confirmed:true,department:"Cortés",municipality:"Puerto Cortés",addressLine:"Dirección DEMO corregida <prueba>",addressReference:"Referencia DEMO"};
 const post=(x:any,b:any=payload,key=crypto.randomUUID(),suffix="")=>request(route(x)+suffix,{orderToken:x.o.token,...b},"POST",false,key);
 const read=(x:any,token=x.o.token)=>request(route(x)+"?token="+encodeURIComponent(token),undefined,"GET");
 const advance=(x:any,status:string)=>request("/v1/internal/fulfillments/"+x.f.id+"/status",{status,reason:"DEMO dirección"},"PATCH",true);
 const saved=async(x:any)=>(await db`SELECT o.status,o.grand_total_minor,f.status AS fulfillment_status,f.address_line,p.status AS payment_status,p.amount_minor,i.quantity,i.reserved FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN payments p ON p.order_id=o.id JOIN inventory i ON i.variant_id=${x.v} AND i.location_id=o.location_id WHERE o.id=${x.o.id}`)[0];
 const x=await order("DEMO dirección"),original=await saved(x);
 if(e.MR_ADDRESS_REVIEW_OFF==="1"){assert.equal((await read(x)).body.canRequest,false);assert.equal((await post(x)).status,409);assert.equal((await advance(x,"PREPARING")).status,200);console.log("PASS: feature OFF, original path remains usable");}
 else{
 assert.equal((await read(x,"wrong")).status,404);
 assert.equal((await read(x)).body.canRequest,true);
 assert.equal((await post(x,{...payload,confirmed:false})).status,400);
 assert.equal((await post(x,{...payload,department:"Inventado"})).status,400);
 assert.equal((await post(x,{...payload,orderToken:"wrong"})).status,404);
 const pickup=await order("DEMO retiro","STORE_PICKUP");assert.equal((await post(pickup)).status,409);
 assert.equal((await read(x,pickup.o.token)).status,404);
 const cancelled=await order("DEMO revisión cancelación previa");
 assert.equal((await request("/v1/orders/"+cancelled.o.id+"/cancellation-review",{orderToken:cancelled.o.token,confirmed:true,reasonCode:"ORDER_ERROR"})).status,201);
 assert.equal((await post(cancelled)).status,409);
 const key=crypto.randomUUID(),dual=await Promise.all([post(x,payload,key),post(x,payload,key)]);
 assert.deepEqual(dual.map(y=>y.status).sort(),[200,201]);
 assert.equal((await post(x,{...payload,addressLine:"Otra dirección DEMO"},key)).status,409);
 const conflict=crypto.randomUUID();assert.equal((await post(x,payload,conflict)).status,409);
 const review=dual[0].body.review;assert.equal(review.status,"REQUESTED");
 assert.equal((await advance(x,"PREPARING")).body.error,"address_review_active");
 assert.equal((await request("/v1/internal/orders/"+x.o.id+"/status",{status:"PROCESSING"},"PATCH",true)).body.error,"address_review_active");
 assert.equal((await request("/v1/orders/"+x.o.id+"/cancellation-review",{orderToken:x.o.token,confirmed:true,reasonCode:"ORDER_ERROR"})).status,409);
 assert.equal((await request("/v1/orders/"+x.o.id+"/cancellation-review?token="+encodeURIComponent(x.o.token),undefined,"GET")).body.canRequest,false);
 assert.deepEqual(await saved(x),original);
 const email="demo-address-admin@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
 assert.equal((await request("/v1/security/bootstrap",{email,password,displayName:"DEMO Operaciones"},"POST",true)).status,201);
 launch(["bun","--no-env-file","run","services/control-center/index.ts"],{...e,PORT:"37893",CATALOG_API_URL:api} as Record<string,string>);await ready(center+"/ready");
 async function login(email:string,password:string){
  const r=await fetch(center+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email,password})});assert.equal(r.status,303);
  const cookie=r.headers.getSetCookie().map(x=>x.split(";")[0]).join("; "),csrf=cookie.match(/mrcc_csrf=([^;]+)/)?.[1]||"",staffCookie=cookie.match(/mrstaff=([^;]+)/)?.[0]||"";assert(csrf&&staffCookie);
  return {cookie,csrf,staffCookie};
 }
 const admin=await login(email,password);
 async function staff(role:string,locationId:number){
  const email=role.toLowerCase()+crypto.randomUUID()+"@example.test",password="QA-"+crypto.randomUUID()+"-9x!",hash=await Bun.password.hash(password,{algorithm:"argon2id"});
  const [u]=await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status,email_verified_at) VALUES(${email},'DEMO revisión',${hash},'ACTIVE',NOW()) RETURNING id`;
  const [r]=await db`SELECT id FROM roles WHERE code=${role}`;
  await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type,scope_location_id) VALUES(${u.id},${r.id},'LOCATION',${locationId})`;
  return login(email,password);
 }
 const [other]=await db`INSERT INTO locations(name,country_code,type,active) VALUES('DEMO otra dirección','HN','store',TRUE) RETURNING id`;
 const manager=await staff("MANAGER",Number(loc.id)),outsider=await staff("MANAGER",Number(other.id)),cashier=await staff("CASHIER",Number(loc.id));
 const human=async(path:string,b?:any,s=admin,csrf=true)=>{
   const r=await fetch(api+path,{method:b===undefined?"GET":"POST",headers:{cookie:s.staffCookie,"content-type":"application/json",...(csrf?{"x-csrf-token":s.csrf}:{})},...(b===undefined?{}:{body:JSON.stringify(b)})});return {status:r.status,body:await r.json()};
 };
 const base="/v1/internal/address-reviews",item=base+"/"+review.id;
 assert.equal((await human(base+"?locationId="+loc.id,undefined,outsider)).status,403);
 assert.equal((await human(item,undefined,outsider)).status,404);
 assert.equal((await human(item+"/review",{confirmed:true},cashier)).status,404);
 assert.equal((await human(item+"/review",{confirmed:true},manager,false)).status,403);
 assert.equal((await request(item+"/review",{confirmed:true},"POST",true)).status,401);
 const list=await human(base+"?locationId="+loc.id,undefined,manager);assert.equal(list.status,200);assert(!JSON.stringify(list.body).includes("Dirección DEMO original"));
 const detail=await human(item,undefined,manager);assert.equal(detail.body.review.originalDestination.addressLine,"Dirección DEMO original");
 const pane=await fetch(center+"/address-reviews?locationId="+loc.id+"&reviewId="+review.id,{headers:{cookie:manager.cookie}});assert.equal(pane.status,200);const html=await pane.text();assert(html.includes("Iniciar revisión"));assert(html.includes("&lt;prueba&gt;"));assert(!html.includes("<prueba>"));
 const form=new URLSearchParams({csrf:manager.csrf,confirmed:"yes",locationId:String(loc.id)});
 const act=await fetch(center+"/address-reviews/"+review.id+"/review",{method:"POST",redirect:"manual",headers:{cookie:manager.cookie},body:form});assert.equal(act.status,303);
 const after=await read(x);assert.equal(after.body.review.status,"REVIEWING");
 assert.equal((await human(item+"/reject",{confirmed:true},manager)).status,409);
 assert.equal((await advance(x,"PREPARING")).status,409);
 assert.equal((await post(x,{confirmed:true,reviewId:review.id},crypto.randomUUID(),"/withdraw")).status,200);
 assert.equal((await post(x,payload,conflict)).status,409);
 assert.equal((await post(x,payload,key)).status,200);
 assert.deepEqual(await saved(x),original);
 await db`UPDATE delivery_zones SET shipping_minor=7000 WHERE department='Cortés' AND service_type='LOCAL_DELIVERY'`;
 const changed=await post(x,{...payload,addressLine:"DEMO cambio precio"});assert.equal(changed.status,201);assert.equal(changed.body.review.version,2);
 const second=base+"/"+changed.body.review.id;
 assert.equal((await human(second+"/review",{confirmed:true},manager)).body.review.status,"NEEDS_CUSTOMER_RECONFIRMATION");
 assert.equal((await human(second+"/reject",{confirmed:true,originalDestinationVerified:true},manager)).body.review.status,"REJECTED");
 assert.deepEqual(await saved(x),original);
 await db`UPDATE delivery_zones SET shipping_minor=6000 WHERE department='Cortés' AND service_type='LOCAL_DELIVERY'`;
 assert.equal((await advance(x,"PREPARING")).status,200);
 assert.equal((await advance(x,"READY")).status,200);
 const paid=await request("/v1/internal/payments/"+x.c.payment.id+"/status",{status:"PAID",reason:"DEMO pago"},"PATCH",true);assert.equal(paid.status,200);
 const race=await Promise.all([post(x),advance(x,"DISPATCHED")]);assert((race[0].status===201&&race[1].status===409)||(race[0].status===409&&race[1].status===200));
 if(race[0].status===201){assert.equal((await post(x,{confirmed:true,reviewId:race[0].body.review.id},crypto.randomUUID(),"/withdraw")).status,200);assert.equal((await advance(x,"DISPATCHED")).status,200)}
 assert.equal((await post(x)).status,409);
 const hist=await db`SELECT status FROM address_review_events WHERE review_id=${review.id} ORDER BY id`;
 assert.deepEqual(hist.map((r:any)=>r.status),["REQUESTED","REVIEWING","WITHDRAWN"]);
 if(e.NODE_PATH){
  const mobile=await order("DEMO dirección móvil"),ref={id:mobile.o.id,orderNumber:mobile.o.orderNumber,token:mobile.o.token,status:"CONFIRMED",createdAt:mobile.o.createdAt,checkoutId:mobile.c.id,checkoutToken:mobile.c.token,paymentMethod:"CASH",paymentStatus:"PENDING",grandTotalMinor:9000,currency:"HNL",fulfillmentId:mobile.f.id,fulfillmentToken:mobile.f.token,fulfillmentType:"LOCAL_DELIVERY",fulfillmentStatus:"PENDING"};
  const before=await saved(mobile);
  launch(["node","web/storefront/server.js"],{...e,PORT:"37892",CATALOG_API_URL:api} as Record<string,string>);await ready("http://127.0.0.1:37892/ready");
  const browser=Bun.spawn({cmd:["node","scripts/qa/address-review-browser.cjs"],env:{...e,MR_BROWSER_REF:JSON.stringify(ref)},stdout:"inherit",stderr:"inherit"});assert.equal(await browser.exited,0);
  assert.equal((await read(mobile)).body.review.status,"WITHDRAWN");assert.deepEqual(await saved(mobile),before);
 }
 console.log("PASS: token, duplicate, role/location/CSRF, quote changed, original history, mutual exclusion and dispatch race, unchanged money and inventory");
 }
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
