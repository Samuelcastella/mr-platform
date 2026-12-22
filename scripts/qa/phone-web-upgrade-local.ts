// Run seed -> candidate -> verify-old in the same dedicated, disposable database.
import { SQL } from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1" && e.PGPORT==="55678" &&
 e.PGDATABASE==="mr_upgrade_demo" && e.PGUSER==="mr_demo" && e.PGPASSWORD &&
 e.API_BASE_URL==="http://127.0.0.1:37891" && e.ALLOW_DESTRUCTIVE_TEST_DB==="true" &&
 !e.DATABASE_URL && !e.FINANCING_DATABASE_URL && !e.CATALOG_API_URL && !e.RAILWAY_ENVIRONMENT_ID,
 "Refusing non-isolated database or API");
const db=new SQL({hostname:e.PGHOST,port:55678,username:e.PGUSER,password:e.PGPASSWORD,database:e.PGDATABASE,tls:false,max:5});
const [identity]=await db`SELECT current_database() AS name,current_user AS username,current_setting('server_version_num') AS version`;
assert(identity.name==="mr_upgrade_demo" && identity.username==="mr_demo" && String(identity.version).startsWith("18"));
let checks=0;
function ok(value:unknown, label:string){assert(value,label); checks++; console.log("ok",label);}
async function api(path:string,method="GET",body?:any,headers:Record<string,string>={}){
 const response=await fetch(e.API_BASE_URL+path,{method,headers:{"content-type":"application/json",...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:response.status,body:await response.json()};
}
const ids=["CANCEL","EXPIRE"];
async function order(suffix:string){
 const [o]=await db`SELECT id, public_token, channel, status, grand_total_minor FROM orders WHERE idempotency_key=${"DEMO-phone-"+suffix}`;
 assert(o);return o;
}
async function variant(suffix:string){
 const [v]=await db`SELECT v.id, i.location_id, i.quantity,i.reserved FROM product_variants v JOIN inventory i ON i.variant_id=v.id WHERE v.sku=${"DEMO-PHONE-"+suffix}`;
 assert(v);return v;
}
async function create(channel:string,key:string,variantId:number){
 return api("/v1/orders","POST",{channel,customer:{name:"Cliente DEMO",phone:"0000-0000"},items:[{variantId,quantity:1}]},{"idempotency-key":key});
}
async function catalogCheck(suffix:string,available:number){
 const v=await variant(suffix);
 const result=await api("/v1/products?status=active");
 const item=result.body.data?.flatMap((p:any)=>p.variants||[]).find((p:any)=>Number(p.id)===Number(v.id));
 ok(result.status===200 && item?.available===available,"catalog availability "+suffix+" "+available);
}
async function inspect(suffix:string,closed:boolean){
 const o=await order(suffix),v=await variant(suffix);
 const result=await api("/v1/orders/"+o.id+"?token="+encodeURIComponent(o.public_token));
 ok(o.channel==="PHONE" && Number(o.grand_total_minor)===3000 && result.status===200 &&
 result.body.order?.items?.[0]?.sku==="DEMO-PHONE-"+suffix &&
 result.body.order?.items?.[0]?.unitPriceMinor===3000 &&
 result.body.order?.items?.[0]?.quantity===1,"historical PHONE L30 "+suffix);
 ok(o.status===(closed?"CANCELLED":"PENDING_CONFIRMATION") && result.body.order?.status===o.status,"order status "+suffix);
 const reservations=await db`SELECT status FROM inventory_reservations WHERE order_id=${o.id}`;
 ok(reservations.length===1 && reservations[0].status===(closed?(suffix==="EXPIRE"?"EXPIRED":"RELEASED"):"ACTIVE"),"single reservation "+suffix);
 ok(Number(v.quantity)===1 && Number(v.reserved)===(closed?0:1),"physical/reserved "+suffix);
 const [counts]=await db`SELECT (SELECT count(*) FROM payments WHERE order_id=${o.id})::int AS payments,
 (SELECT count(*) FROM inventory_movements WHERE reference=${"order:"+o.id} AND movement_type='SALE')::int AS sales,
 (SELECT count(*) FROM order_status_history WHERE order_id=${o.id} AND to_status='CANCELLED')::int AS closures`;
 ok(counts.payments===0 && counts.sales===0 && counts.closures===(closed?1:0),"no payment or sale, unique closure "+suffix);
 await catalogCheck(suffix,closed?1:0);
}
try {
 const phase=process.argv[2];
 if(phase==="seed"){
  const [existing]=await db`SELECT count(*)::int AS n FROM orders`;
  assert(existing.n===0,"seed requires fresh fixture");
  const [loc]=await db`SELECT id FROM locations WHERE type='store' AND active ORDER BY id LIMIT 1`;
  const [product]=await db`INSERT INTO products(name,slug,category,status) VALUES('Prenda DEMO teléfono','demo-phone-upgrade','Ropa','active') RETURNING id`;
  for(const suffix of ids){
   const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${product.id},${"DEMO-PHONE-"+suffix},'10',${suffix},30,'HNL',TRUE) RETURNING id`;
   await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},1,0)`;
   ok((await create("PHONE","DEMO-phone-"+suffix,Number(v.id))).status===201,"seed PHONE "+suffix);
   await inspect(suffix,false);
  }
 }else if(phase==="candidate"){
  for(const suffix of ids){
   await inspect(suffix,false);
   const v=await variant(suffix);
   const missed=await create("WEB","DEMO-web-"+suffix,Number(v.id));
   ok(missed.status===409 && missed.body.error==="insufficient_stock","WEB prevented oversell "+suffix);
  }
  const a=await order("CANCEL");
  const cancel=()=>api("/v1/orders/"+a.id+"/cancel?token="+encodeURIComponent(a.public_token),"POST",{});
  ok((await cancel()).status===200,"phone cancellation");
  await cancel(); // invariant below, independent of replay status code
  const b=await order("EXPIRE");
  await db`UPDATE inventory_reservations SET expires_at=NOW()-INTERVAL '1 minute' WHERE order_id=${b.id} AND status='ACTIVE'`;
  const expire=()=>api("/v1/internal/reservations/expire","POST",undefined,{"x-internal-key":e.INTERNAL_API_TOKEN!});
  const results=await Promise.all([expire(),expire()]);
  ok(results.every(r=>r.status===200)&&results.reduce((total,r)=>total+Number(r.body.expired),0)===1,"expiry workers release exactly once");
  for(const suffix of ids)await inspect(suffix,true);
 }else if(phase==="verify-old"){
  for(const suffix of ids)await inspect(suffix,true);
 }else throw new Error("Unknown phase");
 const [count]=await db`SELECT count(*)::int AS n FROM orders`;
 ok(count.n===2,"only two DEMO phone orders; no ghost web order");
 console.log("PASS",phase,checks);
} finally {await db.close();}
