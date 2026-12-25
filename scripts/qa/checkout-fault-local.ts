import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGDATABASE==="mr_fault_demo"&&e.PGPASSWORD&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"Refusing non-DEMO settings");
const sql=(database:string)=>new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database,tls:false});
const root=sql("postgres");try{await root.unsafe("CREATE DATABASE mr_fault_demo")}finally{await root.close()}
const db=sql("mr_fault_demo"),api=e.API_BASE_URL!,store="http://127.0.0.1:37892";
const children:ReturnType<typeof Bun.spawn>[]=[];
const launch=(cmd:string[],env:Record<string,string>)=>{const p=Bun.spawn({cmd,env,stdout:"inherit",stderr:"inherit"});children.push(p);return p};
async function ready(url:string){for(let i=0;i<100;i++){try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return}catch{}await Bun.sleep(200)}throw Error("fixture startup");}
try{
 launch(["bun","--no-env-file","run","services/catalog-api/index.ts"],{...e} as Record<string,string>);await ready(api+"/ready");
 launch(["node","web/storefront/server.js"],{PATH:e.PATH!,PORT:"37892",CATALOG_API_URL:api});await ready(store+"/ready");
 const [loc]=await db`SELECT id FROM locations WHERE active ORDER BY id LIMIT 1`;
 const [p]=await db`INSERT INTO products(name,slug,status,category) VALUES('Prenda DEMO flete','demo-flete','active','Ropa') RETURNING id`;
 const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},'DEMO-FLETE-10','10','Negro',500,'HNL',TRUE) RETURNING id`;
 await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},12,0)`;
 await db`INSERT INTO delivery_zones(department,service_type,shipping_minor,currency,eta_min_days,eta_max_days,provider,active)
 VALUES('Cortés','COURIER',6000,'HNL',1,2,'DEMO',TRUE),('Francisco Morazán','COURIER',12000,'HNL',3,4,'DEMO',TRUE) ON CONFLICT(department,service_type) DO UPDATE SET shipping_minor=EXCLUDED.shipping_minor,eta_min_days=EXCLUDED.eta_min_days,eta_max_days=EXCLUDED.eta_max_days,provider=EXCLUDED.provider,active=TRUE`;
 const browser=launch(["node","scripts/qa/checkout-fault-browser.cjs"],{...e,MR_QA_VARIANT:String(v.id)} as Record<string,string>);
 assert.equal(await browser.exited,0);
 const rows=await db`SELECT o.customer_name,o.status,o.grand_total_minor,f.type,f.department,f.municipality,f.address_line,f.address_reference,p.status AS pay,p.amount_minor FROM orders o LEFT JOIN fulfillments f ON f.order_id=o.id LEFT JOIN payments p ON p.order_id=o.id ORDER BY o.id`;
 console.log(JSON.stringify(rows,null,2));
 const by=(name:string)=>rows.find(x=>x.customer_name===name);
 assert.equal(Number(by("DEMO carrera").grand_total_minor),62000);
 assert.equal(Number(by("DEMO retiro").grand_total_minor),50000);
 if(e.MR_QA_BASELINE==="1"){assert.equal(by("DEMO retiro").address_line,"Dirección DEMO");console.log("BASELINE: pickup persisted address; mismatch observed in browser");}
 else {assert.equal(by("DEMO carrera").department,"Francisco Morazán");assert.equal(by("DEMO carrera").address_line,"Dirección DEMO corregida");assert.equal(by("DEMO carrera").address_reference,"Referencia DEMO corregida");assert.equal(by("DEMO retiro").address_line,null);assert.equal(by("DEMO retiro").municipality,null);assert.equal(by("DEMO retiro").address_reference,null);assert.equal(Number(by("DEMO tarifa cambia").amount_minor),65000);assert(rows.every(x=>x.status==="CONFIRMED"&&x.pay==="PENDING"));assert.equal(rows.length,3);console.log("PASS: three distinct pending payments; no duplicate orders or pickup addresses");}
 const [sales]=await db`SELECT count(*)::int AS n FROM inventory_movements WHERE movement_type='SALE'`;assert.equal(sales.n,0);
}finally{for(const ch of children.reverse()){try{ch.kill()}catch{}}await Promise.all(children.map(c=>c.exited));await db.close()}
