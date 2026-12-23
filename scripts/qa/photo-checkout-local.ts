import {SQL} from "bun";
import assert from "node:assert/strict";
import {demoPNGs} from "./photo-checkout-fixture";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGPASSWORD&&e.PGDATABASE==="mr_browser_demo"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"Refusing non-demo environment");
const connect=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=connect("postgres");
try{
 const [identity]=await root`SELECT current_user AS username,current_database() AS name,current_setting('server_version_num') AS version`;
 assert(identity.username==="mr_demo"&&identity.name==="postgres"&&String(identity.version).startsWith("18"));
 await root.unsafe("CREATE DATABASE mr_browser_demo");
}finally{await root.close()}
const db=connect("mr_browser_demo");
const api=e.API_BASE_URL,center="http://127.0.0.1:37893",store="http://127.0.0.1:37892";
const children:ReturnType<typeof Bun.spawn>[]=[];
function launch(cmd:string[],env:Record<string,string>){
 const p=Bun.spawn(cmd,{env,stdout:cmd[1]==="scripts/qa/photo-checkout-browser.cjs"?"inherit":"ignore",stderr:"inherit"});children.push(p);return p;
}
async function ready(base:string,path:string){
 for(let n=0;n<100;n++){try{if((await fetch(base+path,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}
 throw Error("QA service did not start "+base);
}
const form=async(path:string,data:FormData|URLSearchParams,cookie:string)=>{
 const r=await fetch(center+path,{method:"POST",headers:{cookie},body:data,redirect:"manual"});
 assert.equal(r.status,303);return r.headers.get("location");
};
try{
 for(const base of [api,center,store]){
  let reachable=false;try{await fetch(base+"/health",{signal:AbortSignal.timeout(500)});reachable=true}catch{}
  assert(!reachable,"QA port already occupied");
 }
 launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e} as Record<string,string>);
 await ready(api,"/health");
 launch(["bun","--no-env-file","run","services/control-center/index.ts"],{PATH:e.PATH!,PORT:"37893",CATALOG_API_URL:api,CONTROL_CENTER_PASSWORD:"",CONTROL_CENTER_SESSION_SECRET:""});
 await ready(center,"/ready");
 launch(["node","web/storefront/server.js"],{PATH:e.PATH!,PORT:"37892",CATALOG_API_URL:api});
 await ready(store,"/ready");
 const password="DEMO-"+crypto.randomUUID()+"9z!";
 const email="photo-browser-demo@example.test";
 const bootstrap=await fetch(api+"/v1/security/bootstrap",{method:"POST",headers:{"content-type":"application/json","x-internal-key":e.INTERNAL_API_TOKEN!},body:JSON.stringify({email,displayName:"Operador DEMO",password})});
 assert.equal(bootstrap.status,201);
 const login=await fetch(center+"/login",{method:"POST",body:new URLSearchParams({email,password}),redirect:"manual"});
 assert.equal(login.status,303);
 const cookie=login.headers.getSetCookie().map(v=>v.split(";")[0]).join("; ");
 const csrf=cookie.split("; ").find(c=>c.startsWith("mrcc_csrf="))?.split("=")[1];assert(csrf&&cookie.includes("mrstaff="));
 async function create(name:string,sku:string,indices:number[]){
  const fields=new FormData();
  for(const [k,v] of Object.entries({csrf:csrf!,name,category:"Ropa",commercialModel:"third_party",defaultCondition:"second_hand",status:"draft",sku,price:"30",stock:"1",size:"10",color:"Negro"}))fields.set(k,v);
  assert.equal(await form("/catalog/products",fields,cookie),"/catalog?n=created");
  const [p]=await db`SELECT id FROM products WHERE name=${name}`;
  const [v]=await db`SELECT id FROM product_variants WHERE sku=${sku}`;
  assert(p&&v);
  for(const i of indices){
   const bytes=Buffer.from(demoPNGs[i],"base64");
   const f=new FormData();
   f.set("csrf",csrf!);
   f.set("altText",["Frente","Espalda","Etiqueta","Parche","Única"][i]+" DEMO");
   f.set("photo",new Blob([bytes],{type:"image/png"}),"demo-"+i+".png");
   assert.equal(await form("/catalog/products/"+p.id+"/images",f,cookie),"/catalog?n=image");
  }
  const uploads=await db`SELECT m.photo_key,m.bytes FROM catalog_photo_uploads m JOIN product_images i ON i.id=m.image_id WHERE i.product_id=${p.id} ORDER BY i.sort_order,i.id`;
  assert.equal(uploads.length,indices.length);
  for(let i=0;i<indices.length;i++){
   assert(Buffer.from(uploads[i].bytes).equals(Buffer.from(demoPNGs[indices[i]],"base64")));
   assert.equal((await fetch(api+"/v1/catalog-photos/"+uploads[i].photo_key)).status,404);
  }
  assert.equal(await form("/catalog/products/"+p.id+"/status",new URLSearchParams({csrf:csrf!,status:"active"}),cookie),"/catalog?n=updated");
  for(const [i,img] of uploads.entries()){
   const publicAsset=await fetch(store+"/api/v1/catalog-photos/"+img.photo_key);
   assert.equal(publicAsset.status,200);
   assert.equal(publicAsset.headers.get("content-type"),"image/png");
   assert(Buffer.from(await publicAsset.arrayBuffer()).equals(Buffer.from(demoPNGs[indices[i]],"base64")));
  }
  console.log("DEMO uploads and byte roundtrip: "+indices.length);
  return Number(v.id);
 }
 const variant=await create("Prenda DEMO cuatro fotos","DEMO-GALLERY-10",[0,1,2,3]);
 const single=await create("Prenda DEMO una foto","DEMO-SINGLE-10",[4]);
 const other=await create("Prenda DEMO alternativa","DEMO-OTHER-10",[]);
 const browser=launch(["node","scripts/qa/photo-checkout-browser.cjs"],{...e,MR_QA_VARIANT:String(variant),MR_QA_VARIANT_SINGLE:String(single),MR_QA_VARIANT_OTHER:String(other)} as Record<string,string>);
 // Browser stdout is retained and any failure is propagated.
 assert.equal(await browser.exited,0,"browser regression failed");
 const [o]=await db`SELECT id,channel,grand_total_minor,status FROM orders WHERE status<>'CANCELLED'`;
 assert(o&&o.channel==="WEB"&&Number(o.grand_total_minor)===3000);
 const [counts]=await db`SELECT (SELECT count(*) FROM orders)::int AS orders,(SELECT count(*) FROM order_items WHERE order_id=${o.id} AND variant_id=${variant} AND quantity=1 AND unit_price_minor=3000)::int AS items,(SELECT count(*) FROM inventory_reservations WHERE order_id=${o.id} AND variant_id=${variant} AND status='ACTIVE')::int AS reservations,(SELECT count(*) FROM checkout_sessions WHERE order_id=${o.id})::int AS checkouts,(SELECT count(*) FROM fulfillments WHERE order_id=${o.id} AND type='STORE_PICKUP')::int AS fulfillments,(SELECT count(*) FROM payments WHERE order_id=${o.id} AND status='PENDING' AND amount_minor=3000)::int AS payments,(SELECT count(*) FROM inventory_movements WHERE reference=${"order:"+o.id} AND movement_type='SALE')::int AS sales`;
 assert.deepEqual({...counts},{orders:2,items:1,reservations:1,checkouts:1,fulfillments:1,payments:1,sales:0});
 const [expired]=await db`SELECT o.id,o.cancellation_reason,(SELECT count(*) FROM inventory_reservations WHERE order_id=o.id AND status='EXPIRED')::int AS reserves,(SELECT count(*) FROM payments WHERE order_id=o.id)::int AS payments,(SELECT count(*) FROM fulfillments WHERE order_id=o.id)::int AS fulfillments,(SELECT count(*) FROM checkout_sessions WHERE order_id=o.id)::int AS checkouts FROM orders o WHERE o.status='CANCELLED'`;
 assert(expired&&expired.cancellation_reason==="reservation_expired"&&expired.reserves===1&&expired.payments===0&&expired.fulfillments===0&&expired.checkouts===0);
 const [inv]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${single}`;assert(Number(inv.quantity)===1&&Number(inv.reserved)===0);
 console.log("PASS: one L30 confirmed order and one expired order, no duplicate payments, no sale movement, restored availability.");
}finally{for(const child of children.reverse()){try{child.kill()}catch{}}await Promise.all(children.map(ch=>ch.exited));await db.close()}
