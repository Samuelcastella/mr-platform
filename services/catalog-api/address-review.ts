import { auditActor, permissionAllowed, readStaffSession, requireStaffPermission, writeAuditEvent } from "./auth";
import { HONDURAS_DEPARTMENTS } from "./fulfillment";
type DB=any;
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store","referrer-policy":"no-referrer","x-content-type-options":"nosniff"}});
const enabled=()=>Bun.env.ENABLE_WEB_ADDRESS_REVIEW==="true";
const active=(s:string)=>["REQUESTED","REVIEWING","NEEDS_CUSTOMER_RECONFIRMATION"].includes(s);
const scopes=["orders.read","fulfillment.read","fulfillment.address_review"];
const keyPattern=/^[A-Za-z0-9._:-]{8,128}$/;
const statuses=["CONFIRMED","PROCESSING","READY"];
export async function ensureAddressReviewSchema(db:DB){
 await db`CREATE TABLE IF NOT EXISTS address_reviews (
  id BIGSERIAL PRIMARY KEY, order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  fulfillment_id BIGINT NOT NULL REFERENCES fulfillments(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK(version>0), idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL,
  original_destination JSONB NOT NULL, proposed_destination JSONB NOT NULL, original_quote JSONB NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('REQUESTED','REVIEWING','NEEDS_CUSTOMER_RECONFIRMATION','REJECTED','WITHDRAWN')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), UNIQUE(order_id,version), UNIQUE(order_id,idempotency_key)
 )`;
 await db`CREATE UNIQUE INDEX IF NOT EXISTS address_reviews_one_active ON address_reviews(order_id) WHERE status IN ('REQUESTED','REVIEWING','NEEDS_CUSTOMER_RECONFIRMATION')`;
 await db`CREATE TABLE IF NOT EXISTS address_review_conflicts(
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(order_id,idempotency_key)
 )`;
 await db`CREATE TABLE IF NOT EXISTS address_review_events(
  id BIGSERIAL PRIMARY KEY, review_id BIGINT NOT NULL REFERENCES address_reviews(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('REQUESTED','REVIEWING','NEEDS_CUSTOMER_RECONFIRMATION','REJECTED','WITHDRAWN')),
  staff_user_id BIGINT REFERENCES staff_users(id) ON DELETE RESTRICT, reason_code TEXT NOT NULL,
  quote_checked JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
 )`;
}
export async function hasActiveAddressReview(db:DB,orderId:number){
 // Checking is independent of the feature flag: disabling new requests cannot release an existing pause.
 const [r]=await db`SELECT EXISTS(SELECT 1 FROM address_reviews WHERE order_id=${orderId} AND status IN ('REQUESTED','REVIEWING','NEEDS_CUSTOMER_RECONFIRMATION')) AS active`;
 return r?.active===true;
}
const destination=(f:any)=>({department:f.department,municipality:f.municipality,addressLine:f.address_line,addressReference:f.address_reference});
const quote=(f:any)=>({department:f.department,serviceType:f.type,provider:f.provider,shippingMinor:f.quoted_shipping_minor===null?null:String(f.quoted_shipping_minor),currency:f.currency,etaMinDays:f.eta_min_days,etaMaxDays:f.eta_max_days});
function obj(v:any){return typeof v==="string"?JSON.parse(v):v}
function hash(v:unknown){return new Bun.CryptoHasher("sha256").update(JSON.stringify(v)).digest("hex")}
function normalize(b:any){
 const field=(v:any,max:number,required=true)=>typeof v==="string"&&v.trim().length<=max&&(!required||v.trim().length>0)?v.trim():null;
 const department=field(b?.department,80),municipality=field(b?.municipality,120),addressLine=field(b?.addressLine,500),addressReference=field(b?.addressReference??"",500,false);
 return department&&HONDURAS_DEPARTMENTS.some(d=>d===department)&&municipality&&addressLine&&addressReference!==null?{department,municipality,addressLine,addressReference:addressReference||null}:null;
}
async function snapshot(db:DB,id:number,lock=false){
 const [o]=lock?await db`SELECT * FROM orders WHERE id=${id} FOR UPDATE`:await db`SELECT * FROM orders WHERE id=${id}`;
 if(!o||o.channel!=="WEB")return null;
 const [f]=lock?await db`SELECT * FROM fulfillments WHERE order_id=${id} FOR UPDATE`:await db`SELECT * FROM fulfillments WHERE order_id=${id}`;
 const [guard]=await db`SELECT
   EXISTS(SELECT 1 FROM cancellation_reviews WHERE order_id=${id} AND status IN ('REQUESTED','REVIEWING')) AS cancel,
   EXISTS(SELECT 1 FROM return_cases WHERE order_id=${id}) AS returns,
   EXISTS(SELECT 1 FROM inventory_reservations WHERE order_id=${id} AND (status<>'ACTIVE' OR (expires_at IS NOT NULL AND expires_at<=clock_timestamp()))) AS expired,
   EXISTS(SELECT 1 FROM fulfillment_status_history WHERE fulfillment_id=${f?.id??0} AND to_status NOT IN ('PENDING','PREPARING','READY')) AS shipped`;
 const eligible=Boolean(f&&["LOCAL_DELIVERY","COURIER"].includes(f.type)&&statuses.indexOf(o.status)>=0&&["PENDING","PREPARING","READY"][statuses.indexOf(o.status)]===f.status&&!guard.cancel&&!guard.returns&&!guard.expired&&!guard.shipped);
 return {o,f,eligible};
}
async function latest(db:DB,id:number){return (await db`SELECT * FROM address_reviews WHERE order_id=${id} ORDER BY version DESC LIMIT 1`)[0]}
const publicReview=(r:any)=>r?{id:Number(r.id),version:Number(r.version),status:r.status,createdAt:r.created_at,proposedDestination:obj(r.proposed_destination)}:null;
function view(s:any,r:any){return {orderId:Number(s.o.id),canRequest:enabled()&&s.eligible&&!active(r?.status),canWithdraw:s.eligible&&active(r?.status),review:publicReview(r),originalDestination:s.f?destination(s.f):null,paused:active(r?.status)}}
async function record(db:DB,r:any,status:string,staffId:number|null,reason:string,checked:any=null){
 await db`INSERT INTO address_review_events(review_id,status,staff_user_id,reason_code,quote_checked) VALUES(${r.id},${status},${staffId},${reason},${checked?JSON.stringify(checked):null}::jsonb)`;
}
async function body(req:Request){const raw=await req.text();if(raw.length>8192)throw Error("too_large");return JSON.parse(raw)}
export async function handleAddressReview(req:Request,url:URL,db:DB){
 const route=url.pathname.match(/^\/v1\/orders\/(\d+)\/address-review(\/withdraw)?$/);
 if(route){
  const id=Number(route[1]),withdraw=Boolean(route[2]);
  if(!Number.isSafeInteger(id)||id<1)return json({error:"not_found"},404);
  if(req.method==="GET"&&!withdraw){
   const token=url.searchParams.get("token")||"";if(!token||token.length>80)return json({error:"token_required"},401);
   const s=await snapshot(db,id);if(!s||s.o.public_token!==token)return json({error:"not_found"},404);
   return json(view(s,await latest(db,id)));
  }
  if(req.method!=="POST")return json({error:"method_not_allowed"},405);
  let b:any;try{b=await body(req)}catch{return json({error:"invalid_payload"},400)}
  const token=typeof b?.orderToken==="string"?b.orderToken:"";
  if(!token||token.length>80)return json({error:"token_required"},401);
  const key=req.headers.get("idempotency-key")||"",proposed=withdraw?null:normalize(b);
  if(b?.confirmed!==true||(withdraw?(!Number.isSafeInteger(b.reviewId)||b.reviewId<1):(!proposed||!keyPattern.test(key))))return json({error:"confirmation_required"},400);
  const result=await db.begin(async(tx:DB)=>{
   const s=await snapshot(tx,id,true);if(!s||s.o.public_token!==token)return {error:"not_found",status:404};
   if(withdraw){
    const [r]=await tx`SELECT * FROM address_reviews WHERE id=${b.reviewId} AND order_id=${id}`;
    if(!r)return {error:"not_found",status:404};
    if(r.status==="WITHDRAWN")return {result:view(s,await latest(tx,id)),status:200};
    if(!s.eligible||!active(r.status))return {error:"review_not_withdrawable",status:409};
    const [updated]=await tx`UPDATE address_reviews SET status='WITHDRAWN' WHERE id=${r.id} RETURNING *`;
    await record(tx,updated,"WITHDRAWN",null,"CUSTOMER_CONFIRMED_ORIGINAL_DESTINATION");
    await writeAuditEvent(tx,{actorType:"SYSTEM",actorService:"customer_order_token",action:"address_review.withdrawn",resourceType:"AddressReview",resourceId:String(r.id),locationId:Number(s.o.location_id),outcome:"SUCCESS"});
    return {result:view(s,updated),status:200};
   }
   const fingerprint=hash(proposed);
   const [prior]=await tx`SELECT * FROM address_reviews WHERE order_id=${id} AND idempotency_key=${key}`;
   if(prior)return prior.request_hash===fingerprint?{result:view(s,await latest(tx,id)),status:200}:{error:"idempotency_conflict",status:409};
   const [conflict]=await tx`SELECT request_hash FROM address_review_conflicts WHERE order_id=${id} AND idempotency_key=${key}`;
   if(conflict)return {error:conflict.request_hash===fingerprint?"review_already_open":"idempotency_conflict",status:409};
   if(!enabled())return {error:"feature_disabled",status:409};
   if(!s.eligible)return {error:"review_not_available",status:409};
   const current=await latest(tx,id);
   if(active(current?.status)){
    await tx`INSERT INTO address_review_conflicts(order_id,idempotency_key,request_hash) VALUES(${id},${key},${fingerprint})`;
    return {error:"review_already_open",status:409};
   }
   if(hash(destination(s.f))===fingerprint)return {error:"same_destination",status:400};
   const [r]=await tx`INSERT INTO address_reviews(order_id,fulfillment_id,version,idempotency_key,request_hash,original_destination,proposed_destination,original_quote,status)
   VALUES(${id},${s.f.id},${Number(current?.version||0)+1},${key},${fingerprint},${JSON.stringify(destination(s.f))}::jsonb,${JSON.stringify(proposed)}::jsonb,${JSON.stringify(quote(s.f))}::jsonb,'REQUESTED') RETURNING *`;
   await record(tx,r,"REQUESTED",null,"CUSTOMER_REQUESTED");
   await writeAuditEvent(tx,{actorType:"SYSTEM",actorService:"customer_order_token",action:"address_review.requested",resourceType:"AddressReview",resourceId:String(r.id),locationId:Number(s.o.location_id),outcome:"SUCCESS"});
   return {result:view(s,r),status:201};
  }).catch(()=>({error:"review_result_unknown",status:409}));
  return json(result.result||{error:result.error},result.status);
 }
 const base="/v1/internal/address-reviews";
 if(url.pathname===base){
  if(req.method!=="GET")return json({error:"method_not_allowed"},405);
  const staff=await readStaffSession(req,db);if(!staff)return json({error:"unauthorized"},401);
  const locations=(await db`SELECT id,name FROM locations ORDER BY name,id`).filter((l:any)=>scopes.every(p=>permissionAllowed(staff.grants,p,Number(l.id))));
  if(!locations.length)return json({error:"forbidden"},403);
  const raw=url.searchParams.get("locationId");if(raw===null)return json({locations,data:[]});
  const loc=Number(raw);if(!locations.some((l:any)=>Number(l.id)===loc))return json({error:"forbidden"},403);
  // Queue contains no customer address, token, name, or telephone; exact detail is fetched separately.
  const rows=await db`SELECT r.id,r.status,r.version,o.order_number FROM address_reviews r JOIN orders o ON o.id=r.order_id WHERE o.location_id=${loc} AND r.status IN ('REQUESTED','REVIEWING','NEEDS_CUSTOMER_RECONFIRMATION') ORDER BY r.id LIMIT 100`;
  return json({locations,locationId:loc,data:rows.map((r:any)=>({id:Number(r.id),status:r.status,version:Number(r.version),orderNumber:r.order_number}))});
 }
 const item=url.pathname.match(/^\/v1\/internal\/address-reviews\/(\d+)(?:\/(review|reject))?$/);
 if(!item)return null;
 const staff=await readStaffSession(req,db);if(!staff)return json({error:"unauthorized"},401);
 const id=Number(item[1]),action=item[2];
 if(!Number.isSafeInteger(id)||id<1)return json({error:"not_found"},404);
 const [loc]=await db`SELECT r.order_id,o.location_id FROM address_reviews r JOIN orders o ON o.id=r.order_id WHERE r.id=${id}`;
 if(!loc||!scopes.every(p=>permissionAllowed(staff.grants,p,Number(loc.location_id))))return json({error:"not_found"},404);
 if(req.method==="GET"&&!action){
  const [r]=await db`SELECT * FROM address_reviews WHERE id=${id}`;
  return json({review:{...publicReview(r),originalDestination:obj(r.original_destination),originalQuote:obj(r.original_quote),locationId:Number(loc.location_id)}});
 }
 if(req.method!=="POST"||!action)return json({error:"method_not_allowed"},405);
 const auth=await requireStaffPermission(req,db,"fulfillment.address_review",{locationId:Number(loc.location_id),requireCsrf:true});
 if(!auth.ok)return auth.response;
 let b:any;try{b=await body(req)}catch{return json({error:"invalid_payload"},400)}
 if(b?.confirmed!==true)return json({error:"confirmation_required"},400);
 const result=await db.begin(async(tx:DB)=>{
  const s=await snapshot(tx,Number(loc.order_id),true);if(!s||Number(s.o.location_id)!==Number(loc.location_id))return {error:"not_found",status:404};
  const [r]=await tx`SELECT * FROM address_reviews WHERE id=${id} AND order_id=${loc.order_id}`;
  if(!r)return {error:"not_found",status:404};
  if(!s.eligible||!active(r.status))return {error:"review_not_available",status:409};
  if(action==="review"&&r.status!=="REQUESTED")return {error:"review_already_started",status:409};
  if(action==="reject"&&(!["REVIEWING","NEEDS_CUSTOMER_RECONFIRMATION"].includes(r.status)||b.originalDestinationVerified!==true))return {error:"original_destination_confirmation_required",status:409};
  let status="REJECTED",reason="ORIGINAL_DESTINATION_VERIFIED",checked=null;
  if(action==="review"){
   const original=obj(r.original_quote),proposed=obj(r.proposed_destination);
   const [zone]=await tx`SELECT department,service_type AS type,provider,shipping_minor AS quoted_shipping_minor,currency,eta_min_days,eta_max_days FROM delivery_zones WHERE department=${proposed.department} AND service_type=${original.serviceType} AND active=TRUE`;
   checked=zone?quote(zone):null;
   const equal=checked&&checked.shippingMinor!==null&&checked.etaMinDays!==null&&checked.etaMaxDays!==null&&checked.provider&&Object.keys(checked).every(k=>checked[k]===original[k]);
   status=equal?"REVIEWING":"NEEDS_CUSTOMER_RECONFIRMATION";reason=equal?"QUOTE_MATCH_REVIEW_ONLY":"QUOTE_UNCONFIRMED_OR_CHANGED";
  }
  const [updated]=await tx`UPDATE address_reviews SET status=${status} WHERE id=${r.id} RETURNING *`;
  await record(tx,updated,status,auth.actor.userId,reason,checked);
  await writeAuditEvent(tx,{...auditActor(auth.actor),action:"address_review."+action,resourceType:"AddressReview",resourceId:String(r.id),locationId:Number(loc.location_id),outcome:"SUCCESS",reason});
  return {review:publicReview(updated),status:200};
 }).catch(()=>({error:"review_result_unknown",status:409}));
 return json(result.error?{error:result.error}:{review:result.review},result.status);
}
