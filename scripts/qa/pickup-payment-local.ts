import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_pickup_payment_demo"&&e.PGPASSWORD&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_pickup_payment_demo")}finally{await root.close()}
const db=sql("mr_pickup_payment_demo"),api=e.API_BASE_URL!,center="http://127.0.0.1:37893";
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
  const sku="DEMO-PICKUP-"+crypto.randomUUID();
  const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES(${name},${sku},'active','Ropa') RETURNING id`;
  const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},${sku},'10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},1,0)`;
  const o=(await request("/v1/orders",{channel:"WEB",locationId:Number(loc.id),items:[{variantId:Number(v.id),quantity:1}],customer:{name:"Cliente DEMO",phone:"00000000"}})).body.order;
  const f=withFulfillment?await request("/v1/fulfillments",{orderId:o.id,orderToken:o.token,type:"STORE_PICKUP"}):null;if(f)assert.equal(f.status,201);
  const c=await request("/v1/checkouts",{orderId:o.id,orderToken:o.token,paymentMethod:method,expectedAmountMinor:3000});assert.equal(c.status,201);
  return {o,f:f?.body.fulfillment,c:c.body.checkout,v:Number(v.id)};
 }
 const pay=(x:any)=>request("/v1/internal/payments/"+x.c.payment.id+"/status",{status:"PAID",reason:"DEMO efectivo recibido"},"PATCH",true);
 const snapshot=async(x:any)=>(await db`SELECT o.status AS ord,f.status AS ful,c.status AS chk,p.status AS pay,p.amount_minor,
     i.quantity,i.reserved,(SELECT count(*) FROM return_cash_receipts rc JOIN return_cases r ON r.id=rc.return_case_id WHERE r.order_id=o.id)::int AS refunds,
     (SELECT count(*) FROM inventory_movements m WHERE m.variant_id=${x.v} AND m.movement_type='SALE')::int AS sales
     FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN checkout_sessions c ON c.order_id=o.id JOIN payments p ON p.order_id=o.id
     JOIN inventory i ON i.variant_id=${x.v} AND i.location_id=o.location_id WHERE o.id=${x.o.id}`)[0];

 const advance=(x:any,status:string)=>request("/v1/internal/fulfillments/"+x.f.id+"/status",{status,reason:"DEMO retiro"},"PATCH",true);
 const direct=(x:any,status:string)=>request("/v1/internal/orders/"+x.o.id+"/status",{status,reason:"DEMO ruta directa"},"PATCH",true);
 async function readyPickup(name:string){
  const x=await order(name);
  for(const state of ["PREPARING","READY"])assert.equal((await advance(x,state)).status,200);
  return x;
 }
 const unpaid=await readyPickup("DEMO retiro impago");
 const bypass=await readyPickup("DEMO retiro ruta directa");
 const a=await advance(unpaid,"DELIVERED"), b=await direct(bypass,"COMPLETED");
 console.log("Unpaid pickup:",a.status,JSON.stringify(await snapshot(unpaid)));
 console.log("Direct order completion:",b.status,JSON.stringify(await snapshot(bypass)));
 if(e.MR_QA_BASELINE==="1"){
  for(const [x,res] of [[unpaid,a],[bypass,b]] as const){
   assert.equal(res.status,200);const state=await snapshot(x);
   assert.equal(state.pay,"PENDING");assert.equal(state.ord,"COMPLETED");
   assert.equal(Number(state.quantity),0);assert.equal(state.sales,1);
  }
  console.log("BASELINE: both paths consume stock without payment; direct completion leaves fulfillment READY");
 }else{
  assert.equal(a.status,409);assert.equal(a.body.error,"pickup_payment_required");
  assert.equal(b.status,409);assert.equal(b.body.error,"fulfillment_transition_required");
  for(const x of [unpaid,bypass]){
   const state=await snapshot(x);assert.equal(state.ord,"READY");assert.equal(state.ful,"READY");
   assert.equal(state.pay,"PENDING");assert.equal(Number(state.quantity),1);assert.equal(Number(state.reserved),1);assert.equal(state.sales,0);
  }
  assert.equal((await direct(bypass,"SHIPPED")).body.error,"fulfillment_transition_required");
  assert.equal((await advance(bypass,"DISPATCHED")).body.error,"pickup_dispatch_not_allowed");
  const fresh=await order("DEMO etapas coordinadas");
  assert.equal((await direct(fresh,"PROCESSING")).body.error,"fulfillment_transition_required");
  assert.equal((await advance(fresh,"PREPARING")).status,200);
  assert.equal((await direct(fresh,"READY")).body.error,"fulfillment_transition_required");
  assert.equal((await advance(fresh,"READY")).status,200);
  const email="demo-pickup-qa@example.test",password="QA-"+crypto.randomUUID()+"-9x!";
  assert.equal((await request("/v1/security/bootstrap",{email,password,displayName:"DEMO Operaciones"},"POST",true)).status,201);
  launch(["bun","--no-env-file","run","services/control-center/index.ts"],{...e,PORT:"37893",CATALOG_API_URL:api} as Record<string,string>);await ready(center+"/ready");
  const login=await fetch(center+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email,password})});assert.equal(login.status,303);
  const cookie=login.headers.getSetCookie().map(x=>x.split(";")[0]).join("; "),csrf=cookie.match(/mrcc_csrf=([^;]+)/)?.[1]||"";assert(csrf);
  const card=async(path:string,id:string)=>((await (await fetch(center+path,{headers:{cookie}})).text()).match(new RegExp('<article id="'+id+'"[\\s\\S]*?</article>'))?.[0]||"");
  const orderCard=await card("/orders","order-"+unpaid.o.id),deliveryCard=await card("/fulfillment","fulfillment-"+unpaid.f.id);
  assert(orderCard.includes("Continuar en Entregas")&&!orderCard.includes(">COMPLETED<"));
  assert(deliveryCard.includes("Retiro pendiente de pago confirmado")&&!deliveryCard.includes(">DELIVERED<")&&!deliveryCard.includes(">DISPATCHED<"));
  for(const [path,status,notice] of [["/orders/"+unpaid.o.id+"/status","COMPLETED","fulfillment_required"],["/fulfillment/"+unpaid.f.id+"/status","DELIVERED","pickup_payment_required"]]){
    const result=await fetch(center+path,{method:"POST",redirect:"manual",headers:{cookie},body:new URLSearchParams({csrf,status,reason:"DEMO"})});
    assert.equal(result.status,303);assert(result.headers.get("location")?.includes(notice));
  }
  console.log("PASS: real Control Center hides unsafe handoff and rejects crafted forms");
  assert.equal((await pay(unpaid)).status,200);
  assert((await card("/fulfillment","fulfillment-"+unpaid.f.id)).includes(">DELIVERED<"));
  // DEMO-only fault injection: paid record has wrong amount or currency.
  await db`UPDATE payments SET amount_minor=2900 WHERE id=${unpaid.c.payment.id}`;
  assert.equal((await advance(unpaid,"DELIVERED")).body.error,"pickup_payment_required");
  await db`UPDATE payments SET amount_minor=3000,currency='USD' WHERE id=${unpaid.c.payment.id}`;
  assert.equal((await advance(unpaid,"DELIVERED")).body.error,"pickup_payment_required");
  assert.equal((await snapshot(unpaid)).sales,0);
  await db`UPDATE payments SET currency='HNL' WHERE id=${unpaid.c.payment.id}`;
  const results=await Promise.all([advance(unpaid,"DELIVERED"),advance(unpaid,"DELIVERED")]);
  assert.equal(results.map(x=>x.status).sort().join(","),"200,409");
  const final=await snapshot(unpaid);
  assert.equal(final.pay,"PAID");assert.equal(final.ord,"COMPLETED");assert.equal(final.ful,"DELIVERED");
  assert.equal(Number(final.quantity),0);assert.equal(Number(final.reserved),0);assert.equal(final.sales,1);
  const only=await order("DEMO checkout sin entrega","CASH",false);
  for(const status of ["PROCESSING","READY"])assert.equal((await direct(only,status)).status,200);
  assert.equal((await direct(only,"COMPLETED")).body.error,"order_payment_required");
  assert.equal((await direct(only,"SHIPPED")).body.error,"order_payment_required");
  const [held]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${only.v}`;
  assert.equal(Number(held.quantity),1);assert.equal(Number(held.reserved),1);
  assert.equal((await pay(only)).status,200);assert.equal((await direct(only,"COMPLETED")).status,200);
  const [sold]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${only.v}`;
  assert.equal(Number(sold.quantity),0);assert.equal(Number(sold.reserved),0);
  console.log("PASS: unpaid and mismatched amount/currency blocked; direct path rejected; paid pickup consumes exactly once; order-only checkout also requires payment");
 }
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
