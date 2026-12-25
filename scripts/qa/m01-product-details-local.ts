import {SQL} from "bun";
import assert from "node:assert/strict";
import {demoPNGs} from "./photo-checkout-fixture";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGPASSWORD&&e.PGDATABASE==="mr_m01_details_demo"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"DEMO only");
const connect=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=connect("postgres");try{await root.unsafe("CREATE DATABASE mr_m01_details_demo")}finally{await root.close()}
const db=connect("mr_m01_details_demo"),api=e.API_BASE_URL!,center="http://127.0.0.1:37893",store="http://127.0.0.1:37892";
const children:ReturnType<typeof Bun.spawn>[]=[];
const launch=(cmd:string[],env:Record<string,string>)=>{const p=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});children.push(p);return p};
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup")}
async function login(email:string,password:string){
 const r=await fetch(center+"/login",{method:"POST",body:new URLSearchParams({email,password}),redirect:"manual"});assert.equal(r.status,303);
 const cookie=r.headers.getSetCookie().map(x=>x.split(";")[0]).join("; "),csrf=cookie.match(/mrcc_csrf=([^;]+)/)?.[1]||"",staffCookie=cookie.match(/mrstaff=([^;]+)/)?.[0]||"";assert(csrf&&staffCookie);
 return {cookie,csrf,staffCookie};
}
try{
 launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e} as Record<string,string>);await ready(api+"/ready");
 launch(["bun","--no-env-file","run","services/control-center/index.ts"],{...e,PORT:"37893",CATALOG_API_URL:api} as Record<string,string>);await ready(center+"/ready");
 launch(["node","web/storefront/server.js"],{...e,PORT:"37892",CATALOG_API_URL:api} as Record<string,string>);await ready(store+"/ready");
 const email="m01-demo@example.test",password="DEMO-"+crypto.randomUUID()+"8x!";
 const boot=await fetch(api+"/v1/security/bootstrap",{method:"POST",headers:{"content-type":"application/json","x-internal-key":e.INTERNAL_API_TOKEN!},body:JSON.stringify({email,password,displayName:"DEMO administrador"})});assert.equal(boot.status,201);
 const admin=await login(email,password);
 const [role]=await db`INSERT INTO roles(code,name) VALUES('DEMO_CATALOG_EDITOR','DEMO catalog editor') RETURNING id`;
 await db`INSERT INTO role_permissions(role_id,permission_code) VALUES(${role.id},'catalog.write'),(${role.id},'catalog.read')`;
 const writerEmail="m01-writer@example.test",writerPassword="DEMO-"+crypto.randomUUID()+"8x!";
 const writerHash=await Bun.password.hash(writerPassword,{algorithm:"argon2id"});
 const [u]=await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status,email_verified_at) VALUES(${writerEmail},'DEMO editor',${writerHash},'ACTIVE',NOW()) RETURNING id`;
 await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type) VALUES(${u.id},${role.id},'GLOBAL')`;
 const writer=await login(writerEmail,writerPassword);
 const req=async(path:string,method:string,body?:any,s=admin,csrf=true)=>{const r=await fetch(api+path,{method,headers:{cookie:s.staffCookie,"content-type":"application/json",...(csrf?{"x-csrf-token":s.csrf}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,b:await r.json()}};
 const create=(name:string,sku:string,extra:any={})=>req("/v1/internal/catalog/products","POST",{name,category:"DEMO Ropa",brand:"DEMO marca",description:"DEMO NOTA INTERNA PROVEEDOR",status:"active",commercialModel:"third_party",defaultCondition:"second_hand",variants:[{sku,price:30,size:"10",color:"Negro",stock:1,currency:"HNL"}],...extra});
 const missing=await create("DEMO falta confirmación","DEMO-M01-NO",{publicDescription:"No confirmar"});assert.equal(missing.status,400);
 const a=await create("DEMO prenda A","DEMO-M01-A",{publicDescription:"DEMO textura visible",publicDescriptionConfirmed:true});
 const b=await create("DEMO gorra B","DEMO-M01-B",{variants:[{sku:"DEMO-M01-B",price:30,size:"6",color:"Gris",stock:2,currency:"HNL"},{sku:"DEMO-M01-B-OUT",price:30,size:"7",color:"Gris",stock:0,currency:"HNL"}]});
 assert.equal(a.status,201);assert.equal(b.status,201);const aid=Number(a.b.product.id),bid=Number(b.b.product.id);
 // Upload a real fixture image through the existing staff Control Center flow.
 const photoForm=new FormData();photoForm.set("csrf",admin.csrf);photoForm.set("altText","DEMO foto exacta");
 photoForm.set("photo",new File([Buffer.from(demoPNGs[0],"base64")],"demo.png",{type:"image/png"}));
 const img=await fetch(center+"/catalog/products/"+bid+"/images",{method:"POST",headers:{cookie:admin.cookie},body:photoForm,redirect:"manual"});assert.equal(img.status,303);
 const draft=await create("DEMO borrador","DEMO-M01-D",{status:"draft"});assert.equal(draft.status,201);const did=Number(draft.b.product.id);
 const path=(id:number)=>"/v1/internal/catalog/products/"+id+"/public-description";
 assert.equal((await req(path(bid),"PATCH",{confirmed:true,publicDescription:"DEMO editor",expectedPublicDescription:null},writer)).status,403);
 assert.equal((await req(path(did),"PATCH",{confirmed:true,publicDescription:"DEMO borrador texto",expectedPublicDescription:null},writer)).status,200);
 assert.equal((await req(path(bid),"PATCH",{confirmed:true,publicDescription:"DEMO",expectedPublicDescription:null},admin,false)).status,403);
 assert.equal((await req(path(bid),"PATCH",{confirmed:false,publicDescription:"DEMO",expectedPublicDescription:null})).status,400);
 const service=await fetch(api+path(bid),{method:"PATCH",headers:{"content-type":"application/json","x-internal-key":e.INTERNAL_API_TOKEN!},body:JSON.stringify({confirmed:true,publicDescription:"DEMO",expectedPublicDescription:null})});assert.equal(service.status,401);
 const publicRows=async()=> (await (await fetch(api+"/v1/products")).json()).data;
 const prior=await publicRows();assert(!JSON.stringify(prior).includes("NOTA INTERNA"));assert.equal(prior.find((p:any)=>Number(p.id)===bid).publicDescription,null);assert(!prior.some((p:any)=>Number(p.id)===did));
 const bs=prior.find((p:any)=>Number(p.id)===bid);
 const dual=await Promise.all(["DEMO texto uno","DEMO texto dos"].map(publicDescription=>req(path(bid),"PATCH",{confirmed:true,publicDescription,expectedPublicDescription:null})));
 assert.deepEqual(dual.map(r=>r.status).sort(),[200,409]);
 const current=(await publicRows()).find((p:any)=>Number(p.id)===bid).publicDescription;
 const form=new URLSearchParams({csrf:admin.csrf,confirmed:"yes",expectedPublicDescriptionEncoded:encodeURIComponent(current),publicDescription:"DEMO descripción <b>real</b>\nSegunda línea"});
 const edit=await fetch(center+"/catalog/products/"+bid+"/public-description",{method:"POST",headers:{cookie:admin.cookie},body:form,redirect:"manual"});assert.equal(edit.status,303);assert.equal(edit.headers.get("location"),"/catalog?n=description");
 const final=(await publicRows()).find((p:any)=>Number(p.id)===bid);
 assert.equal(final.publicDescription,"DEMO descripción <b>real</b>\nSegunda línea");assert.deepEqual(final.variants,bs.variants);assert.deepEqual(final.images,bs.images);assert.equal(final.price,bs.price);assert.equal(final.stock,bs.stock);
 const retry=await req(path(bid),"PATCH",{confirmed:true,publicDescription:final.publicDescription,expectedPublicDescription:current});assert.equal(retry.status,200);assert.equal(retry.b.replayed,true);
 const count=(await db`SELECT count(*)::int n FROM audit_events WHERE action='catalog.public_description_updated' AND resource_id=${String(bid)}`)[0];assert.equal(count.n,2);
 const page=await fetch(center+"/catalog",{headers:{cookie:admin.cookie}});assert.equal(page.status,200);const html=await page.text();assert(html.includes("Descripción pública de ficha")&&html.includes("&lt;b&gt;real&lt;/b&gt;")&&!html.includes("NOTA INTERNA"));
 const writerPage=await fetch(center+"/catalog",{headers:{cookie:writer.cookie}});assert.equal(writerPage.status,200);const writerHtml=await writerPage.text();
 assert(!writerHtml.includes('/catalog/products/'+bid+'/public-description"'));assert(writerHtml.includes('/catalog/products/'+did+'/public-description"'));
 const browser=Bun.spawn({cmd:["node","scripts/qa/m01-product-details-browser.cjs"],env:{...e,MR_M01_DATA:JSON.stringify({a:aid,b:bid,av:a.b.variants[0].id,bv:b.b.variants[0].id,out:b.b.variants[1].id})},stdout:"inherit",stderr:"inherit"});assert.equal(await browser.exited,0);
 const [orders]=await db`SELECT count(*)::int n FROM orders`;assert.equal(orders.n,1);
 const [payments]=await db`SELECT count(*)::int n,min(status) status,min(amount_minor)::text amount FROM payments`;assert.deepEqual({...payments},{n:1,status:"PENDING",amount:"3000"});
 const [line]=await db`SELECT variant_id::int variant,quantity FROM order_items`;assert.deepEqual({...line},{variant:Number(b.b.variants[0].id),quantity:1});
 const [inv]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${Number(b.b.variants[0].id)}`;assert.deepEqual({...inv},{quantity:2,reserved:1});
 const [aInv]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${Number(a.b.variants[0].id)}`;assert.deepEqual({...aInv},{quantity:1,reserved:0});
 console.log("PASS: M01 público privado separado, roles/CSRF, conflicto, reintento, formulario humano, stock/fotos intactos; compra rápida DEMO exacta 1 pedido/1 pago pendiente L30, carrito habitual intacto");
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
