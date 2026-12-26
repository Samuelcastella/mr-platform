import {releaseReservations} from "./orders";
import {unpaidSnapshot,hasActiveCancellationReview} from "./cancellation-review";
import {permissionAllowed,readStaffSession,writeAuditEvent} from "./auth";
type DB=any;
const reason="web_pickup_hold_expired";
// No policy by default. Invalid config fails closed, no fallback duration.
function policy():Map<number,number>{
 if(Bun.env.ENABLE_WEB_PICKUP_HOLD_EXPIRY!=="true")return new Map();
 try{
  const raw=JSON.parse(Bun.env.WEB_PICKUP_HOLD_MINUTES_BY_LOCATION||"{}");
  if(!raw||Array.isArray(raw)||typeof raw!=="object")return new Map();
  const entries=Object.entries(raw);
  if(entries.some(([k,v])=>!/^[1-9]\d*$/.test(k)||!Number.isSafeInteger(Number(k))||Number(k)<1||!Number.isSafeInteger(v)||Number(v)<1||Number(v)>525600))return new Map();
  return new Map(entries.map(([k,v])=>[Number(k),Number(v)]));
 }catch{return new Map()}
}
export const pickupHoldPolicyActive=()=>policy().size>0;
export const pickupHoldPolicyForLocation=(locationId:number|null)=>{
 const durationMinutes=locationId===null?undefined:policy().get(locationId);
 return durationMinutes?{version:1,locationId,durationMinutes}:null;
};
export function normalizePickupHoldConsent(v:any){
 if(v===undefined)return undefined;
 if(!v||typeof v!=="object"||Array.isArray(v)||v.accepted!==true||v.version!==1||!Number.isSafeInteger(v.locationId)||v.locationId<1||!Number.isSafeInteger(v.durationMinutes)||v.durationMinutes<1||v.durationMinutes>525600)return null;
 return {version:1,locationId:v.locationId,durationMinutes:v.durationMinutes,accepted:true};
}
async function hasPickupHoldConsent(db:DB,checkoutId:number,locationId:number,durationMinutes:number){
 const [r]=await db`SELECT metadata @> jsonb_build_object('pickupHoldConsent',jsonb_build_object('version',1,'locationId',${locationId}::bigint,'durationMinutes',${durationMinutes}::integer,'accepted',TRUE)) AS accepted FROM checkout_sessions WHERE id=${checkoutId}`;
 return r?.accepted===true;
}
export async function ensurePickupHoldSchema(db:DB){
 await db`CREATE TABLE IF NOT EXISTS web_pickup_holds(
   order_id BIGINT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
   location_id BIGINT NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
   fulfillment_id BIGINT NOT NULL UNIQUE REFERENCES fulfillments(id) ON DELETE RESTRICT,
   payment_id BIGINT NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
   duration_minutes INTEGER NOT NULL CHECK(duration_minutes BETWEEN 1 AND 525600),
   ready_at TIMESTAMPTZ NOT NULL,deadline_at TIMESTAMPTZ NOT NULL,
   expired_at TIMESTAMPTZ,
   CHECK(deadline_at=ready_at+duration_minutes*interval '1 minute'),
   CHECK(expired_at IS NULL OR expired_at>=deadline_at)
 )`;
 await db`CREATE INDEX IF NOT EXISTS web_pickup_holds_due ON web_pickup_holds(deadline_at,order_id) WHERE expired_at IS NULL`;
}
async function lockInventory(tx:DB,orderId:number){
 await tx`SELECT id FROM payments WHERE order_id=${orderId} FOR UPDATE`;
 await tx`SELECT inv.variant_id FROM inventory inv JOIN inventory_reservations ir ON ir.variant_id=inv.variant_id AND ir.location_id=inv.location_id
  WHERE ir.order_id=${orderId} ORDER BY inv.variant_id,inv.location_id FOR UPDATE OF inv`;
}
// Only called inside the actual PREPARING -> READY transaction, never reconstruct
// deadlines for already READY historical orders or for delayed preparation.
export async function startPickupHoldInTx(tx:DB,orderId:number){
 const config=policy();if(!config.size)return;
 const [o]=await tx`SELECT location_id FROM orders WHERE id=${orderId} AND channel='WEB' AND status='READY'`;
 const duration=config.get(Number(o?.location_id));
 if(!duration)return;
 await lockInventory(tx,orderId);
 const s=await unpaidSnapshot(tx,orderId);
 if(!s?.eligible||s.order_status!=="READY"||s.fulfillment_status!=="READY"||!await hasPickupHoldConsent(tx,Number(s.checkout_id),Number(o.location_id),duration))return;
 const [created]=await tx`INSERT INTO web_pickup_holds(order_id,location_id,fulfillment_id,payment_id,duration_minutes,ready_at,deadline_at)
   SELECT ${orderId},${o.location_id},${s.fulfillment_id},${s.payment_id},${duration},t,t+${duration}::integer*interval '1 minute'
   FROM (SELECT clock_timestamp() AS t) clock ON CONFLICT(order_id) DO NOTHING RETURNING deadline_at`;
 if(created)await writeAuditEvent(tx,{actorType:"SYSTEM",actorService:"pickup_hold_policy",action:"web_pickup.hold_started",resourceType:"Order",resourceId:orderId,locationId:Number(o.location_id),outcome:"SUCCESS",metadata:{deadlineAt:created.deadline_at,durationMinutes:duration}});
}
// Order lock MUST already be held; same lock as R5 cash, fulfillment and cancellation reviews.
// Explicit result distinguishes eligible expiry from evidence requiring human reconciliation.
export async function expirePickupHoldInTx(tx:DB,orderId:number):Promise<"not_due"|"expired"|"blocked">{
 const [h]=await tx`SELECT h.*,o.status AS order_status, p.status AS payment_status, h.deadline_at<=clock_timestamp() AS due
 FROM web_pickup_holds h JOIN orders o ON o.id=h.order_id JOIN payments p ON p.id=h.payment_id WHERE h.order_id=${orderId}`;
 if(!h||!policy().has(Number(h.location_id))||h.expired_at||h.order_status!=="READY"||h.payment_status!=="PENDING"||!h.due)return "not_due";
 const [checkout]=await tx`SELECT checkout_session_id FROM payments WHERE id=${h.payment_id}`;
 if(!checkout||!await hasPickupHoldConsent(tx,Number(checkout.checkout_session_id),Number(h.location_id),Number(h.duration_minutes)))return "not_due";
 if(await hasActiveCancellationReview(tx,orderId))return "blocked";
 await lockInventory(tx,orderId);
 const s=await unpaidSnapshot(tx,orderId);
 if(!s?.eligible||s.order_status!=="READY"||s.fulfillment_status!=="READY"||String(s.payment_id)!==String(h.payment_id)
   ||String(s.fulfillment_id)!==String(h.fulfillment_id)||String(s.location_id)!==String(h.location_id))return "blocked";
 await releaseReservations(tx,orderId,"EXPIRED");
 await tx`UPDATE payments SET status='CANCELLED',updated_at=NOW() WHERE id=${s.payment_id}`;
 await tx`UPDATE checkout_sessions SET status='CANCELLED',updated_at=NOW() WHERE id=${s.checkout_id}`;
 await tx`UPDATE fulfillments SET status='CANCELLED',updated_at=NOW() WHERE id=${s.fulfillment_id}`;
 await tx`UPDATE orders SET status='CANCELLED',cancellation_reason=${reason},updated_at=NOW() WHERE id=${orderId}`;
 await tx`UPDATE web_pickup_holds SET expired_at=clock_timestamp() WHERE order_id=${orderId}`;
 await tx`INSERT INTO payment_status_history(payment_id,from_status,to_status,actor,reason) VALUES(${s.payment_id},'PENDING','CANCELLED','system',${reason})`;
 await tx`INSERT INTO order_status_history(order_id,from_status,to_status,actor,reason) VALUES(${orderId},'READY','CANCELLED','system',${reason})`;
 await tx`INSERT INTO fulfillment_status_history(fulfillment_id,from_status,to_status,actor,reason) VALUES(${s.fulfillment_id},'READY','CANCELLED','system',${reason})`;
 await tx`INSERT INTO fulfillment_tracking_events(fulfillment_id,event_type,status,description) VALUES(${s.fulfillment_id},'STATUS_CHANGED','CANCELLED','Plazo de retiro vencido sin pago registrado ni entrega')`;
 await writeAuditEvent(tx,{actorType:"SYSTEM",actorService:"pickup_hold_policy",action:"web_pickup.hold_expired",resourceType:"Order",resourceId:orderId,locationId:Number(h.location_id),outcome:"SUCCESS",reason,metadata:{deadlineAt:h.deadline_at,paymentId:Number(h.payment_id)}});
 return "expired";
}
export async function expirePickupHold(db:DB,orderId:number){
 if(!pickupHoldPolicyActive())return "not_due";
 return await db.begin(async(tx:DB)=>{
  const [o]=await tx`SELECT id FROM orders WHERE id=${orderId} FOR UPDATE SKIP LOCKED`;
  return o?expirePickupHoldInTx(tx,orderId):"not_due";
 });
}
let cursor=0;
export async function sweepPickupHolds(db:DB){
 const locations=[...policy().keys()];
 if(!locations.length)return {expired:0,blocked:0,checked:0};
 const rows=await db`SELECT h.order_id FROM web_pickup_holds h JOIN orders o ON o.id=h.order_id JOIN payments p ON p.id=h.payment_id
   WHERE h.expired_at IS NULL AND h.deadline_at<=clock_timestamp() AND o.status='READY' AND p.status='PENDING'
   AND h.location_id=ANY(${locations}::bigint[]) AND h.order_id>${cursor}
   ORDER BY h.order_id LIMIT 100`;
 cursor=rows.length<100?0:Number(rows.at(-1).order_id);
 let expired=0,blocked=0;
 for(const row of rows){
  try{const result=await expirePickupHold(db,Number(row.order_id));if(result==="expired")expired++;if(result==="blocked")blocked++;}
  catch{blocked++}
 }
 return {expired,blocked,checked:rows.length};
}
export async function pickupHoldView(db:DB,orderId:number){
 const [h]=await db`SELECT h.*,o.status AS order_status,p.status AS payment_status,h.deadline_at<=clock_timestamp() AS due,
  EXISTS(SELECT 1 FROM cancellation_reviews r WHERE r.order_id=o.id AND r.status IN ('REQUESTED','REVIEWING')) AS review
  FROM web_pickup_holds h JOIN orders o ON o.id=h.order_id JOIN payments p ON p.id=h.payment_id WHERE h.order_id=${orderId}`;
 if(!h)return null;
 const [checkout]=await db`SELECT checkout_session_id FROM payments WHERE id=${h.payment_id}`;
 const expiryEnabled=policy().has(Number(h.location_id))&&!!checkout&&await hasPickupHoldConsent(db,Number(checkout.checkout_session_id),Number(h.location_id),Number(h.duration_minutes));
 const state=h.expired_at?"EXPIRED":h.order_status!=="READY"?"INACTIVE":h.payment_status==="PAID"?"PAID":h.review?"REVIEW":
   h.payment_status!=="PENDING"?"REVIEW":!expiryEnabled?"PAUSED":h.due?"DUE":"HOLD";
 return {readyAt:h.ready_at,deadlineAt:h.deadline_at,durationMinutes:Number(h.duration_minutes),state,expiryEnabled};
}
export async function handlePickupHoldQueue(req:Request,url:URL,db:DB){
 if(url.pathname!=="/v1/internal/pickup-holds")return null;
 const reply=(b:unknown,status=200)=>Response.json(b,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
 if(req.method!=="GET")return reply({error:"method_not_allowed"},405);
 const actor=await readStaffSession(req,db);if(!actor)return reply({error:"unauthorized"},401);
 const locations=(await db`SELECT id,name FROM locations ORDER BY id`).filter((l:any)=>["orders.read","payments.read"].every(p=>permissionAllowed(actor.grants,p,Number(l.id))));
 const loc=Number(url.searchParams.get("locationId"));
 if(!url.searchParams.has("locationId"))return reply({locations,data:[]});
 if(!locations.some((l:any)=>Number(l.id)===loc))return reply({error:"forbidden"},403);
 const rows=await db`SELECT o.id,o.order_number,o.status,p.status AS payment_status,count(*) OVER()::int AS total
   FROM web_pickup_holds h JOIN orders o ON o.id=h.order_id JOIN payments p ON p.id=h.payment_id
   WHERE h.location_id=${loc} ORDER BY (o.status='READY' AND p.status='PENDING') DESC,h.deadline_at,h.order_id LIMIT 100`;
 const data=await Promise.all(rows.map(async(r:any)=>({orderId:Number(r.id),orderNumber:r.order_number,orderStatus:r.status,paymentStatus:r.payment_status,pickupHold:await pickupHoldView(db,Number(r.id))})));
 return reply({locations,locationId:loc,configuredMinutes:policy().get(loc)||null,total:rows[0]?.total||0,data});
}
