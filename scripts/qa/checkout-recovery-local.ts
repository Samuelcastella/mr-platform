import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_recovery_demo"&&e.PGPASSWORD&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_recovery_demo")}finally{await root.close()}
const db=sql("mr_recovery_demo"),api=e.API_BASE_URL!,store="http://127.0.0.1:37892";
const children:ReturnType<typeof Bun.spawn>[]=[];
const launch=(cmd:string[],env:Record<string,string>)=>{const p=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});children.push(p);return p};
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup");}
const post=async(path:string,body:any)=>{const r=await fetch(api+path,{method:"POST",headers:{"content-type":"application/json","idempotency-key":crypto.randomUUID()},body:JSON.stringify(body)});return {status:r.status,body:await r.json()}};
try{
 launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e} as Record<string,string>);await ready(api+"/ready");
 launch(["node","web/storefront/server.js"],{PATH:e.PATH!,PORT:"37892",CATALOG_API_URL:api});await ready(store+"/ready");
 const [loc]=await db`SELECT id FROM locations WHERE active ORDER BY id LIMIT 1`;
 const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES('Prenda DEMO recuperación','demo-recovery','active','Ropa') RETURNING id`;
 const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},'DEMO-RECOVERY-10','10','Negro',30,'HNL',TRUE) RETURNING id`;
 await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},10,0)`;
 // First reproduce hard failure in the original candidate: an order timed out after fulfillment commit.
 const make=async(name:string)=>(await post("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:Number(v.id),quantity:1}],customer:{name,phone:"00000000"}})).body.order;
 const past=async(id:number)=>{const rows=await db`UPDATE inventory_reservations SET expires_at=NOW()-INTERVAL '1 minute' WHERE order_id=${id} AND status='ACTIVE' RETURNING id`;assert.equal(rows.length,1)};
 const o=await make("DEMO venció después de entrega");
 const f=await post("/v1/fulfillments",{orderId:o.id,orderToken:o.token,type:"STORE_PICKUP"});assert.equal(f.status,201);
 await past(o.id);
 // Two workers may see the same expired order; only one commits cancellation.
 const wake=()=>fetch(api+"/v1/internal/reservations/expire",{method:"POST",headers:{"x-internal-key":e.INTERNAL_API_TOKEN!}});
 const wakes=await Promise.all([wake(),wake()]);assert(wakes.every(r=>r.ok));
 assert.equal((await Promise.all(wakes.map(r=>r.json()))).reduce((sum,r)=>sum+Number(r.expired),0),1);
 const read=await fetch(api+"/v1/orders/"+o.id+"?token="+encodeURIComponent(o.token));assert.equal((await read.json()).order.status,"CANCELLED");
 const [abandoned]=await db`SELECT status FROM fulfillments WHERE order_id=${o.id}`;
 console.log("Expired after committed fulfillment:",abandoned.status);
 if(e.MR_QA_BASELINE==="1"){assert.equal(abandoned.status,"PENDING");console.log("BASELINE: order cancelled and fulfillment still PENDING");}else{
 assert.equal(abandoned.status,"CANCELLED");
 const [counts]=await db`SELECT (SELECT count(*) FROM fulfillment_status_history WHERE fulfillment_id=${f.body.fulfillment.id} AND to_status='CANCELLED')::int AS history,(SELECT count(*) FROM fulfillment_tracking_events WHERE fulfillment_id=${f.body.fulfillment.id} AND status='CANCELLED')::int AS tracking,(SELECT count(*) FROM payments WHERE order_id=${o.id})::int AS payments`;
 assert.deepEqual({...counts},{history:1,tracking:1,payments:0});
 // A late fulfillment request before the sweeper sees an expired reservation must not create anything.
 const late=await make("DEMO solicitud de entrega tardía");await past(late.id);
 const lateF=await post("/v1/fulfillments",{orderId:late.id,orderToken:late.token,type:"STORE_PICKUP"});assert.equal(lateF.status,409);assert.equal(lateF.body.error,"reservation_expired");
 const [lateRow]=await db`SELECT status,(SELECT count(*) FROM fulfillments WHERE order_id=${late.id})::int AS f FROM orders WHERE id=${late.id}`;assert.equal(lateRow.status,"CANCELLED");assert.equal(lateRow.f,0);
 const latePay=await make("DEMO solicitud pago tardía");const latePayF=await post("/v1/fulfillments",{orderId:latePay.id,orderToken:latePay.token,type:"STORE_PICKUP"});assert.equal(latePayF.status,201);await past(latePay.id);
 const gone=await post("/v1/checkouts",{orderId:latePay.id,orderToken:latePay.token,paymentMethod:"CASH",expectedAmountMinor:3000});assert.equal(gone.status,409);assert.equal(gone.body.error,"reservation_expired");
 const [goneRow]=await db`SELECT o.status,f.status AS fulfillment,(SELECT count(*) FROM payments WHERE order_id=${latePay.id})::int AS payments FROM orders o JOIN fulfillments f ON f.order_id=o.id WHERE o.id=${latePay.id}`;assert.deepEqual({...goneRow},{status:"CANCELLED",fulfillment:"CANCELLED",payments:0});
 const c=await make("DEMO cancelación sin checkout");const cf=await post("/v1/fulfillments",{orderId:c.id,orderToken:c.token,type:"STORE_PICKUP"});assert.equal(cf.status,201);
 const cancel=await fetch(api+"/v1/orders/"+c.id+"/cancel?token="+encodeURIComponent(c.token),{method:"POST"});assert.equal(cancel.status,200);
 assert.equal((await db`SELECT status FROM fulfillments WHERE order_id=${c.id}`)[0].status,"CANCELLED");
 assert.equal(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${v.id}`)[0].reserved),0);
 console.log("PASS: four abandoned/expired reservations released, no payment or active fulfillment");
 const race=await make("DEMO carrera cancelar entrega");const rf=await post("/v1/fulfillments",{orderId:race.id,orderToken:race.token,type:"STORE_PICKUP"});assert.equal(rf.status,201);await past(race.id);
 const compete=()=>fetch(api+"/v1/internal/fulfillments/"+rf.body.fulfillment.id+"/status",{method:"PATCH",headers:{"content-type":"application/json","x-internal-key":e.INTERNAL_API_TOKEN!},body:JSON.stringify({status:"CANCELLED",reason:"DEMO carrera"})});
 const [sweep,manual]=await Promise.all([wake(),compete()]);assert(sweep.ok);assert([200,409].includes(manual.status));
 const [rr]=await db`SELECT o.status,f.status AS fulfillment,(SELECT count(*) FROM order_status_history WHERE order_id=o.id AND to_status='CANCELLED')::int AS orders,(SELECT count(*) FROM fulfillment_status_history WHERE fulfillment_id=f.id AND to_status='CANCELLED')::int AS fulfillments FROM orders o JOIN fulfillments f ON f.order_id=o.id WHERE o.id=${race.id}`;
 assert.deepEqual({...rr},{status:"CANCELLED",fulfillment:"CANCELLED",orders:1,fulfillments:1});
 assert.equal(Number((await db`SELECT reserved FROM inventory WHERE variant_id=${v.id}`)[0].reserved),0);
 console.log("PASS: concurrent manual cancellation/expiry has one terminal history each");

 const browser=launch(["node","scripts/qa/checkout-recovery-browser.cjs"],{...e,MR_QA_VARIANT:String(v.id)} as Record<string,string>);
 assert.equal(await browser.exited,0);
 const rows=await db`SELECT o.customer_name,o.status,o.grand_total_minor,(SELECT count(*) FROM fulfillments WHERE order_id=o.id)::int AS f,(SELECT count(*) FROM checkout_sessions WHERE order_id=o.id)::int AS c,(SELECT count(*) FROM payments WHERE order_id=o.id AND status='PENDING')::int AS p,(SELECT count(*) FROM inventory_reservations WHERE order_id=o.id AND status='ACTIVE')::int AS r FROM orders o WHERE o.customer_name IN ('DEMO corte entrega','DEMO corte checkout') ORDER BY o.id`;
 assert.equal(rows.length,2);for(const r of rows){assert.equal(r.status,"CONFIRMED");assert.equal(Number(r.grand_total_minor),3000);assert.equal(r.f,1);assert.equal(r.c,1);assert.equal(r.p,1);assert.equal(r.r,1)}
 assert.equal((await db`SELECT count(*)::int AS n FROM inventory_movements WHERE movement_type='SALE'`)[0].n,0);
 console.log("PASS: two interrupted orders recovered exactly once, each payment PENDING and zero SALE");
}
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
