import {hasActiveAddressReview} from "./address-review";
import {handlePaidCancellation,paidCancellationView,paidAuthorizationActive} from "./paid-cancellation";
import {auditActor,permissionAllowed,readStaffSession,requireStaffPermission,writeAuditEvent} from "./auth";
import {releaseReservations} from "./orders";
type DB=any;
const json=(b:unknown,status=200)=>Response.json(b,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const reasons=new Set(["CHANGED_MIND","CANNOT_PICK_UP","DELIVERY_CHANGE","ORDER_ERROR","OTHER"]);
const scopes=["orders.read","orders.cancel","payments.read"];
export async function ensureCancellationReviewSchema(db:DB){
 await db`CREATE TABLE IF NOT EXISTS cancellation_reviews(
   id BIGSERIAL PRIMARY KEY,order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
   reason_code TEXT NOT NULL CHECK(reason_code IN ('CHANGED_MIND','CANNOT_PICK_UP','DELIVERY_CHANGE','ORDER_ERROR','OTHER')),
   status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK(status IN ('REQUESTED','REVIEWING','WITHDRAWN','RESOLVED_UNPAID')),
   idempotency_key TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
   reviewed_at TIMESTAMPTZ,reviewed_by BIGINT REFERENCES staff_users(id) ON DELETE RESTRICT,withdrawn_at TIMESTAMPTZ,
   UNIQUE(order_id,idempotency_key),
   CHECK((reviewed_at IS NULL)=(reviewed_by IS NULL)),
   CHECK((status='WITHDRAWN')=(withdrawn_at IS NOT NULL)),
   CHECK(status<>'REVIEWING' OR reviewed_at IS NOT NULL)
 )`;
 // Existing deployments have the original three-value CHECK.
 await db`DO $migration$ BEGIN
   IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='cancellation_reviews'::regclass
       AND conname='cancellation_reviews_status_check' AND pg_get_constraintdef(oid) NOT LIKE '%RESOLVED_UNPAID%') THEN
     ALTER TABLE cancellation_reviews DROP CONSTRAINT cancellation_reviews_status_check;
     ALTER TABLE cancellation_reviews ADD CONSTRAINT cancellation_reviews_status_check
       CHECK(status IN ('REQUESTED','REVIEWING','WITHDRAWN','RESOLVED_UNPAID'));
   END IF;
 END $migration$`;
 await db`CREATE TABLE IF NOT EXISTS cancellation_review_unpaid_resolutions(
   id BIGSERIAL PRIMARY KEY,review_id BIGINT NOT NULL UNIQUE REFERENCES cancellation_reviews(id) ON DELETE RESTRICT,
   order_id BIGINT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
   payment_id BIGINT NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
   location_id BIGINT NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
   reviewed_amount_minor BIGINT NOT NULL CHECK(reviewed_amount_minor>0),
   currency CHAR(3) NOT NULL CHECK(currency='HNL'),
   reference TEXT NOT NULL CHECK(length(reference) BETWEEN 3 AND 120),
   staff_user_id BIGINT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
   recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
 )`;
 await db`CREATE UNIQUE INDEX IF NOT EXISTS cancellation_reviews_one_active ON cancellation_reviews(order_id) WHERE status IN ('REQUESTED','REVIEWING')`;
 await db`CREATE INDEX IF NOT EXISTS cancellation_reviews_history_idx ON cancellation_reviews(order_id,id DESC)`;
 // A second browser/device may use a different key for the same active review.
 // Remember the alias (including conflicting attempts), so a tardy retry
 // after withdrawal cannot unexpectedly re-open the request.
 await db`CREATE TABLE IF NOT EXISTS cancellation_review_attempts(
   order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
   idempotency_key TEXT NOT NULL, review_id BIGINT NOT NULL REFERENCES cancellation_reviews(id) ON DELETE RESTRICT,
   reason_code TEXT NOT NULL CHECK(reason_code IN ('CHANGED_MIND','CANNOT_PICK_UP','DELIVERY_CHANGE','ORDER_ERROR','OTHER')),
   accepted BOOLEAN NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
   PRIMARY KEY(order_id,idempotency_key)
 )`;
}
export async function hasActiveCancellationReview(db:DB,orderId:number){
 const [r]=await db`SELECT EXISTS(SELECT 1 FROM cancellation_reviews WHERE order_id=${orderId} AND status IN ('REQUESTED','REVIEWING')) AS active`;
 return r?.active===true;
}
const active=(r:any)=>Boolean(r&&["REQUESTED","REVIEWING"].includes(r.status));
const map=(r:any)=>r?{id:Number(r.id),status:r.status,reasonCode:r.reason_code,createdAt:r.created_at,reviewedAt:r.reviewed_at||null,withdrawnAt:r.withdrawn_at||null}:null;
async function orderState(db:DB,id:number,lock=false){
 if(lock)await db`SELECT id FROM orders WHERE id=${id} FOR UPDATE`;
 const [o]=await db`SELECT o.id,o.public_token,o.channel,o.status,o.location_id,o.order_number,o.grand_total_minor,o.currency,
   f.status AS fulfillment_status, p.status AS payment_status,c.id AS checkout_id,p.id AS payment_id
 FROM orders o LEFT JOIN fulfillments f ON f.order_id=o.id LEFT JOIN checkout_sessions c ON c.order_id=o.id
 LEFT JOIN payments p ON p.order_id=o.id WHERE o.id=${id}`;
 return o;
}
const eligible=(o:any)=>Boolean(o&&o.channel==="WEB"&&["CONFIRMED","PROCESSING","READY"].includes(o.status)&&
 (o.checkout_id||o.payment_id)&&(!o.fulfillment_status||["PENDING","PREPARING","READY"].includes(o.fulfillment_status)));
async function latest(db:DB,id:number){
 return (await db`SELECT * FROM cancellation_reviews WHERE order_id=${id} ORDER BY id DESC LIMIT 1`)[0];
}
const customerView=async(db:DB,o:any,r:any)=>{const authorized=r?await paidAuthorizationActive(db,Number(r.id)):false;return {review:map(r),cashResolutionAuthorized:authorized,canRequest:!['RESOLVED_UNPAID','RESOLVED_CASH'].includes(r?.status)&&eligible(o)&&!active(r)&&!await hasActiveAddressReview(db,Number(o.id)),addressReviewActive:await hasActiveAddressReview(db,Number(o.id)),canWithdraw:!authorized&&active(r)&&eligible(o),orderStatus:['RESOLVED_UNPAID','RESOLVED_CASH'].includes(r?.status)?'CANCELLED':o.status}};
// The narrower unpaid path is deliberately not a refund or financial policy.
// Payment and delivery evidence must be completely absent. Reservation lines
// must agree in both directions; a missing/extra line causes manual review.
export async function unpaidSnapshot(db:DB,orderId:number){
 const [r]=await db`SELECT o.status AS order_status,o.location_id,o.grand_total_minor,o.currency,
    f.id AS fulfillment_id,f.status AS fulfillment_status,c.id AS checkout_id,p.id AS payment_id,
    (o.channel='WEB' AND o.currency='HNL' AND o.shipping_total_minor=0
      AND ((o.status='CONFIRMED' AND f.status='PENDING') OR (o.status='PROCESSING' AND f.status='PREPARING') OR (o.status='READY' AND f.status='READY'))
      AND f.type='STORE_PICKUP' AND f.currency='HNL' AND f.quoted_shipping_minor=0 AND f.proof_of_delivery='{}'::jsonb
      AND c.status='COMPLETED' AND c.payment_method='CASH' AND c.currency='HNL'
      AND p.provider='OFFLINE' AND p.method='CASH' AND p.status='PENDING' AND p.currency='HNL'
      AND p.amount_minor=c.amount_minor AND p.amount_minor=o.grand_total_minor AND p.amount_minor>0
      AND NULLIF(trim(p.external_reference),'') IS NULL
      AND p.evidence IN ('{}'::jsonb,'{"reference":null,"note":null}'::jsonb,to_jsonb('{"reference":null,"note":null}'::text))
      AND NOT EXISTS(SELECT 1 FROM payment_status_history h WHERE h.payment_id=p.id AND h.to_status<>'PENDING')
      AND (SELECT count(*) FROM payment_attempts a WHERE a.payment_id=p.id)=1
      AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.payment_id=p.id AND a.provider='OFFLINE' AND a.status='PENDING' AND a.provider_reference IS NULL)
      AND NOT EXISTS(SELECT 1 FROM web_pickup_cash_receipts w WHERE w.order_id=o.id OR w.payment_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM return_cases rc WHERE rc.order_id=o.id)
      AND NOT EXISTS(SELECT 1 FROM fulfillment_status_history h WHERE h.fulfillment_id=f.id AND h.to_status NOT IN ('PENDING','PREPARING','READY'))
      AND NOT EXISTS(SELECT 1 FROM inventory_movements m WHERE m.reference='order:'||o.id::text AND m.movement_type='SALE')
      AND EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id)
      AND NOT EXISTS(
        SELECT i.variant_id,sum(i.quantity) AS quantity FROM order_items i WHERE i.order_id=o.id GROUP BY i.variant_id
        EXCEPT SELECT ir.variant_id,ir.quantity::bigint FROM inventory_reservations ir JOIN inventory inv
          ON inv.variant_id=ir.variant_id AND inv.location_id=ir.location_id
          WHERE ir.order_id=o.id AND ir.location_id=o.location_id AND ir.status='ACTIVE'
          AND ir.expires_at IS NULL AND inv.reserved>=ir.quantity AND inv.quantity>=ir.quantity)
      AND NOT EXISTS(
        SELECT ir.variant_id,ir.quantity::bigint FROM inventory_reservations ir WHERE ir.order_id=o.id
        EXCEPT SELECT i.variant_id,sum(i.quantity) FROM order_items i WHERE i.order_id=o.id GROUP BY i.variant_id)
      AND NOT EXISTS(SELECT 1 FROM inventory_reservations ir WHERE ir.order_id=o.id AND (ir.location_id<>o.location_id OR ir.status<>'ACTIVE' OR ir.expires_at IS NOT NULL))
    ) IS TRUE AS eligible
    FROM orders o JOIN fulfillments f ON f.order_id=o.id JOIN checkout_sessions c ON c.order_id=o.id
    JOIN payments p ON p.order_id=o.id AND p.checkout_session_id=c.id WHERE o.id=${orderId}`;
 return r;
}
const resolutionView=(r:any)=>({id:Number(r.id),amountMinor:Number(r.reviewed_amount_minor),currency:r.currency,reference:r.reference,recordedAt:r.recorded_at});
async function resolveUnpaid(req:Request,db:DB,id:number){
 if(!await readStaffSession(req,db))return json({error:"unauthorized"},401);
 const [loc]=await db`SELECT o.location_id,r.order_id FROM cancellation_reviews r JOIN orders o ON o.id=r.order_id WHERE r.id=${id}`;
 if(!loc)return json({error:"not_found"},404);
 const locationId=Number(loc.location_id),orderId=Number(loc.order_id);
 const auth=await requireStaffPermission(req,db,"orders.cancel",{locationId,requireCsrf:true});if(!auth.ok)return auth.response;
 if(![...scopes,"payments.confirm_manual"].every(p=>permissionAllowed(auth.actor.grants,p,locationId)))return json({error:"forbidden"},403);
 if(Number(req.headers.get("content-length")||0)>8192)return json({error:"payload_too_large"},413);
 let b:any;try{b=await req.json()}catch{return json({error:"invalid_json"},400)}
 const reference=typeof b?.reference==="string"?b.reference.trim():"";
 if(b?.confirmed!==true||!Number.isSafeInteger(b.amountMinor)||b.amountMinor<=0||b.currency!=="HNL"||reference.length<3||reference.length>120)return json({error:"confirmation_required"},400);
 try{
  const result=await db.begin(async(tx:DB)=>{
   const [o]=await tx`SELECT id,location_id,status FROM orders WHERE id=${orderId} FOR UPDATE`;
   if(!o||Number(o.location_id)!==locationId)return {error:"not_found",status:404};
   const [r]=await tx`SELECT * FROM cancellation_reviews WHERE id=${id} AND order_id=${orderId}`;
   if(!r)return {error:"not_found",status:404};
   const [prior]=await tx`SELECT * FROM cancellation_review_unpaid_resolutions WHERE review_id=${id}`;
   if(prior)return Number(prior.reviewed_amount_minor)===b.amountMinor&&prior.reference===reference
      ?{resolution:resolutionView(prior),replayed:true}:{error:"resolution_conflict",status:409};
   if(r.status!=="REVIEWING")return {error:"review_not_available",status:409};
   await tx`SELECT id FROM payments WHERE order_id=${orderId} FOR UPDATE`;
   await tx`SELECT inv.variant_id FROM inventory inv JOIN inventory_reservations ir ON ir.variant_id=inv.variant_id AND ir.location_id=inv.location_id
     WHERE ir.order_id=${orderId} ORDER BY inv.variant_id,inv.location_id FOR UPDATE OF inv`;
   const snap=await unpaidSnapshot(tx,orderId);
   if(!snap?.eligible||Number(snap.grand_total_minor)!==b.amountMinor)return {error:"payment_reconciliation_required",status:409};
   const actor="staff:"+auth.actor.userId,reason="reviewed_unpaid_web_pickup";
   const [receipt]=await tx`INSERT INTO cancellation_review_unpaid_resolutions(review_id,order_id,payment_id,location_id,reviewed_amount_minor,currency,reference,staff_user_id)
     VALUES(${id},${orderId},${snap.payment_id},${locationId},${b.amountMinor},'HNL',${reference},${auth.actor.userId}) RETURNING *`;
   await releaseReservations(tx,orderId,"RELEASED");
   await tx`UPDATE payments SET status='CANCELLED',updated_at=NOW() WHERE id=${snap.payment_id}`;
   await tx`UPDATE checkout_sessions SET status='CANCELLED',updated_at=NOW() WHERE id=${snap.checkout_id}`;
   await tx`UPDATE fulfillments SET status='CANCELLED',updated_at=NOW() WHERE id=${snap.fulfillment_id}`;
   await tx`UPDATE orders SET status='CANCELLED',cancellation_reason=${reason},updated_at=NOW() WHERE id=${orderId}`;
   await tx`UPDATE cancellation_reviews SET status='RESOLVED_UNPAID' WHERE id=${id}`;
   await tx`INSERT INTO payment_status_history(payment_id,from_status,to_status,actor,reason) VALUES(${snap.payment_id},'PENDING','CANCELLED',${actor},${reason})`;
   await tx`INSERT INTO order_status_history(order_id,from_status,to_status,actor,reason) VALUES(${orderId},${snap.order_status},'CANCELLED',${actor},${reason})`;
   await tx`INSERT INTO fulfillment_status_history(fulfillment_id,from_status,to_status,actor,reason) VALUES(${snap.fulfillment_id},${snap.fulfillment_status},'CANCELLED',${actor},${reason})`;
   await tx`INSERT INTO fulfillment_tracking_events(fulfillment_id,event_type,status,description) VALUES(${snap.fulfillment_id},'STATUS_CHANGED','CANCELLED','Cancelación revisada sin cobro')`;
   await writeAuditEvent(tx,{...auditActor(auth.actor),action:"cancellation_review.resolved_unpaid",resourceType:"CancellationReview",resourceId:id,locationId,outcome:"SUCCESS",metadata:{orderId,paymentId:Number(snap.payment_id),resolutionId:Number(receipt.id),amountMinor:b.amountMinor,currency:"HNL"}});
   return {resolution:resolutionView(receipt),replayed:false};
  });
  return json(result,result.error?result.status||409:result.replayed?200:201);
 }catch{return json({error:"resolution_result_unknown",status:409},409)}
}
export async function handleCancellationReview(req:Request,url:URL,db:DB){
 const publicPath=url.pathname.match(/^\/v1\/orders\/(\d+)\/cancellation-review(\/withdraw)?$/);
 if(publicPath){
  const id=Number(publicPath[1]),withdraw=Boolean(publicPath[2]);
  if(!Number.isSafeInteger(id)||id<1)return json({error:"not_found"},404);
  if(req.method==="GET"&&!withdraw){
   const token=url.searchParams.get("token")||"";
   if(!token||token.length>80)return json({error:"token_required"},401);
   const o=await orderState(db,id);if(!o||o.public_token!==token||o.channel!=="WEB")return json({error:"not_found"},404);
   return json(await customerView(db,o,await latest(db,id)));
  }
  if(req.method!=="POST")return json({error:"method_not_allowed"},405);
  if(Number(req.headers.get("content-length")||0)>8192)return json({error:"payload_too_large"},413);
  let b:any;try{b=await req.json()}catch{return json({error:"invalid_json"},400)}
  const token=typeof b?.orderToken==="string"?b.orderToken:"";
  if(!token||token.length>80)return json({error:"token_required"},401);
  const key=req.headers.get("idempotency-key")||"";
  if(b?.confirmed!==true||(withdraw?(!Number.isSafeInteger(b.reviewId)||b.reviewId<1):(!reasons.has(b.reasonCode)||!/^[A-Za-z0-9._:-]{8,128}$/.test(key))))
   return json({error:"confirmation_required"},400);
  const outcome=await db.begin(async(tx:DB)=>{
   const o=await orderState(tx,id,true);
   if(!o||o.public_token!==token||o.channel!=="WEB")return {error:"not_found",status:404};
   if(withdraw){
    const [r]=await tx`SELECT * FROM cancellation_reviews WHERE id=${b.reviewId} AND order_id=${id}`;
    if(!r)return {error:"not_found",status:404};
    // Replaying a withdrawn ID is harmless, even if another request is now active.
    if(r.status==="WITHDRAWN")return {ok:true,created:false,o,r};
    if(!eligible(o)||!active(r)||await paidAuthorizationActive(tx,Number(r.id)))return {error:"review_not_withdrawable",status:409};
    const [updated]=await tx`UPDATE cancellation_reviews SET status='WITHDRAWN',withdrawn_at=clock_timestamp() WHERE id=${r.id} RETURNING *`;
    await writeAuditEvent(tx,{actorType:"SYSTEM",actorService:"customer_order_token",action:"cancellation_review.withdrawn",resourceType:"CancellationReview",resourceId:String(r.id),locationId:Number(o.location_id),outcome:"SUCCESS"});
    return {ok:true,created:false,o,r:updated};
   }
   const [replay]=await tx`SELECT * FROM cancellation_reviews WHERE order_id=${id} AND idempotency_key=${key}`;
   if(replay)return replay.reason_code===b.reasonCode?{ok:true,created:false,o,r:replay}:{error:"idempotency_conflict",status:409};
   const [alias]=await tx`SELECT a.reason_code AS attempt_reason,a.accepted,r.* FROM cancellation_review_attempts a
     JOIN cancellation_reviews r ON r.id=a.review_id AND r.order_id=a.order_id WHERE a.order_id=${id} AND a.idempotency_key=${key}`;
   if(alias){
    if(alias.attempt_reason!==b.reasonCode)return {error:"idempotency_conflict",status:409};
    return alias.accepted?{ok:true,created:false,o,r:alias}:{error:"review_already_open",status:409};
   }
   if(!eligible(o)||await hasActiveAddressReview(tx,id))return {error:"review_not_available",status:409};
   const current=await latest(tx,id);
   if(active(current)){
    const accepted=current.reason_code===b.reasonCode;
    await tx`INSERT INTO cancellation_review_attempts(order_id,idempotency_key,review_id,reason_code,accepted)
      VALUES(${id},${key},${current.id},${b.reasonCode},${accepted})`;
    return accepted?{ok:true,created:false,o,r:current}:{error:"review_already_open",status:409};
   }
   const [r]=await tx`INSERT INTO cancellation_reviews(order_id,reason_code,idempotency_key) VALUES(${id},${b.reasonCode},${key}) RETURNING *`;
   await writeAuditEvent(tx,{actorType:"SYSTEM",actorService:"customer_order_token",action:"cancellation_review.requested",resourceType:"CancellationReview",resourceId:String(r.id),locationId:Number(o.location_id),outcome:"SUCCESS",reason:b.reasonCode});
   return {ok:true,created:true,o,r};
  }).catch(()=>({error:"review_result_unknown",status:409}));
  if(outcome.error)return json(outcome,outcome.status||409);
  const current=await latest(db,id);
  // Keep the receipt for the exact replay while reporting current eligibility.
  return json({...await customerView(db,outcome.o,current),review:map(outcome.r),currentReview:map(current)},outcome.created?201:200);
 }
 const base="/v1/internal/cancellation-reviews";
 if(url.pathname===base){
  if(req.method!=="GET")return json({error:"method_not_allowed"},405);
  const actor=await readStaffSession(req,db);if(!actor)return json({error:"unauthorized"},401);
  const locations=(await db`SELECT id,name FROM locations ORDER BY name,id`).filter((l:any)=>scopes.every(p=>permissionAllowed(actor.grants,p,Number(l.id))));
  if(!locations.length)return json({error:"forbidden"},403);
  const raw=url.searchParams.get("locationId");if(raw===null)return json({locations,data:[]});
  const loc=Number(raw);if(!locations.some((l:any)=>Number(l.id)===loc))return json({error:"forbidden"},403);
  const rows=await db`SELECT r.*,o.id AS order_id,o.order_number,o.status AS order_status,o.grand_total_minor,o.currency,
    p.status AS payment_status,f.status AS fulfillment_status,ur.id AS resolution_id,ur.reference AS resolution_reference,ur.recorded_at AS resolution_recorded_at FROM cancellation_reviews r JOIN orders o ON o.id=r.order_id
    LEFT JOIN payments p ON p.order_id=o.id LEFT JOIN fulfillments f ON f.order_id=o.id
    LEFT JOIN cancellation_review_unpaid_resolutions ur ON ur.review_id=r.id AND ur.order_id=o.id AND ur.location_id=o.location_id
    WHERE o.location_id=${loc} ORDER BY (r.status IN ('REQUESTED','REVIEWING')) DESC,r.created_at DESC,r.id DESC LIMIT 100`;
  const canConfirm=permissionAllowed(actor.grants,"payments.confirm_manual",loc);
  const data=await Promise.all(rows.map(async(r:any)=>({...map(r),orderId:Number(r.order_id),orderNumber:r.order_number,orderStatus:r.order_status,
    amountMinor:Number(r.grand_total_minor),currency:r.currency,paymentStatus:r.payment_status,fulfillmentStatus:r.fulfillment_status,
    resolution:r.resolution_id?{id:Number(r.resolution_id),reference:r.resolution_reference,recordedAt:r.resolution_recorded_at}:null,
    canResolveUnpaid:canConfirm&&r.status==="REVIEWING"&&(await unpaidSnapshot(db,Number(r.order_id)))?.eligible===true,
    ...await paidCancellationView(db,r,actor,loc)})));
  return json({locations,locationId:loc,data});
 }
 const paidResponse=await handlePaidCancellation(req,url,db);if(paidResponse)return paidResponse;
 const resolution=url.pathname.match(/^\/v1\/internal\/cancellation-reviews\/(\d+)\/resolve-unpaid$/);
 if(resolution){
  if(req.method!=="POST")return json({error:"method_not_allowed"},405);
  const id=Number(resolution[1]);if(!Number.isSafeInteger(id)||id<1)return json({error:"not_found"},404);
  return resolveUnpaid(req,db,id);
 }
 const ack=url.pathname.match(/^\/v1\/internal\/cancellation-reviews\/(\d+)\/acknowledge$/);
 if(!ack)return null;
 if(req.method!=="POST")return json({error:"method_not_allowed"},405);
 if(!await readStaffSession(req,db))return json({error:"unauthorized"},401);
 const id=Number(ack[1]);if(!Number.isSafeInteger(id)||id<1)return json({error:"not_found"},404);
 const [loc]=await db`SELECT o.location_id,r.order_id FROM cancellation_reviews r JOIN orders o ON o.id=r.order_id WHERE r.id=${id}`;
 if(!loc)return json({error:"not_found"},404);
 const locationId=Number(loc.location_id),orderId=Number(loc.order_id);
 const auth=await requireStaffPermission(req,db,"orders.cancel",{locationId,requireCsrf:true});if(!auth.ok)return auth.response;
 if(!scopes.every(p=>permissionAllowed(auth.actor.grants,p,locationId)))return json({error:"forbidden"},403);
 if(Number(req.headers.get("content-length")||0)>8192)return json({error:"payload_too_large"},413);
 let b:any;try{b=await req.json()}catch{return json({error:"invalid_json"},400)}
 if(b?.confirmed!==true)return json({error:"confirmation_required"},400);
 const result=await db.begin(async(tx:DB)=>{
  const o=await orderState(tx,orderId,true);if(!o||Number(o.location_id)!==locationId)return {error:"not_found",status:404};
  const [r]=await tx`SELECT * FROM cancellation_reviews WHERE id=${id} AND order_id=${orderId}`;
  if(!r)return {error:"not_found",status:404};
  if(r.status==="REVIEWING")return {review:map(r)};
  if(r.status!=="REQUESTED"||!eligible(o))return {error:"review_not_available",status:409};
  const [updated]=await tx`UPDATE cancellation_reviews SET status='REVIEWING',reviewed_by=${auth.actor.userId},reviewed_at=clock_timestamp() WHERE id=${id} RETURNING *`;
  await writeAuditEvent(tx,{...auditActor(auth.actor),action:"cancellation_review.acknowledged",resourceType:"CancellationReview",resourceId:id,locationId,outcome:"SUCCESS",metadata:{orderId}});
  return {review:map(updated)};
 }).catch(()=>({error:"review_result_unknown",status:409}));
 return json(result,result.error?(result.status||409):200);
}
