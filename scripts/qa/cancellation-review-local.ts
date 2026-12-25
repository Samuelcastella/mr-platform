import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_cancel_review_demo"&&e.PGPASSWORD&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_cancel_review_demo")}finally{await root.close()}
const db=sql("mr_cancel_review_demo"),api=e.API_BASE_URL!,center="http://127.0.0.1:37893";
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
 const x=await readyPickup("DEMO retiro pagado");
 const old=await request("/v1/orders/"+x.o.id+"/cancel?token="+encodeURIComponent(x.o.token),{},"POST");
 assert.equal(old.status,409);assert.equal(old.body.error,"cancellation_requires_payment_review");
 if(e.MR_QA_BASELINE==="1"){
  const missing=await read(x);assert(!Object.hasOwn(missing.body,"review"));
  const delivery=await advance(x,"DELIVERED");assert.equal(delivery.status,200);
  console.log("BASELINE: customer cancellation 409, no persisted review, paid order delivered after attempted cancellation");
 }else{
  const snapshot=async(o:any)=>(await db`SELECT o.status AS ord,f.status AS ful,p.status AS pay,p.amount_minor,i.quantity,i.reserved,
    (SELECT count(*)::int FROM inventory_movements m WHERE m.variant_id=${o.v} AND m.movement_type='SALE') AS sales,
    (SELECT count(*)::int FROM return_cash_receipts rc JOIN return_cases r ON r.id=rc.return_case_id WHERE r.order_id=o.id) AS refunds
    FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN payments p ON p.order_id=o.id JOIN inventory i ON i.variant_id=${o.v} AND i.location_id=o.location_id WHERE o.id=${o.o.id}`)[0];
  assert.equal((await read(x,"wrong-token")).status,404);
  const initial=await read(x);assert(initial.body.canRequest);assert.equal(initial.body.review,null);
  const key=crypto.randomUUID(),payload={reasonCode:"CHANGED_MIND",confirmed:true};
  assert.equal((await post(x,{...payload,orderToken:"wrong-token"})).status,404);
  assert.equal((await post(x,{...payload,confirmed:false})).status,400);
  const dual=await Promise.all([post(x,payload,key),post(x,payload,key)]);
  assert.equal(dual.map(r=>r.status).sort().join(","),"200,201");
  const review=dual[0].body.review;assert.equal(review.status,"REQUESTED");assert.equal(dual[1].body.review.id,review.id);
  assert.equal((await post(x,{...payload,reasonCode:"OTHER"},key)).status,409);
  const aliasKey=crypto.randomUUID(),conflictKey=crypto.randomUUID();
  assert.equal((await post(x,payload,aliasKey)).status,200);
  assert.equal((await post(x,{...payload,reasonCode:"OTHER"},conflictKey)).status,409);
  assert.equal((await advance(x,"DELIVERED")).body.error,"cancellation_review_active");
  assert.equal((await request("/v1/internal/orders/"+x.o.id+"/status",{status:"COMPLETED"},"PATCH",true)).body.error,"cancellation_review_active");
  assert.deepEqual({...await snapshot(x)},{ord:"READY",ful:"READY",pay:"PAID",amount_minor:"3000",quantity:1,reserved:1,sales:0,refunds:0});
  const [n]=await db`SELECT count(*)::int AS n FROM cancellation_reviews WHERE order_id=${x.o.id}`;assert.equal(n.n,1);
  const email="demo-cancel-admin@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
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
  const queue="/v1/internal/cancellation-reviews",ack=queue+"/"+review.id+"/acknowledge";
  assert.equal((await human(queue+"?locationId="+loc.id,undefined,outsider)).status,403);
  assert.equal((await human(ack,{confirmed:true},outsider)).status,403);
  assert.equal((await human(ack,{confirmed:true},cashier)).status,403);
  assert.equal((await human(ack,{confirmed:true},manager,false)).status,403);
  assert.equal((await request(ack,{confirmed:true},"POST",true)).status,401);
  const q=await human(queue+"?locationId="+loc.id,undefined,manager);assert.equal(q.status,200);assert(q.body.data.some((r:any)=>r.id===review.id));
  const pane=await fetch(center+"/cancellation-reviews?locationId="+loc.id,{headers:{cookie:manager.cookie}});assert.equal(pane.status,200);assert((await pane.text()).includes("Iniciar revisión"));
  const form=new URLSearchParams({csrf:manager.csrf,confirmed:"yes",locationId:String(loc.id)});
  const submit=()=>fetch(center+"/cancellation-reviews/"+review.id+"/acknowledge",{method:"POST",redirect:"manual",headers:{cookie:manager.cookie},body:form});
  const both=await Promise.all([submit(),submit()]);assert(both.every(r=>r.status===303));
  const after=await read(x);assert.equal(after.body.review.status,"REVIEWING");assert.equal((await advance(x,"DELIVERED")).body.error,"cancellation_review_active");
  const fulfillHtml=await (await fetch(center+"/fulfillment",{headers:{cookie:admin.cookie}})).text();
  const card=fulfillHtml.match(new RegExp('<article id="fulfillment-'+x.f.id+'"[\\s\\S]*?</article>'))?.[0];assert(card?.includes("Revisión de cancelación activa")&&!card.includes(">DELIVERED<"));
  const withdraw={confirmed:true,reviewId:review.id};
  assert.equal((await post(x,withdraw,crypto.randomUUID(),"/withdraw")).status,200);
  assert.equal((await post(x,withdraw,crypto.randomUUID(),"/withdraw")).status,200);
  assert.equal((await read(x)).body.review.status,"WITHDRAWN");
  const delayed=await post(x,payload,aliasKey);assert.equal(delayed.status,200);assert.equal(delayed.body.review.status,"WITHDRAWN");
  assert.equal((await post(x,{...payload,reasonCode:"OTHER"},conflictKey)).status,409);
  assert.equal((await read(x)).body.review.status,"WITHDRAWN");
  // Reopen with a different key and reject an attempt to withdraw the newer review with the old ID.
  const again=await post(x,payload);assert.equal(again.status,201);
  assert.equal((await post(x,withdraw,crypto.randomUUID(),"/withdraw")).status,200);assert.equal((await read(x)).body.review.id,again.body.review.id);assert.equal((await read(x)).body.review.status,"REQUESTED");
  assert.equal((await post(x,{confirmed:true,reviewId:again.body.review.id},crypto.randomUUID(),"/withdraw")).status,200);
  assert.equal((await advance(x,"DELIVERED")).status,200);assert.equal((await advance(x,"DELIVERED")).status,409);
  assert.equal((await post(x,payload)).status,409);
  const finished=await snapshot(x);assert.equal(finished.sales,1);assert.equal(finished.refunds,0);
  const race=await readyPickup("DEMO carrera entrega");
  const simultaneous=await Promise.all([post(race,payload),advance(race,"DELIVERED")]);
  assert((simultaneous[0].status===201&&simultaneous[1].status===409)||(simultaneous[0].status===409&&simultaneous[1].status===200));
  const pending=await readyPickup("DEMO caja pendiente",false);
  assert.equal((await post(pending,payload)).status,201);
  const cash=await human("/v1/internal/web-pickup-cash/"+pending.o.id,{confirmed:true,amountMinor:3000,reference:"DEMO-HOLD"},manager);
  assert.equal(cash.status,409);assert.equal((await snapshot(pending)).pay,"PENDING");
  // Home delivery: same pause applies before dispatch, not after shipment.
  assert.equal((await request("/v1/internal/delivery-zones/"+encodeURIComponent("Cortés"),{serviceType:"LOCAL_DELIVERY",shippingMinor:6000,currency:"HNL",etaMinDays:1,etaMaxDays:2,provider:"MR"},"PUT",true)).status,200);
  const home=await order("DEMO entrega domicilio","CASH",true,"LOCAL_DELIVERY");assert.equal((await pay(home)).status,200);
  assert.equal((await post(home,payload)).status,201);
  assert.equal((await advance(home,"PREPARING")).body.error,"cancellation_review_active");
  const hr=(await read(home)).body.review;
  assert.equal((await post(home,{confirmed:true,reviewId:hr.id},crypto.randomUUID(),"/withdraw")).status,200);
  for(const status of ["PREPARING","READY"])assert.equal((await advance(home,status)).status,200);
  const h2=await post(home,payload);assert.equal(h2.status,201);
  assert.equal((await advance(home,"DISPATCHED")).body.error,"cancellation_review_active");
  assert.equal((await post(home,{confirmed:true,reviewId:h2.body.review.id},crypto.randomUUID(),"/withdraw")).status,200);
  assert.equal((await advance(home,"DISPATCHED")).status,200);
  assert.equal((await post(home,payload)).status,409);
  const homeRace=await order("DEMO carrera despacho","CASH",true,"LOCAL_DELIVERY");
  assert.equal((await pay(homeRace)).status,200);
  for(const status of ["PREPARING","READY"])assert.equal((await advance(homeRace,status)).status,200);
  const hrace=await Promise.all([post(homeRace,payload),advance(homeRace,"DISPATCHED")]);
  assert((hrace[0].status===201&&hrace[1].status===409)||(hrace[0].status===409&&hrace[1].status===200));
  const homeRaceState=await snapshot(homeRace);assert.equal(homeRaceState.sales,hrace[0].status===201?0:1);
  if(e.NODE_PATH){
   const mobile=await readyPickup("DEMO cancelación móvil"),ref={id:mobile.o.id,orderNumber:mobile.o.orderNumber,token:mobile.o.token,status:"READY",createdAt:mobile.o.createdAt,
    checkoutId:mobile.c.id,checkoutToken:mobile.c.token,paymentMethod:"CASH",paymentStatus:"PAID",grandTotalMinor:3000,currency:"HNL",fulfillmentId:mobile.f.id,fulfillmentToken:mobile.f.token,fulfillmentType:"STORE_PICKUP",fulfillmentStatus:"READY"};
   const [mobileProduct]=await db`SELECT product_id FROM product_variants WHERE id=${mobile.v}`;
   const photoKey=crypto.randomUUID();
   const [photo]=await db`INSERT INTO product_images(product_id,url,alt_text,sort_order,active) VALUES(${mobileProduct.product_id},${'/api/v1/catalog-photos/'+photoKey},'Foto DEMO',0,TRUE) RETURNING id`;
   await db`INSERT INTO catalog_photo_uploads(photo_key,image_id,mime,bytes) VALUES(${photoKey}::uuid,${photo.id},'image/png',decode('iVBORw0KGgoAAAANSUhEUgAAAAwAAAAMCAIAAADZF8uwAAAAFklEQVR4nGPsqU5mIASYCKoYVTQAigCH1wGCUP8JcgAAAABJRU5ErkJggg==','base64'))`;
   // The order snapshot must survive later catalog rename/repricing.
   await db`UPDATE products SET name='DEMO nombre nuevo' WHERE id=${mobileProduct.product_id}`;
   await db`UPDATE product_variants SET price=999 WHERE id=${mobile.v}`;
   const detail=await request('/v1/orders/'+mobile.o.id+'?token='+encodeURIComponent(mobile.o.token),undefined,'GET');
   assert.equal(detail.status,200);assert.equal(detail.body.order.items[0].productName,'DEMO cancelación móvil');
   assert.deepEqual(detail.body.order.items[0].variant,{size:'10',color:'Negro'});assert.equal(detail.body.order.items[0].unitPriceMinor,3000);assert.equal(detail.body.order.grandTotalMinor,3000);
   assert.equal(detail.body.order.pickupLocationName,'Puerto Cortés');
   assert.equal((await request('/v1/orders/'+mobile.o.id+'?token=wrong',undefined,'GET')).status,404);
   launch(["node","web/storefront/server.js"],{...e,PORT:"37892",CATALOG_API_URL:api} as Record<string,string>);await ready("http://127.0.0.1:37892/ready");
   const browser=Bun.spawn({cmd:["node","scripts/qa/cancellation-review-browser.cjs"],env:{...e,MR_BROWSER_REF:JSON.stringify(ref)},stdout:"inherit",stderr:"inherit"});
   assert.equal(await browser.exited,0);
   const [mr]=await db`SELECT count(*)::int n,min(status) status FROM cancellation_reviews WHERE order_id=${mobile.o.id}`;assert.equal(mr.n,1);assert.equal(mr.status,"WITHDRAWN");
   assert.equal((await snapshot(mobile)).pay,"PAID");assert.equal((await snapshot(mobile)).sales,0);assert.equal(Number((await snapshot(mobile)).reserved),1);
  }
  const [audits]=await db`SELECT count(*)::int n FROM audit_events WHERE action='cancellation_review.acknowledged' AND resource_id=${String(review.id)}`;assert.equal(audits.n,1);
  console.log("PASS: durable review, tokens and roles, unique request, payment/reservation intact, acknowledgment once, withdrawal and re-open, delivery race and cash hold");
 }
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
