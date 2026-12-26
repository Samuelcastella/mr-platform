import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
const api="http://127.0.0.1:37921",storefront="http://127.0.0.1:37922",center="http://127.0.0.1:37923";
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55723"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_more_units_demo"&&e.PGPASSWORD&&e.INTERNAL_API_TOKEN&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&!e.DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const db=new SQL({hostname:"127.0.0.1",port:55723,username:"mr_demo",password:e.PGPASSWORD,database:"mr_more_units_demo",tls:false});
const workers:ReturnType<typeof Bun.spawn>[]=[];
function launch(cmd:string[],env:Record<string,string>){const p=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});workers.push(p);return p}
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup: "+url)}
const common={...e} as Record<string,string>;
async function request(path:string,body?:any,key=crypto.randomUUID(),cookie?:string){
 const r=await fetch(storefront+path,{method:body===undefined?"GET":"POST",headers:{"content-type":"application/json","idempotency-key":key,...(cookie?{cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:r.status,body:await r.json()};
}
async function counts(){
 const [r]=await db`SELECT (SELECT COUNT(*)::int FROM orders) AS orders,(SELECT COUNT(*)::int FROM payments) AS payments,(SELECT COUNT(*)::int FROM inventory_reservations) AS reservations,(SELECT COUNT(*)::int FROM inventory_movements) AS movements`;
 const inventory=await db`SELECT variant_id,quantity,reserved FROM inventory ORDER BY variant_id`;
 return JSON.stringify({r,inventory});
}
try{
 launch([process.execPath,"--no-env-file","run","services/catalog-api/index.ts"],{...common,PORT:"37921"});await ready(api+"/ready");
 const [loc]=await db`SELECT id FROM locations WHERE active ORDER BY id LIMIT 1`;
 const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES('Gorra DEMO','demo-more-units','active','Accesorios') RETURNING id`;
 const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},'DEMO-6','6','Negro',30,'HNL',TRUE) RETURNING id`;
 const [out]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},'DEMO-7','7','Azul',30,'HNL',TRUE) RETURNING id`;
 const [red]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},'DEMO-6-ROJO','6','Rojo',30,'HNL',TRUE) RETURNING id`;
 await db`INSERT INTO product_images(product_id,url,alt_text,sort_order,active) VALUES(${p.id},'/assets/monogram.svg','Foto DEMO frente',0,TRUE),(${p.id},'/assets/monogram-gold.svg','Foto DEMO detalle',1,TRUE)`;
 const [other]=await db`INSERT INTO products(name,slug,status,category) VALUES('Otra DEMO','demo-mismatch','active','Accesorios') RETURNING id`;
 const [wrong]=await db`INSERT INTO product_variants(product_id,sku,size,price,currency,active) VALUES(${other.id},'DEMO-OTHER','8',1,'HNL',TRUE) RETURNING id`;
 await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},1,0),(${out.id},${loc.id},0,0),(${red.id},${loc.id},2,0)`;
 const before=await counts();
 launch(["node","web/storefront/server.js"],{...common,PORT:"37922",CATALOG_API_URL:api});await ready(storefront+"/ready");
 launch([process.execPath,"--no-env-file","run","services/control-center/index.ts"],{...common,PORT:"37923",CATALOG_API_URL:api});await ready(center+"/ready");
 const browser=launch(["node","scripts/qa/more-units-browser.cjs"],{...common,MR_MORE_STOREFRONT:storefront,MR_MORE_PRODUCT:String(p.id),MR_MORE_AVAILABLE:String(v.id),MR_MORE_OUT:String(out.id),MR_MORE_RED:String(red.id)});
 assert.equal(await browser.exited,0,"browser regression");
 const stored=await db`SELECT kind,product_id,jsonb_typeof(more_units) AS more_units_type,more_units::text AS more_units,status FROM public_inquiries ORDER BY id`;
 assert(stored.every((row:any)=>row.more_units_type==="object"),"structured data is stored as JSON object, not JSON string");
 const rows=stored.map((row:any)=>({...row,more_units:JSON.parse(row.more_units)}));
 assert.equal(rows.length,5);assert.deepEqual(rows.map(x=>x.more_units.totalQuantity),[4,6,12,5,9]);
 assert(rows.every(x=>x.kind==="product_request"&&x.status==="new"&&x.more_units.contactConsent&&Number(x.product_id)===Number(p.id)));
 assert.equal(rows[4].more_units.variantId,Number(out.id));assert.equal(rows[4].more_units.sku,"DEMO-7");
 const base={kind:"product_request",name:"Cliente DEMO",contact:"solicitud@example.test",countryCode:"HN",productId:Number(p.id),moreUnits:{variantId:Number(v.id),totalQuantity:7,contactConsent:true}};
 const bad=async(partial:any,status:number,error:string)=>{const r=await request("/api/v1/inquiries/more-units",{...base,moreUnits:{...base.moreUnits,...partial}});assert.equal(r.status,status);assert.equal(r.body.error,error)};
 for(const q of [0,-1,1.5,1001,"4"])await bad({totalQuantity:q},400,"invalid_requested_quantity");
 await bad({contactConsent:false},400,"contact_consent_required");
 await bad({variantId:Number(wrong.id)},409,"variant_not_available");
 const key=crypto.randomUUID(),two=await Promise.all([request("/api/v1/inquiries/more-units",base,key),request("/api/v1/inquiries/more-units",base,key)]);
 assert.deepEqual(two.map(x=>x.status).sort(),[200,201]);assert.equal(two[0].body.inquiry.id,two[1].body.inquiry.id);assert.equal(two[0].body.inquiry.token,two[1].body.inquiry.token);
 const conflict=await request("/api/v1/inquiries/more-units",{...base,moreUnits:{...base.moreUnits,totalQuantity:8}},key);assert.equal(conflict.status,409);assert.equal(conflict.body.error,"idempotency_conflict");
 const genericReject=await request("/api/v1/inquiries",base);assert.equal(genericReject.status,400);assert.equal(genericReject.body.error,"use_quantity_request_endpoint");
 const old=await request("/api/v1/inquiries",{kind:"product_request",name:"Cliente genérico DEMO",contact:"generic@example.test",metadata:{requestedProduct:"Producto genérico"}});assert.equal(old.status,201);
 const total=await db`SELECT count(*)::int AS n FROM public_inquiries WHERE more_units IS NOT NULL`;assert.equal(total[0].n,6);
 const password="QA-"+crypto.randomUUID()+"-9x!",email="more-units-demo@example.test";
 const boot=await fetch(api+"/v1/security/bootstrap",{method:"POST",headers:{"content-type":"application/json","x-internal-key":e.INTERNAL_API_TOKEN},body:JSON.stringify({email,password,displayName:"DEMO"})});assert.equal(boot.status,201);
 const login=await fetch(center+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email,password})});assert.equal(login.status,303);
 const cookie=login.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");
 const resp=await fetch(center+"/?kind=product_request",{headers:{cookie}});assert.equal(resp.status,200);const html=await resp.text();
 for(const n of [4,6,12,5,9,7])assert(html.includes("Solicitud de cantidad total: "+n+" unidades"),"Control Center quantity "+n);
 assert(html.includes("Respuesta pendiente.")&&html.includes("DEMO-7")&&html.includes("Contacto autorizado solamente para esta solicitud"));
 const csrf=cookie.match(/mrcc_csrf=([^;]+)/)?.[1];assert(csrf);
 const staffCookie=cookie.match(/mrstaff=([^;]+)/)?.[0];assert(staffCookie);
 const inquiry=two[0].body.inquiry;
 const path=api+"/v1/internal/inquiries/"+inquiry.id+"/more-units-response";
 const responseBody={availability:"confirmed",quantity:4,unitPriceMinor:3125,readyDate:"2030-01-15",message:"DEMO literal",expectedRevision:0,confirmed:true};
 const reply=async(body:any,key=crypto.randomUUID(),headers:any={cookie:staffCookie,"x-csrf-token":csrf})=>{
   const res=await fetch(path,{method:"POST",headers:{"content-type":"application/json","idempotency-key":key,...headers},body:JSON.stringify(body)});return {status:res.status,body:await res.json()};
 };
 assert.equal((await reply(responseBody,crypto.randomUUID(),{})).status,401);
 assert.equal((await reply(responseBody,crypto.randomUUID(),{cookie:staffCookie})).status,403);
 assert.equal((await reply(responseBody,crypto.randomUUID(),{"x-internal-key":e.INTERNAL_API_TOKEN})).status,403);
 const readOnlyEmail="readonly-more-units@example.test",readOnlyPassword="QA-"+crypto.randomUUID()+"-9x!";
 const readOnlyHash=await Bun.password.hash(readOnlyPassword,{algorithm:"argon2id"});
 const [readOnly]=await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status,email_verified_at) VALUES(${readOnlyEmail},'DEMO lector',${readOnlyHash},'ACTIVE',NOW()) RETURNING id`;
 const [readRole]=await db`INSERT INTO roles(code,name) VALUES('DEMO_MORE_UNITS_READER','DEMO lector') RETURNING id`;
 await db`INSERT INTO role_permissions(role_id,permission_code) VALUES(${readRole.id},'inquiries.read')`;
 await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type) VALUES(${readOnly.id},${readRole.id},'GLOBAL')`;
 const readLogin=await fetch(center+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email:readOnlyEmail,password:readOnlyPassword})});
 assert.equal(readLogin.status,303);const roCookie=readLogin.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");
 assert.equal((await reply(responseBody,crypto.randomUUID(),{cookie:roCookie.match(/mrstaff=([^;]+)/)?.[0],"x-csrf-token":roCookie.match(/mrcc_csrf=([^;]+)/)?.[1]})).status,403);

 assert.equal((await reply({...responseBody,quantity:8})).status,400);
 assert.equal((await reply({...responseBody,confirmed:false})).status,400);
 const requestKey=crypto.randomUUID();
 const replay=await Promise.all([reply(responseBody,requestKey),reply(responseBody,requestKey)]);
 assert.deepEqual(replay.map(x=>x.status).sort(),[200,201]);
 assert.equal(replay[0].body.response.totalPriceMinor,12500);
 assert.equal((await reply({...responseBody,quantity:3},requestKey)).status,409);
 assert.equal((await reply(responseBody)).status,409);
 const noToken=await request("/api/v1/inquiries/"+inquiry.id);assert.equal(noToken.status,401);
 assert.equal((await request("/api/v1/inquiries/"+inquiry.id+"?token="+crypto.randomUUID())).status,404);
 await db`UPDATE public_inquiries SET internal_notes='DEMO PRIVATE NOTE' WHERE id=${inquiry.id}`;
 const publicReply=await request("/api/v1/inquiries/"+inquiry.id+"?token="+inquiry.token);
 assert.equal(publicReply.body.inquiry.moreUnitsResponse.confirmedQuantity,4);assert.equal(publicReply.body.inquiry.moreUnits.totalQuantity,7);
 assert(!JSON.stringify(publicReply.body).includes("DEMO PRIVATE NOTE"));assert(!JSON.stringify(publicReply.body).includes("generic@example.test"));assert(!("contact" in publicReply.body.inquiry));assert(!("internalNotes" in publicReply.body.inquiry));
 const declined=await reply({availability:"unavailable",quantity:0,unitPriceMinor:null,readyDate:null,expectedRevision:1,confirmed:true});
 assert.equal(declined.status,201);assert.equal(declined.body.response.confirmedQuantity,0);
 const history=await db`SELECT count(*)::int AS n FROM more_units_responses WHERE inquiry_id=${inquiry.id}`;assert.equal(history[0].n,2);
 const raceBody={availability:"unconfirmed",quantity:null,unitPriceMinor:null,readyDate:null,expectedRevision:2,confirmed:true};
 const race=await Promise.all([reply(raceBody),reply({...raceBody,message:"DEMO revisión concurrente"})]);
 assert.deepEqual(race.map(x=>x.status).sort(),[201,409]);
 const finalHistory=await db`SELECT count(*)::int AS n FROM more_units_responses WHERE inquiry_id=${inquiry.id}`;assert.equal(finalHistory[0].n,3);
 const finalReply=await request("/api/v1/inquiries/"+inquiry.id+"?token="+inquiry.token);const finalResponse=finalReply.body.inquiry.moreUnitsResponse;assert.equal(finalResponse.availability,"unconfirmed");assert.equal(finalResponse.confirmedQuantity,null);assert.equal(finalResponse.unitPriceMinor,null);assert.equal(finalResponse.totalPriceMinor,null);assert.equal(finalResponse.readyDate,null);

 const invalid=await reply({availability:"unconfirmed",quantity:1,unitPriceMinor:null,readyDate:null,expectedRevision:3,confirmed:true});assert.equal(invalid.status,400);assert.equal(invalid.body.error,"unconfirmed_fields");
 const invalidCurrency=await reply({...responseBody,currency:"EUR",expectedRevision:3});assert.equal(invalidCurrency.status,400);assert.equal(invalidCurrency.body.error,"invalid_currency");
 const usdKey=crypto.randomUUID(),usdBody={...responseBody,currency:"USD",quantity:5,unitPriceMinor:3075,expectedRevision:3};
 const usd=await reply(usdBody,usdKey);assert.equal(usd.status,201);assert.equal(usd.body.response.currency,"USD");assert.equal(usd.body.response.totalPriceMinor,15375);
 assert.equal((await reply({...usdBody,currency:"HNL"},usdKey)).status,409,"currency is part of idempotency");
 const legacyUSD=await request("/api/v1/inquiries/"+inquiry.id+"?token="+inquiry.token);assert.equal(legacyUSD.body.inquiry.moreUnitsResponse.unitPriceMinor,null,"legacy client must not relabel USD as HNL");
 const explicitUSD=await request("/api/v1/inquiries/"+inquiry.id+"?token="+inquiry.token+"&quoteCurrency=explicit");assert.equal(explicitUSD.body.inquiry.moreUnitsResponse.unitPriceMinor,3075);assert.equal(explicitUSD.body.inquiry.moreUnitsResponse.currency,"USD");
 const refs=await db`SELECT id,public_token AS token,kind,status,created_at AS "createdAt",updated_at AS "updatedAt",true AS "quantityRequest" FROM public_inquiries WHERE more_units IS NOT NULL ORDER BY id LIMIT 2`;
 const responseBrowser=launch(["node","scripts/qa/more-units-response-browser.cjs"],{...common,MR_REPLY_REFS:JSON.stringify(refs),MR_REPLY_EMAIL:email,MR_REPLY_PASSWORD:password});assert.equal(await responseBrowser.exited,0);
 assert.equal(await counts(),before,"orders, payments, reservations, inventory and movements unchanged");
 console.log("PASS API/DB/Control Center: validation 7 rejected, concurrent replay 1 row, changed data 409, generic request preserved, six structured requests visible, no commerce mutation");
}finally{for(const p of workers)p.kill();await db.close()}
