import {expirePickupHoldInTx,pickupHoldView} from "./pickup-holds";
import {auditActor,permissionAllowed,readStaffSession,requireStaffPermission,writeAuditEvent} from "./auth";
type DB=any;
const json=(b:unknown,status=200)=>Response.json(b,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const readPerms=["orders.read","payments.read"];
const confirmPerm="payments.confirm_manual";
const mode="web_pickup_cash_received_by_staff";
export async function ensureWebPickupCashSchema(db:DB){
 await db`CREATE TABLE IF NOT EXISTS web_pickup_cash_receipts(
   id BIGSERIAL PRIMARY KEY, payment_id BIGINT NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
   order_id BIGINT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
   location_id BIGINT NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
   amount_minor BIGINT NOT NULL CHECK(amount_minor>0), currency CHAR(3) NOT NULL CHECK(currency='HNL'),
   receipt_reference TEXT NOT NULL UNIQUE CHECK(receipt_reference~'^[A-Z0-9][A-Z0-9._-]{2,79}$'),
   staff_user_id BIGINT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
   recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
 )`;
}

async function snapshots(db:DB,id:number|null,locationId:number|null=null){
 return await db`SELECT o.id,o.order_number,o.location_id,o.status AS order_status,o.currency,o.grand_total_minor,o.shipping_total_minor,
   f.id AS fulfillment_id,f.status AS fulfillment_status,f.currency AS fulfillment_currency,f.quoted_shipping_minor,
   c.id AS checkout_id,c.status AS checkout_status,c.payment_method,c.amount_minor AS checkout_amount,c.currency AS checkout_currency,
   p.id AS payment_id,p.status AS payment_status,p.method,p.provider,p.amount_minor,p.currency AS payment_currency,
   p.external_reference,p.evidence->>'mode' AS evidence_mode,
   EXISTS(SELECT 1 FROM cancellation_reviews cr WHERE cr.order_id=o.id AND cr.status IN ('REQUESTED','REVIEWING')) AS cancellation_review_active,
   w.id AS receipt_id,w.location_id AS receipt_location_id,w.amount_minor AS receipt_amount,w.receipt_reference,w.recorded_at,w.staff_user_id,
   EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id) AND NOT EXISTS(
     SELECT 1 FROM order_items i WHERE i.order_id=o.id AND NOT EXISTS(
       SELECT 1 FROM inventory_reservations ir JOIN inventory inv ON inv.variant_id=ir.variant_id AND inv.location_id=ir.location_id
       WHERE ir.order_id=o.id AND ir.variant_id=i.variant_id AND ir.location_id=o.location_id
       AND ir.status='ACTIVE' AND ir.quantity=i.quantity AND (ir.expires_at IS NULL OR ir.expires_at>clock_timestamp())
       AND inv.quantity>=i.quantity AND inv.reserved>=i.quantity
     )) AS intact
 FROM orders o JOIN fulfillments f ON f.order_id=o.id AND f.type='STORE_PICKUP'
 JOIN checkout_sessions c ON c.order_id=o.id
 JOIN payments p ON p.order_id=o.id AND p.checkout_session_id=c.id
 LEFT JOIN web_pickup_cash_receipts w ON w.order_id=o.id AND w.payment_id=p.id
 WHERE o.channel='WEB' AND (${id}::bigint IS NULL OR o.id=${id})
 AND (${locationId}::bigint IS NULL OR (o.location_id=${locationId} AND p.method='CASH' AND ((o.status='READY' AND f.status='READY') OR w.id IS NOT NULL)))
 ORDER BY (p.status='PENDING') DESC,o.updated_at DESC,o.id DESC LIMIT 100`;
}
async function snapshot(db:DB,id:number){return (await snapshots(db,id))[0]}
function eligible(r:any){
 return r&&r.payment_method==="CASH"&&r.method==="CASH"&&r.provider==="OFFLINE"&&
  r.currency==="HNL"&&r.fulfillment_currency==="HNL"&&r.checkout_currency==="HNL"&&r.payment_currency==="HNL"&&
  Number(r.shipping_total_minor)===0&&Number(r.quoted_shipping_minor)===0&&
  String(r.checkout_amount)===String(r.amount_minor)&&String(r.amount_minor)===String(r.grand_total_minor)&&
  Number.isSafeInteger(Number(r.amount_minor))&&Number(r.amount_minor)>0&&r.checkout_status==="COMPLETED";
}
const receiptIntact=(r:any)=>r&&r.receipt_id&&String(r.receipt_location_id)===String(r.location_id)&&r.evidence_mode===mode&&r.external_reference===r.receipt_reference&&String(r.receipt_amount)===String(r.amount_minor)&&["PAID","PARTIALLY_REFUNDED","REFUNDED"].includes(r.payment_status);
const canRecord=(r:any)=>eligible(r)&&r.intact&&!r.cancellation_review_active&&r.order_status==="READY"&&r.fulfillment_status==="READY"&&r.payment_status==="PENDING"&&!r.receipt_id;
function detail(r:any,can:boolean){
 const receipt=r.receipt_id?{id:String(r.receipt_id),amountMinor:Number(r.receipt_amount),currency:"HNL",reference:r.receipt_reference,recordedAt:r.recorded_at}:null;
 return {id:Number(r.id),orderNumber:r.order_number,locationId:Number(r.location_id),orderStatus:r.order_status,
  pickupStatus:r.fulfillment_status,paymentStatus:r.payment_status,expectedAmountMinor:Number(r.grand_total_minor),currency:r.currency,
  canRecord:can&&canRecord(r),cancellationReviewActive:r.cancellation_review_active===true,receipt,needsReview:!eligible(r)||(receipt?!receiptIntact(r):!canRecord(r))};
}
async function withHold(db:DB,r:any,can:boolean){const d=detail(r,can),pickupHold=await pickupHoldView(db,Number(r.id));return {...d,canRecord:d.canRecord&&!(pickupHold&&["DUE","REVIEW"].includes(pickupHold.state)),pickupHold}}
export async function handleWebPickupCash(req:Request,url:URL,db:DB){
 const base="/v1/internal/web-pickup-cash";
 if(url.pathname===base){
  if(req.method!=="GET")return json({error:"method_not_allowed"},405);
  const actor=await readStaffSession(req,db);if(!actor)return json({error:"unauthorized"},401);
  const locations=(await db`SELECT id,name FROM locations WHERE active ORDER BY name,id`).filter((l:any)=>readPerms.every(p=>permissionAllowed(actor.grants,p,Number(l.id))));
  if(!locations.length)return json({error:"forbidden"},403);
  const raw=url.searchParams.get("locationId");
  if(raw===null)return json({locations,data:[]});
  const loc=Number(raw);if(!locations.some((l:any)=>Number(l.id)===loc))return json({error:"forbidden"},403);
  // Queue pending first; already recorded receipts remain findable for readback.
  const rows=await snapshots(db,null,loc);
  const data=await Promise.all(rows.map(async(r:any)=>withHold(db,r,permissionAllowed(actor.grants,confirmPerm,loc))));
  return json({locations,data,locationId:loc});
 }
 const match=url.pathname.match(/^\/v1\/internal\/web-pickup-cash\/(\d+)$/);if(!match)return null;
 if(!["GET","POST"].includes(req.method))return json({error:"method_not_allowed"},405);
 const id=Number(match[1]);if(!Number.isSafeInteger(id)||id<1)return json({error:"not_found"},404);
 if(!await readStaffSession(req,db))return json({error:"unauthorized"},401);
 const [loc]=await db`SELECT location_id FROM orders WHERE id=${id} AND channel='WEB'`;
 if(!loc)return json({error:"not_found"},404);
 const locationId=Number(loc.location_id);
 const auth=await requireStaffPermission(req,db,"orders.read",{locationId,requireCsrf:req.method==="POST"});if(!auth.ok)return auth.response;
 const can=(p:string)=>permissionAllowed(auth.actor.grants,p,locationId);
 if(!can("payments.read")||(req.method==="POST"&&!can(confirmPerm)))return json({error:"forbidden"},403);
 if(req.method==="GET"){const r=await snapshot(db,id);return r&&r.method==="CASH"?json(await withHold(db,r,can(confirmPerm))):json({error:"not_found"},404)}
 if(Number(req.headers.get("content-length")||0)>8192)return json({error:"payload_too_large"},413);
 let b:any;try{b=await req.json()}catch{return json({error:"invalid_json"},400)}
 const reference=typeof b?.reference==="string"?b.reference.trim().toUpperCase():"";
 if(b?.confirmed!==true||!Number.isSafeInteger(b.amountMinor)||b.amountMinor<1||!/^[A-Z0-9][A-Z0-9._-]{2,79}$/.test(reference))
   return json({error:"confirmation_required",status:400},400);
 const result=await db.begin(async(tx:DB)=>{
   const [order]=await tx`SELECT id,location_id FROM orders WHERE id=${id} FOR UPDATE`;
   if(!order||Number(order.location_id)!==locationId)return {error:"not_found",status:404};
   const hold=await expirePickupHoldInTx(tx,id);if(hold!=="not_due")return {error:hold==="expired"?"pickup_hold_expired":"pickup_hold_requires_review",status:409};
   const r=await snapshot(tx,id);if(!r||!eligible(r))return {error:"action_not_available",status:409};
   if(r.receipt_id&&!receiptIntact(r))return {error:"payment_reconciliation_required",status:409};
   if(r.receipt_id)return Number(r.receipt_amount)===b.amountMinor&&r.receipt_reference===reference
     ?{ok:true,replayed:true}:{error:"payment_evidence_conflict",status:409};
   if(!canRecord(r))return {error:"action_not_available",status:409};
   if(Number(r.amount_minor)!==b.amountMinor)return {error:"amount_mismatch",status:409};
   const [receipt]=await tx`INSERT INTO web_pickup_cash_receipts(payment_id,order_id,location_id,amount_minor,currency,receipt_reference,staff_user_id)
     VALUES(${Number(r.payment_id)},${id},${locationId},${b.amountMinor},'HNL',${reference},${auth.actor.userId})
     ON CONFLICT DO NOTHING RETURNING id`;
   if(!receipt)return {error:"receipt_reference_conflict",status:409};
   const updated=await tx`UPDATE payments SET status='PAID',external_reference=${reference},
     evidence=jsonb_build_object('reference',${reference}::text,'mode',${mode}::text),updated_at=NOW()
     WHERE id=${Number(r.payment_id)} AND status='PENDING' RETURNING id`;
   if(!updated.length)throw new Error("payment_state_changed");
   await tx`INSERT INTO payment_status_history(payment_id,from_status,to_status,actor,reason)
     VALUES(${Number(r.payment_id)},'PENDING','PAID',${"staff:"+auth.actor.userId},${mode})`;
   await writeAuditEvent(tx,{...auditActor(auth.actor),action:"web_pickup.cash_recorded",resourceType:"Order",resourceId:id,locationId,outcome:"SUCCESS",
     metadata:{receiptId:Number(receipt.id),paymentId:Number(r.payment_id),amountMinor:b.amountMinor,currency:"HNL"}});
   return {ok:true,replayed:false};
 }).catch(()=>({error:"payment_reconciliation_required",status:409}));
 if(result.error)return json(result,result.status||409);
 const r=await snapshot(db,id);return json({...await withHold(db,r,can(confirmPerm)),replayed:result.replayed},result.replayed?200:201);
}
