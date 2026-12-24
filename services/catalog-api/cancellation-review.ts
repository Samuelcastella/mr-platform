import {auditActor,permissionAllowed,readStaffSession,requireStaffPermission,writeAuditEvent} from "./auth";
type DB=any;
const json=(b:unknown,status=200)=>Response.json(b,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const reasons=new Set(["CHANGED_MIND","CANNOT_PICK_UP","DELIVERY_CHANGE","ORDER_ERROR","OTHER"]);
const scopes=["orders.read","orders.cancel","payments.read"];
export async function ensureCancellationReviewSchema(db:DB){
 await db`CREATE TABLE IF NOT EXISTS cancellation_reviews(
   id BIGSERIAL PRIMARY KEY,order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
   reason_code TEXT NOT NULL CHECK(reason_code IN ('CHANGED_MIND','CANNOT_PICK_UP','DELIVERY_CHANGE','ORDER_ERROR','OTHER')),
   status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK(status IN ('REQUESTED','REVIEWING','WITHDRAWN')),
   idempotency_key TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
   reviewed_at TIMESTAMPTZ,reviewed_by BIGINT REFERENCES staff_users(id) ON DELETE RESTRICT,withdrawn_at TIMESTAMPTZ,
   UNIQUE(order_id,idempotency_key),
   CHECK((reviewed_at IS NULL)=(reviewed_by IS NULL)),
   CHECK((status='WITHDRAWN')=(withdrawn_at IS NOT NULL)),
   CHECK(status<>'REVIEWING' OR reviewed_at IS NOT NULL)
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
const customerView=(o:any,r:any)=>({review:map(r),canRequest:eligible(o)&&!active(r),canWithdraw:active(r)&&eligible(o),orderStatus:o.status});
export async function handleCancellationReview(req:Request,url:URL,db:DB){
 const publicPath=url.pathname.match(/^\/v1\/orders\/(\d+)\/cancellation-review(\/withdraw)?$/);
 if(publicPath){
  const id=Number(publicPath[1]),withdraw=Boolean(publicPath[2]);
  if(!Number.isSafeInteger(id)||id<1)return json({error:"not_found"},404);
  if(req.method==="GET"&&!withdraw){
   const token=url.searchParams.get("token")||"";
   if(!token||token.length>80)return json({error:"token_required"},401);
   const o=await orderState(db,id);if(!o||o.public_token!==token||o.channel!=="WEB")return json({error:"not_found"},404);
   return json(customerView(o,await latest(db,id)));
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
    if(!eligible(o)||!active(r))return {error:"review_not_withdrawable",status:409};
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
   if(!eligible(o))return {error:"review_not_available",status:409};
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
  return json({...customerView(outcome.o,current),review:map(outcome.r),currentReview:map(current)},outcome.created?201:200);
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
    p.status AS payment_status,f.status AS fulfillment_status FROM cancellation_reviews r JOIN orders o ON o.id=r.order_id
    LEFT JOIN payments p ON p.order_id=o.id LEFT JOIN fulfillments f ON f.order_id=o.id
    WHERE o.location_id=${loc} ORDER BY (r.status IN ('REQUESTED','REVIEWING')) DESC,r.created_at DESC,r.id DESC LIMIT 100`;
  return json({locations,locationId:loc,data:rows.map((r:any)=>({...map(r),orderId:Number(r.order_id),orderNumber:r.order_number,orderStatus:r.order_status,
    amountMinor:Number(r.grand_total_minor),currency:r.currency,paymentStatus:r.payment_status,fulfillmentStatus:r.fulfillment_status}))});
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
