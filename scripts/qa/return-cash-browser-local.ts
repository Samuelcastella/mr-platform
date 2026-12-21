import {SQL} from "bun";
import assert from "node:assert/strict";
if(Bun.env.ALLOW_DESTRUCTIVE_TEST_DB!=="true"||Bun.env.PGUSER!=="mr_demo"||Bun.env.PGPASSWORD===undefined||Bun.env.PGHOST!=="127.0.0.1"||Bun.env.PGPORT!=="55678"||Bun.env.PGDATABASE!=="mr_retiro_demo"||Bun.env.API_BASE_URL!=="http://127.0.0.1:37891")throw Error("Fixture local únicamente");
const db=new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:Bun.env.PGPASSWORD!,database:"mr_retiro_demo",tls:false});
const [r]=await db`SELECT o.id,o.order_number,o.public_token,o.status,o.created_at,c.id checkout_id,c.public_token checkout_token,f.id fulfillment_id,f.public_token fulfillment_token FROM orders o JOIN checkout_sessions c ON c.order_id=o.id JOIN fulfillments f ON f.order_id=o.id JOIN order_items oi ON oi.order_id=o.id JOIN product_variants v ON v.id=oi.variant_id JOIN products p ON p.id=v.product_id WHERE p.slug LIKE 'demo-cash-%' LIMIT 1`;
assert.ok(r);
const ref={id:Number(r.id),orderNumber:r.order_number,token:r.public_token,status:r.status,createdAt:r.created_at,checkoutId:Number(r.checkout_id),checkoutToken:r.checkout_token,paymentMethod:"CASH",paymentStatus:"PAID",grandTotalMinor:6000,currency:"HNL",fulfillmentId:Number(r.fulfillment_id),fulfillmentToken:r.fulfillment_token,fulfillmentType:"STORE_PICKUP",fulfillmentStatus:"DELIVERED"};
const node=Bun.which("node")!;
const server=Bun.spawn([node,"web/storefront/server.js"],{env:{PATH:Bun.env.PATH!,PORT:"37892",CATALOG_API_URL:"http://127.0.0.1:37891"},stdout:"inherit",stderr:"inherit"});
try{
 for(let i=0;i<50;i++){try{if((await fetch("http://127.0.0.1:37892/ready")).ok)break}catch{}await Bun.sleep(100)}
 const browser=Bun.spawn([node,import.meta.dir+"/return-cash-browser.cjs"],{env:{...process.env,MR_BROWSER_REF:JSON.stringify(ref)},stdout:"inherit",stderr:"inherit"});
 assert.equal(await browser.exited,0);
}finally{server.kill();await db.close()}
