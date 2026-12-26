import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env,api="http://127.0.0.1:37921",store="http://127.0.0.1:37922",center="http://127.0.0.1:37923";
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55723"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_destination_intent_demo"&&e.PGPASSWORD&&e.INTERNAL_API_TOKEN&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55723,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_destination_intent_demo")}finally{await root.close()}
const db=sql("mr_destination_intent_demo"),children:ReturnType<typeof Bun.spawn>[]=[];
function launch(cmd:string[],env:Record<string,string>){const proc=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});children.push(proc);return proc}
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup: "+url)}
const env={...e} as Record<string,string>;
async function request(path:string,body?:any,key=crypto.randomUUID()){
 const res=await fetch(store+path,{method:body===undefined?"GET":"POST",headers:{"content-type":"application/json","idempotency-key":key},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:res.status,body:await res.json()};
}
async function counts(){const [r]=await db`SELECT (SELECT count(*) FROM orders) orders,(SELECT count(*) FROM payments) payments,(SELECT count(*) FROM fulfillments) fulfillments,(SELECT count(*) FROM inventory_reservations) reservations,(SELECT count(*) FROM inventory_movements) movements`;return JSON.stringify({r,inventory:await db`SELECT variant_id,quantity,reserved FROM inventory ORDER BY variant_id`})}
const inquiryCount=async()=>Number((await db`SELECT count(*)::int n FROM public_inquiries`)[0].n);
try{
 launch([process.execPath,"--no-env-file","run","services/catalog-api/index.ts"],{...env,PORT:"37921"});await ready(api+"/ready");
 const [loc]=await db`SELECT id FROM locations WHERE active ORDER BY id LIMIT 1`;
 const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES('Gorra DEMO destino','demo-destination','active','Accesorios') RETURNING id`;
 const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},'DEMO-DEST','6','Negro',30,'HNL',TRUE) RETURNING id`;
 await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},1,0)`;
 const before=await counts();launch(["node","web/storefront/server.js"],{...env,PORT:"37922",CATALOG_API_URL:api});await ready(store+"/ready");launch([process.execPath,"--no-env-file","run","services/control-center/index.ts"],{...env,PORT:"37923",CATALOG_API_URL:api});await ready(center+"/ready");
 const keyboard=launch(["node","scripts/qa/mobile-form-keyboard-browser.cjs"],{...env,MR_DEST_STOREFRONT:store,MR_DEST_PRODUCT:String(p.id),MR_DEST_VARIANT:String(v.id)});assert.equal(await keyboard.exited,0,"mobile keyboard regression");
 const browser=launch(["node","scripts/qa/destination-intent-browser.cjs"],{...env,MR_DEST_STOREFRONT:store,MR_DEST_PRODUCT:String(p.id),MR_DEST_VARIANT:String(v.id)});assert.equal(await browser.exited,0);
 const browserRows=await db`SELECT country_code,more_units::text AS more_units FROM public_inquiries ORDER BY id`;
 assert.equal(browserRows.length,2);assert.deepEqual(browserRows.map((r:any)=>[r.country_code,JSON.parse(r.more_units).deliveryIntent.countryCode]),[["US","HN"],["HN","US"]]);
 const base={kind:"product_request",name:"Cliente DEMO",contact:"destino-api@example.test",countryCode:"US",productId:Number(p.id),moreUnits:{variantId:Number(v.id),totalQuantity:5,contactConsent:true}};
 const hn={kind:"delivery_quote",countryCode:"HN",countryName:"Honduras",region:"Cortés",city:"Puerto Cortés",preferredCarrier:null,preferredMode:"CONSOLIDATED"};
 const path="/api/v1/inquiries/more-units/delivery-quote",legacy="/api/v1/inquiries/more-units";
 const payload=(d:any)=>({...base,moreUnits:{...base.moreUnits,deliveryIntent:d}});
 const count=await inquiryCount();
 async function bad(d:any,error="invalid_delivery_intent"){const r=await request(path,payload(d));assert.equal(r.status,400);assert.equal(r.body.error,error)}
 for(const d of [null,[],{}, {...hn,countryCode:"ZZ"},{...hn,countryName:"Estados Unidos"},{...hn,city:""},{...hn,region:"x"},{...hn,city:"x".repeat(102)},{...hn,city:"Cortés\nDemo"},{...hn,streetAddress:"Calle DEMO"},{...hn,latitude:1},{...hn,quoteStatus:"confirmed"},{...hn,shippingMinor:3000},{...hn,preferredCarrier:"x".repeat(81)},{...hn,preferredMode:"PICKUP"},{...hn,preferredMode:1},{...hn,countryCode:null,countryName:""}])await bad(d);
 assert.equal((await request(path,base)).status,400);
 assert.equal((await request(legacy,payload(hn))).body.error,"use_delivery_quote_endpoint");
 assert.equal((await request("/api/v1/inquiries",{...base,moreUnits:undefined,deliveryIntent:hn})).status,400);
 assert.equal(await inquiryCount(),count,"invalid requests never insert a row");
 const key=crypto.randomUUID(),race=await Promise.all([request(path,payload(hn),key),request(path,payload(hn),key)]);
 assert.deepEqual(race.map(x=>x.status).sort(),[200,201]);const record=race[0].body.inquiry;assert.equal(record.id,race[1].body.inquiry.id);assert.equal(record.token,race[1].body.inquiry.token);
 assert.deepEqual(record.moreUnits.deliveryIntent,{...hn,quoteStatus:"pending"});assert.equal(await inquiryCount(),count+1);
 assert.equal((await request(path,payload({...hn,city:"San Pedro Sula"}),key)).status,409);
 assert.equal((await request(path,payload({...hn,preferredMode:"STANDARD"}),key)).status,409);
 assert.equal((await request(legacy,base,key)).status,409);
 const legacyKey=crypto.randomUUID();const old=await request(legacy,base,legacyKey);assert.equal(old.status,201);assert(!("deliveryIntent" in old.body.inquiry.moreUnits));assert.equal((await request(legacy,base,legacyKey)).status,200);
 // Another destination country without implying carrier coverage.
 const other=await request(path,payload({kind:"delivery_quote",countryCode:null,countryName:"Guatemala",region:null,city:"Guatemala"}));assert.equal(other.status,201);assert.equal(other.body.inquiry.moreUnits.deliveryIntent.countryName,"Guatemala");assert.equal(other.body.inquiry.moreUnits.deliveryIntent.preferredMode,null);
 for(const preferredMode of ["STANDARD","FLEXIBLE"]){const quote=await request(path,payload({...hn,preferredMode}));assert.equal(quote.status,201);assert.equal(quote.body.inquiry.moreUnits.deliveryIntent.preferredMode,preferredMode);assert.equal(quote.body.inquiry.moreUnits.deliveryIntent.quoteStatus,"pending")}
 const exactPath="/api/v1/inquiries/"+record.id;assert.equal((await request(exactPath)).status,401);assert.equal((await request(exactPath+"?token="+other.body.inquiry.token)).status,404);
 const exact=await request(exactPath+"?token="+record.token);assert.deepEqual(exact.body.inquiry.moreUnits.deliveryIntent,{...hn,quoteStatus:"pending"});assert(!JSON.stringify(exact.body).includes("destino-api@example.test"));assert(!("contact" in exact.body.inquiry));
 const password="QA-"+crypto.randomUUID()+"-9x!",email="fixture-destination@example.test";
 const boot=await fetch(api+"/v1/security/bootstrap",{method:"POST",headers:{"content-type":"application/json","x-internal-key":e.INTERNAL_API_TOKEN!},body:JSON.stringify({email,password,displayName:"DEMO"})});assert.equal(boot.status,201);
 const login=await fetch(center+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email,password})});assert.equal(login.status,303);const cookie=login.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");
 const response=await fetch(center+"/?kind=product_request",{headers:{cookie}});assert.equal(response.status,200);const html=await response.text();assert(html.includes("País de contacto: US"));assert(html.includes("Destino de entrega solicitado"));assert(html.includes("Honduras"));assert(html.includes("Puerto Cortés"));assert(html.includes("Envío por cotizar"));assert(html.includes("Modalidad preferida (sin confirmar): Consolidada"));
 const reply=await fetch(api+"/v1/internal/inquiries/"+record.id+"/more-units-response",{method:"POST",headers:{"content-type":"application/json","idempotency-key":crypto.randomUUID(),cookie:cookie.match(/mrstaff=([^;]+)/)?.[0]||"","x-csrf-token":cookie.match(/mrcc_csrf=([^;]+)/)?.[1]||""},body:JSON.stringify({availability:"confirmed",quantity:4,unitPriceMinor:3000,readyDate:"2030-01-15",message:"DEMO productos",expectedRevision:0,confirmed:true})});assert.equal(reply.status,201);
 const confirmed=await request(exactPath+"?token="+record.token);assert.deepEqual(confirmed.body.inquiry.moreUnits.deliveryIntent,{...hn,quoteStatus:"pending"});assert.equal(confirmed.body.inquiry.moreUnitsResponse.totalPriceMinor,12000);assert(!("shippingMinor" in confirmed.body.inquiry.moreUnitsResponse));
 assert.equal(await counts(),before,"no orders/payments/fulfillments/inventory changes");
 console.log("PASS destination request API+DB+CC: legacy compatibility, invalid payloads, idempotent race, token isolation, distinct contact/destination, product response stays separate from freight; no commerce changes.");
}finally{for(const p of children.reverse()){try{p.kill()}catch{}}await Promise.all(children.map(p=>p.exited));await db.close()}
