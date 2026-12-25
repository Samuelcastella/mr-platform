import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGPASSWORD&&e.PGDATABASE==="mr_paid_upgrade_demo"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.API_BASE_URL==="http://127.0.0.1:37891"&&e.PORT==="37891"&&e.INTERNAL_API_TOKEN&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID,"Refusing non-demo environment");
const db=new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database:e.PGDATABASE,tls:false});
const [identity]=await db`SELECT current_database() AS name,current_user AS username,current_setting('server_version_num') AS version`;
assert(identity.name==="mr_paid_upgrade_demo"&&identity.username==="mr_demo"&&String(identity.version).startsWith("18"));
const base=e.API_BASE_URL, store="http://127.0.0.1:37892",panel="http://127.0.0.1:37893";
let checks=0;
function ok(value:unknown,message:string){assert(value,message);console.log("ok",message);checks++}
async function api(path:string,body?:any,opts:{method?:string,internal?:boolean,key?:string,cookie?:string,csrf?:string,origin?:string}={}){
 const h:Record<string,string>={"content-type":"application/json"};
 if(opts.internal)h["x-internal-key"]=e.INTERNAL_API_TOKEN!;
 if(opts.key)h["idempotency-key"]=opts.key;
 if(opts.cookie)h.cookie=opts.cookie;
 if(opts.csrf)h["x-csrf-token"]=opts.csrf;
 const r=await fetch((opts.origin||base)+path,{method:opts.method||(body===undefined?"GET":"POST"),headers:h,...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:r.status,body:await r.json().catch(()=>({}))};
}
const email="paid-upgrade-demo@example.test",password="DEMO-fixture-only-9z!";
async function refs(){
 const [r]=await db`SELECT o.id,o.order_number,o.public_token,o.location_id,v.id AS variant_id,oi.id AS item_id,c.id AS checkout_id,c.public_token AS checkout_token,f.id AS fulfillment_id,f.public_token AS fulfillment_token,p.id AS payment_id FROM orders o JOIN order_items oi ON oi.order_id=o.id JOIN product_variants v ON v.id=oi.variant_id JOIN checkout_sessions c ON c.order_id=o.id JOIN fulfillments f ON f.order_id=o.id JOIN payments p ON p.checkout_session_id=c.id WHERE o.idempotency_key='paid-upgrade-demo-order'`;
 assert(r);return r;
}
async function inspect(r:any,partiallyRefunded:boolean){
 const o=await api("/v1/orders/"+r.id+"?token="+encodeURIComponent(r.public_token));
 ok(o.status===200 && o.body.order.id===Number(r.id)&&o.body.order.orderNumber===r.order_number&&o.body.order.grandTotalMinor===6000&&o.body.order.items[0].unitPriceMinor===3000&&o.body.order.items[0].quantity===2&&o.body.order.items[0].sku==="DEMO-PAID-10","historical order, exact item, L60 and L30 snapshot");
 const c=await api("/v1/checkouts/"+r.checkout_id+"?token="+encodeURIComponent(r.checkout_token));
 ok(c.status===200&&c.body.checkout.amountMinor===6000&&c.body.checkout.payment.status===(partiallyRefunded?"PARTIALLY_REFUNDED":"PAID"),"historical L60 and payment state");
 const f=await api("/v1/fulfillments/"+r.fulfillment_id+"?token="+encodeURIComponent(r.fulfillment_token));
 ok(f.status===200&&f.body.fulfillment.status==="DELIVERED","historical pickup delivered");
 const [v]=await db`SELECT quantity,reserved FROM inventory WHERE variant_id=${r.variant_id} AND location_id=${r.location_id}`;
 ok(Number(v.quantity)===(partiallyRefunded?1:0)&&Number(v.reserved)===0,"physical inventory and reservation");
 const [m]=await db`SELECT count(*)::int AS n,coalesce(sum(quantity),0)::int AS qty FROM inventory_movements WHERE reference=${"order:"+r.id} AND movement_type='SALE'`;
 ok(m.n===1&&m.qty===-2,"single historical SALE of two pieces");
 const [p]=await db`SELECT count(*)::int AS n,sum(amount_minor)::int AS amount FROM payments WHERE order_id=${r.id}`;
 ok(p.n===1&&p.amount===6000,"one payment, original amount untouched");
 const [orders]=await db`SELECT count(*)::int AS n FROM orders`;ok(orders.n===1,"no additional order");
}
async function loginAndReadOldPanel(r:any){
 const response=await fetch(panel+"/login",{method:"POST",redirect:"manual",body:new URLSearchParams({email,password})});
 ok(response.status===303,"deployed Control Center login against candidate API");
 const cookie=response.headers.getSetCookie().map(v=>v.split(";")[0]).join("; ");
 const csrf=cookie.split("; ").find(v=>v.startsWith("mrcc_csrf="))?.split("=")[1];assert(csrf&&cookie.includes("mrstaff="));
 const page=await fetch(panel+"/orders",{headers:{cookie}}),html=await page.text();
 ok(page.status===200&&html.includes(r.order_number)&&html.includes("L 60"),"deployed Control Center order BFF renders historical total");
 const proxy=await api("/api/v1/orders/"+r.id+"?token="+encodeURIComponent(r.public_token),undefined,{origin:store});
 ok(proxy.status===200&&proxy.body.order.orderNumber===r.order_number&&proxy.body.order.grandTotalMinor===6000,"deployed storefront proxy reads historical order");
 const pc=await api("/api/v1/checkouts/"+r.checkout_id+"?token="+encodeURIComponent(r.checkout_token),undefined,{origin:store});
 ok(pc.status===200&&pc.body.checkout.payment.status==="PAID"&&pc.body.checkout.amountMinor===6000,"deployed storefront proxy reads paid checkout");
 return {cookie,csrf};
}
async function receiptState(r:any){
 const [v]=await db`SELECT count(*)::int AS n,sum(amount_minor)::int AS amount FROM return_cash_receipts WHERE payment_id=${r.payment_id}`;
 ok(v.n===1&&v.amount===3000,"one historical L30 receipt retained");
 const [caseRow]=await db`SELECT id,status,resolution_status FROM return_cases WHERE order_id=${r.id}`;
 ok(caseRow.status==="COMPLETED"&&caseRow.resolution_status==="RESOLVED","candidate case preserved");
 return caseRow;
}
try{
 const phase=process.argv[2];
 if(phase==="seed"){
  const [count]=await db`SELECT count(*)::int AS n FROM orders`;assert(count.n===0);
  const [loc]=await db`SELECT id FROM locations WHERE type='store' AND active ORDER BY id LIMIT 1`;
  const [p]=await db`INSERT INTO products(name,slug,category,brand,status,default_condition) VALUES('Prenda DEMO pagada','demo-paid-upgrade','Ropa','DEMO','active','second_hand') RETURNING id`;
  const [v]=await db`INSERT INTO product_variants(product_id,sku,size,color,price,currency,active) VALUES(${p.id},'DEMO-PAID-10','10','Negro',30,'HNL',TRUE) RETURNING id`;
  await db`INSERT INTO inventory(variant_id,location_id,quantity,reserved) VALUES(${v.id},${loc.id},2,0)`;
  ok((await api("/v1/security/bootstrap",{email,displayName:"Operador DEMO",password},{internal:true})).status===201,"DEMO StaffUser");
  const o=await api("/v1/orders",{locationId:Number(loc.id),channel:"WEB",customer:{name:"Cliente DEMO",phone:"0000-0000"},items:[{variantId:Number(v.id),quantity:2}]},{key:"paid-upgrade-demo-order"});
  ok(o.status===201,"deployed API creates historical order");
  const f=await api("/v1/fulfillments",{orderId:o.body.order.id,orderToken:o.body.order.token,type:"STORE_PICKUP"},{key:"paid-upgrade-demo-fulfill"});
  ok(f.status===201,"deployed API pickup");
  const c=await api("/v1/checkouts",{orderId:o.body.order.id,orderToken:o.body.order.token,paymentMethod:"CASH"},{key:"paid-upgrade-demo-checkout"});
  ok(c.status===201&&c.body.checkout.payment.status==="PENDING","historical cash starts pending");
  for(const status of ["PREPARING","READY","DELIVERED"])ok((await api("/v1/internal/fulfillments/"+f.body.fulfillment.id+"/status",{status},{internal:true,method:"PATCH"})).status===200,"old pickup "+status);
  ok((await api("/v1/internal/payments/"+c.body.checkout.payment.id+"/status",{status:"PAID",reason:"DEMO only"},{internal:true,method:"PATCH"})).status===200,"old cash recorded paid DEMO");
  await db`UPDATE product_variants SET price=80 WHERE id=${v.id}`;
  await inspect(await refs(),false);
 }else if(phase==="candidate"){
  const r=await refs();await inspect(r,false);
  const staff=await loginAndReadOldPanel(r);
  const made=await api("/v1/orders/"+r.id+"/returns",{orderToken:r.public_token,requestedResolution:"REFUND",reasonCode:"FIT",items:[{orderItemId:Number(r.item_id),quantity:1}]},{key:"paid-upgrade-demo-return"});
  ok(made.status===201,"new API accepts partial return of old purchase");
  const d="/v1/internal/returns/"+made.body.returnCase.id;
  for(const [step,body] of [["approve",{}],["receive",{locationId:Number(r.location_id)}]] as const)ok([200,201].includes((await api(d+"/"+step,body,{internal:true,key:"paid-upgrade-demo-"+step})).status),"return "+step);
  const line=(await api(d,undefined,{internal:true})).body.returnCase.items[0];
  ok((await api(d+"/inspect",{items:[{returnItemId:line.id,dispositions:[{disposition:"RESTOCK",quantity:1}]}]},{internal:true,key:"paid-upgrade-demo-inspect"})).status===201,"one piece restored");
  ok((await api(d+"/complete",{},{internal:true,key:"paid-upgrade-demo-complete"})).status===200,"physical complete");
  const pending=await api("/v1/orders/"+r.id+"/returns?token="+encodeURIComponent(r.public_token));
  ok(pending.body.returns[0].resolutionStatus==="PENDING_HANDOFF"&&!pending.body.returns[0].cashReceipt,"no refund before evidence");
  const [p]=await db`SELECT status,amount_minor FROM payments WHERE id=${r.payment_id}`;
  ok(p.status==="PAID"&&Number(p.amount_minor)===6000,"payment still paid before receipt");
  const quote=await api(d+"/cash-receipt",undefined,staff);
  ok(quote.body.eligible&&quote.body.quote.amountMinor===3000&&quote.body.quote.collectedMinor===6000,"historical amount despite new L80 price");
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Tegucigalpa",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const ev={amountMinor:3000,receiptReference:"DEMO-UPGRADE-RECEIPT",disbursedOn:today,disbursed:true};
  const receipt=()=>api(d+"/cash-receipt",ev,{...staff,key:"paid-upgrade-demo-receipt"});
  const twice=await Promise.all([receipt(),receipt()]);
  ok(twice.every(x=>[200,201].includes(x.status)),"same receipt idempotency");
  await inspect(r,true); await receiptState(r);
 }else if(phase==="verify-old"){
  const r=await refs();await inspect(r,true);await receiptState(r);
  const old=await api("/v1/orders/"+r.id+"/returns?token="+encodeURIComponent(r.public_token));
  console.log("old returns route status",old.status,"receipt exposed",Boolean(old.body.returns?.[0]?.cashReceipt));
  ok(old.status===405&&!old.body.returns?.[0]?.cashReceipt,"old public API lacks new receipt view; rollback is readback, not full after-sales compatibility");
 }else if(phase==="verify-candidate"){
  const r=await refs();await inspect(r,true);await receiptState(r);
  const history=await api("/v1/orders/"+r.id+"/returns?token="+encodeURIComponent(r.public_token));
  ok(history.status===200&&history.body.returns[0].cashReceipt.amountMinor===3000&&history.body.returns[0].resolutionStatus==="RESOLVED","forward recovery exposes original partial receipt");
 }else throw Error("unknown phase");
 console.log("PASS",phase,checks);
}finally{await db.close()}
