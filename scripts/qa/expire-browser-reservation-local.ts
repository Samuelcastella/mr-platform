import {SQL} from "bun";
import assert from "node:assert/strict";
const e=Bun.env;
assert(e.PGHOST==="127.0.0.1"&&e.PGPORT==="55678"&&e.PGUSER==="mr_demo"&&e.PGPASSWORD&&e.PGDATABASE==="mr_browser_demo"&&e.ALLOW_DESTRUCTIVE_TEST_DB==="true"&&e.API_BASE_URL==="http://127.0.0.1:37891"&&!e.DATABASE_URL&&!e.FINANCING_DATABASE_URL&&!e.CATALOG_API_URL&&!e.RAILWAY_ENVIRONMENT_ID);
const id=Number(process.argv[2]); assert(Number.isSafeInteger(id)&&id>0);
const db=new SQL({hostname:"127.0.0.1",port:55678,username:"mr_demo",password:e.PGPASSWORD,database:"mr_browser_demo",tls:false});
try{
 const [identity]=await db`SELECT current_database() AS name,current_user AS username`;assert(identity.name==="mr_browser_demo"&&identity.username==="mr_demo");
 const rows=await db`UPDATE inventory_reservations r SET expires_at=NOW()-INTERVAL '1 minute' FROM orders o,order_items i WHERE r.order_id=o.id AND i.order_id=o.id AND i.variant_id=r.variant_id AND o.id=${id} AND o.status='PENDING_CONFIRMATION' AND i.sku_snapshot='DEMO-SINGLE-10' AND r.status='ACTIVE' RETURNING r.id`;
 assert.equal(rows.length,1,"one exact DEMO active reserve");
}finally{await db.close()}
