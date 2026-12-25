import {auditActor,permissionAllowed,readStaffSession,requireStaffPermission,writeAuditEvent} from "./auth";
import {releaseReservations} from "./orders";
type DB=any;
const json=(b:unknown,status=200)=>Response.json(b,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const scopes=["orders.read","orders.cancel","payments.read"];
const enabled=()=>Bun.env.ENABLE_PAID_PICKUP_CANCELLATION==="true";
const normalize=(v:any)=>typeof v==="string"?v.trim().toUpperCase():"";
const refPattern=/^[A-Z0-9][A-Z0-9._-]{2,79}$/;
const day=(date:Date)=>{const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"America/Tegucigalpa",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day};
const validDay=(v:any)=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
export async function ensurePaidCancellationSchema(db:DB){
 await db.begin(async(tx:DB)=>{
  // Additive migration. R7 startup recognizes its existing value and leaves this constraint intact.
  await tx`DO $migration$ BEGIN
   IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='cancellation_reviews'::regclass AND conname='cancellation_reviews_status_check' AND pg_get_constraintdef(oid) NOT LIKE '%RESOLVED_CASH%') THEN
    ALTER TABLE cancellation_reviews DROP CONSTRAINT cancellation_reviews_status_check;
    ALTER TABLE cancellation_reviews ADD CONSTRAINT cancellation_reviews_status_check CHECK(status IN ('REQUESTED','REVIEWING','WITHDRAWN','RESOLVED_UNPAID','RESOLVED_CASH'));
   END IF;
  END $migration$`;
  await tx`CREATE TABLE IF NOT EXISTS cancellation_review_cash_authorizations(
    id BIGSERIAL PRIMARY KEY,
    review_id BIGINT NOT NULL UNIQUE REFERENCES cancellation_reviews(id) ON DELETE RESTRICT,
    order_id BIGINT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
    payment_id BIGINT NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
    collection_id BIGINT NOT NULL UNIQUE REFERENCES web_pickup_cash_receipts(id) ON DELETE RESTRICT,
    location_id BIGINT NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
    amount_minor BIGINT NOT NULL CHECK(amount_minor>0),currency CHAR(3) NOT NULL CHECK(currency='HNL'),
    authorization_reference TEXT NOT NULL UNIQUE CHECK(authorization_reference~'^[A-Z0-9][A-Z0-9._-]{2,79}$'),
    staff_user_id BIGINT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
    authorized_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
  )`;
  await tx`CREATE TABLE IF NOT EXISTS cancellation_review_cash_receipts(
    id BIGSERIAL PRIMARY KEY,authorization_id BIGINT NOT NULL UNIQUE REFERENCES cancellation_review_cash_authorizations(id) ON DELETE RESTRICT,
    amount_minor BIGINT NOT NULL CHECK(amount_minor>0),currency CHAR(3) NOT NULL CHECK(currency='HNL'),
    receipt_reference TEXT NOT NULL UNIQUE CHECK(receipt_reference~'^[A-Z0-9][A-Z0-9._-]{2,79}$'),
    disbursed_on DATE NOT NULL,staff_user_id BIGINT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
  )`;
  // R6/R7 code may still be serving an older browser or instance. Retain the active REVIEWING state;
  // a legacy withdrawal is rejected by the DB even when that handler doesn't know this authorization.
  await tx`CREATE OR REPLACE FUNCTION protect_paid_cancellation_review() RETURNS trigger LANGUAGE plpgsql AS $guard$
   BEGIN
    IF OLD.status='REVIEWING' AND NEW.status<>'REVIEWING'
      AND EXISTS(SELECT 1 FROM cancellation_review_cash_authorizations a WHERE a.review_id=OLD.id)
      AND NOT (NEW.status='RESOLVED_CASH' AND EXISTS(SELECT 1 FROM cancellation_review_cash_authorizations a
        JOIN cancellation_review_cash_receipts r ON r.authorization_id=a.id WHERE a.review_id=OLD.id)) THEN
      RAISE EXCEPTION 'authorized paid cancellation remains under review' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
   END $guard$`;
  await tx`DO $trigger$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='cancellation_reviews'::regclass AND tgname='protect_paid_cancellation_review') THEN
    CREATE TRIGGER protect_paid_cancellation_review BEFORE UPDATE OF status ON cancellation_reviews FOR EACH ROW EXECUTE FUNCTION protect_paid_cancellation_review();
  END IF; END $trigger$`;
  // One evidence reference cannot be used for two cash disbursements or reused from a collection.
  // The shared lock serializes inserts across all three receipt tables, even older API versions.
  await tx`CREATE OR REPLACE FUNCTION prevent_duplicate_cash_evidence() RETURNS trigger LANGUAGE plpgsql AS $guard$
   DECLARE ref TEXT := upper(trim(NEW.receipt_reference));
   BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('cash-receipt:'||ref,0));
    IF (TG_TABLE_NAME='cancellation_review_cash_receipts' AND (EXISTS(SELECT 1 FROM web_pickup_cash_receipts WHERE upper(trim(receipt_reference))=ref)
      OR EXISTS(SELECT 1 FROM return_cash_receipts WHERE upper(trim(receipt_reference))=ref)))
      OR (TG_TABLE_NAME<>'cancellation_review_cash_receipts' AND EXISTS(SELECT 1 FROM cancellation_review_cash_receipts WHERE upper(trim(receipt_reference))=ref)) THEN
      RAISE EXCEPTION 'cash evidence already exists' USING ERRCODE='23505';
    END IF;
    RETURN NEW;
   END $guard$`;
  await tx`DO $triggers$ DECLARE tbl TEXT; BEGIN FOREACH tbl IN ARRAY ARRAY['web_pickup_cash_receipts','return_cash_receipts','cancellation_review_cash_receipts'] LOOP
   IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=tbl::regclass AND tgname='prevent_duplicate_cash_evidence') THEN
    EXECUTE format('CREATE TRIGGER prevent_duplicate_cash_evidence BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION prevent_duplicate_cash_evidence()',tbl);
   END IF;
  END LOOP; END $triggers$`;
  // Legacy cash-count code omits this movement. Fail closed on new review writes
  // for any location with an unresolved authorization or a receipt on the report day.
  await tx`CREATE OR REPLACE FUNCTION protect_paid_cancellation_cash_count() RETURNS trigger LANGUAGE plpgsql AS $guard$
   BEGIN
    IF NOT (NEW.report_summary ? 'unresolved_paid_cancellations_count') AND EXISTS(
      SELECT 1 FROM cancellation_review_cash_authorizations a LEFT JOIN cancellation_review_cash_receipts r ON r.authorization_id=a.id
      WHERE a.location_id=NEW.location_id AND (r.id IS NULL OR (r.recorded_at AT TIME ZONE 'America/Tegucigalpa')::date=NEW.review_date)
    ) THEN RAISE EXCEPTION 'cash report requires paid cancellation support' USING ERRCODE='23514'; END IF;
    RETURN NEW;
   END $guard$`;
  await tx`DO $trigger$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='cash_count_reviews'::regclass AND tgname='protect_paid_cancellation_cash_count') THEN
   CREATE TRIGGER protect_paid_cancellation_cash_count BEFORE INSERT ON cash_count_reviews FOR EACH ROW EXECUTE FUNCTION protect_paid_cancellation_cash_count();
  END IF; END $trigger$`;
 });
}
export async function paidAuthorizationActive(db:DB,id:number){
 const [r]=await db`SELECT EXISTS(SELECT 1 FROM cancellation_review_cash_authorizations a WHERE a.review_id=${id}
   AND NOT EXISTS(SELECT 1 FROM cancellation_review_cash_receipts r WHERE r.authorization_id=a.id)) AS active`;
 return r?.active===true;
}
async function snapshot(db:DB,orderId:number){
 return (await db`SELECT o.status AS order_status,o.location_id,o.grand_total_minor,o.currency,
    f.id AS fulfillment_id,f.status AS fulfillment_status,c.id AS checkout_id,p.id AS payment_id,w.id AS collection_id,w.recorded_at AS collected_at,
    (o.channel='WEB' AND o.currency='HNL' AND o.shipping_total_minor=0
      AND o.status='READY' AND f.status='READY'
      AND f.type='STORE_PICKUP' AND f.currency='HNL' AND f.quoted_shipping_minor=0 AND f.proof_of_delivery='{}'::jsonb
      AND c.status='COMPLETED' AND c.payment_method='CASH' AND c.currency='HNL'
      AND p.provider='OFFLINE' AND p.method='CASH' AND p.status='PAID' AND p.currency='HNL'
      AND p.amount_minor=c.amount_minor AND p.amount_minor=o.grand_total_minor AND p.amount_minor>0
      AND w.location_id=o.location_id AND w.amount_minor=p.amount_minor AND w.currency='HNL'
      AND p.external_reference=w.receipt_reference AND p.evidence->>'reference'=w.receipt_reference AND p.evidence->>'mode'='web_pickup_cash_received_by_staff'
      AND (SELECT count(*) FROM payment_status_history h WHERE h.payment_id=p.id AND h.to_status<>'PENDING')=1
      AND EXISTS(SELECT 1 FROM payment_status_history h WHERE h.payment_id=p.id AND h.from_status='PENDING' AND h.to_status='PAID'
       AND h.actor='staff:'||w.staff_user_id::text AND h.reason='web_pickup_cash_received_by_staff')
      AND (SELECT count(*) FROM payment_attempts a WHERE a.payment_id=p.id)=1
      AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.payment_id=p.id AND a.provider='OFFLINE' AND a.status='PENDING' AND a.provider_reference IS NULL)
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
    JOIN payments p ON p.order_id=o.id AND p.checkout_session_id=c.id
    JOIN web_pickup_cash_receipts w ON w.order_id=o.id AND w.payment_id=p.id WHERE o.id=${orderId}`)[0];
}
const authView=(r:any)=>({id:Number(r.id),amountMinor:Number(r.amount_minor),currency:r.currency,reference:r.authorization_reference,authorizedAt:r.authorized_at});
const receiptView=(r:any)=>({id:Number(r.id),amountMinor:Number(r.amount_minor),currency:r.currency,reference:r.receipt_reference,disbursedOn:r.disbursed_on_text,recordedAt:r.recorded_at});
async function record(db:DB,reviewId:number){
 const [a]=await db`SELECT * FROM cancellation_review_cash_authorizations WHERE review_id=${reviewId}`;
 const [r]=a?await db`SELECT *,disbursed_on::text AS disbursed_on_text FROM cancellation_review_cash_receipts WHERE authorization_id=${a.id}`:[];
 return {a,r};
}
export async function paidCancellationView(db:DB,review:any,actor:any,locationId:number){
 const {a,r}=await record(db,Number(review.id));
 const can=(p:string)=>permissionAllowed(actor.grants,p,locationId);
 const s=review.status==="REVIEWING"&&!r?await snapshot(db,Number(review.order_id)):null;
 return {cashAuthorization:a?authView(a):null,cashReceipt:r?receiptView(r):null,
  canAuthorizeCash:enabled()&&!a&&s?.eligible===true&&can("payments.confirm_manual"),
  canRecordCash:!!a&&!r&&s?.eligible===true&&can("payments.refund")&&String(a.staff_user_id)!==String(actor.userId)};
}
export async function handlePaidCancellation(req:Request,url:URL,db:DB){
 const match=url.pathname.match(/^\/v1\/internal\/cancellation-reviews\/(\d+)\/(authorize-cash|record-cash)$/);
 if(!match)return null;
 if(req.method!=="POST")return json({error:"method_not_allowed"},405);
 if(!await readStaffSession(req,db))return json({error:"unauthorized"},401);
 const id=Number(match[1]),authorizing=match[2]==="authorize-cash";
 if(!Number.isSafeInteger(id)||id<1)return json({error:"not_found"},404);
 const [loc]=await db`SELECT o.location_id,r.order_id FROM cancellation_reviews r JOIN orders o ON o.id=r.order_id WHERE r.id=${id}`;
 if(!loc)return json({error:"not_found"},404);
 const locationId=Number(loc.location_id),orderId=Number(loc.order_id);
 const auth=await requireStaffPermission(req,db,"orders.cancel",{locationId,requireCsrf:true});if(!auth.ok)return auth.response;
 if(![...scopes,authorizing?"payments.confirm_manual":"payments.refund"].every(p=>permissionAllowed(auth.actor.grants,p,locationId)))return json({error:"forbidden"},403);
 if(Number(req.headers.get("content-length")||0)>8192)return json({error:"payload_too_large"},413);
 let b:any;try{b=await req.json()}catch{return json({error:"invalid_json"},400)}
 const reference=normalize(b.reference);
 if(b?.confirmed!==true||!Number.isSafeInteger(b.amountMinor)||b.amountMinor<=0||b.currency!=="HNL"||!refPattern.test(reference)
   ||(!authorizing&&(b.disbursed!==true||!validDay(b.disbursedOn)||b.disbursedOn>day(new Date())||!Number.isSafeInteger(b.authorizationId)||b.authorizationId<1)))return json({error:"confirmation_required"},400);
 try{
  const result=await db.begin(async(tx:DB)=>{
   // Same location lock as cash-count review; serialized report snapshot vs new movement.
   await tx`SELECT id FROM locations WHERE id=${locationId} FOR UPDATE`;
   const [o]=await tx`SELECT id,location_id FROM orders WHERE id=${orderId} FOR UPDATE`;
   if(!o||Number(o.location_id)!==locationId)return {error:"not_found",status:404};
   const [review]=await tx`SELECT * FROM cancellation_reviews WHERE id=${id} AND order_id=${orderId}`;
   if(!review)return {error:"not_found",status:404};
   const {a,r}=await record(tx,id);
   if(authorizing&&a)return Number(a.amount_minor)===b.amountMinor&&a.authorization_reference===reference?{authorization:authView(a),replayed:true}:{error:"authorization_conflict",status:409};
   if(!authorizing&&r)return Number(a.id)===b.authorizationId&&Number(r.amount_minor)===b.amountMinor&&r.receipt_reference===reference&&r.disbursed_on_text===b.disbursedOn
     ?{receipt:receiptView(r),replayed:true}:{error:"receipt_conflict",status:409};
   if(authorizing&&!enabled())return {error:"feature_disabled",status:409};
   if(review.status!=="REVIEWING")return {error:"review_not_available",status:409};
   if(!authorizing&&(!a||Number(a.id)!==b.authorizationId||Number(a.amount_minor)!==b.amountMinor||String(a.staff_user_id)===String(auth.actor.userId)))
     return {error:"separate_authorization_required",status:409};
   await tx`SELECT id FROM payments WHERE order_id=${orderId} FOR UPDATE`;
   await tx`SELECT inv.variant_id FROM inventory inv JOIN inventory_reservations ir ON ir.variant_id=inv.variant_id AND ir.location_id=inv.location_id
      WHERE ir.order_id=${orderId} ORDER BY inv.variant_id,inv.location_id FOR UPDATE OF inv`;
   const snap=await snapshot(tx,orderId);
   if(!snap?.eligible||Number(snap.grand_total_minor)!==b.amountMinor)return {error:"payment_reconciliation_required",status:409};
   if(authorizing){
    const [inserted]=await tx`INSERT INTO cancellation_review_cash_authorizations(review_id,order_id,payment_id,collection_id,location_id,amount_minor,currency,authorization_reference,staff_user_id)
      VALUES(${id},${orderId},${snap.payment_id},${snap.collection_id},${locationId},${b.amountMinor},'HNL',${reference},${auth.actor.userId}) ON CONFLICT DO NOTHING RETURNING *`;
    if(!inserted)return {error:"authorization_reference_conflict",status:409};
    await writeAuditEvent(tx,{...auditActor(auth.actor),action:"cancellation_review.cash_authorized",resourceType:"CancellationReview",resourceId:id,locationId,outcome:"SUCCESS",metadata:{orderId,authorizationId:Number(inserted.id),amountMinor:b.amountMinor,currency:"HNL"}});
    return {authorization:authView(inserted),replayed:false};
   }
   if(String(a.payment_id)!==String(snap.payment_id)||String(a.collection_id)!==String(snap.collection_id)||String(a.location_id)!==String(locationId)
     ||b.disbursedOn<day(new Date(a.authorized_at))||b.disbursedOn<day(new Date(snap.collected_at))||reference===a.authorization_reference)return {error:"payment_reconciliation_required",status:409};
   const [receipt]=await tx`INSERT INTO cancellation_review_cash_receipts(authorization_id,amount_minor,currency,receipt_reference,disbursed_on,staff_user_id)
    VALUES(${a.id},${b.amountMinor},'HNL',${reference},${b.disbursedOn}::date,${auth.actor.userId}) ON CONFLICT DO NOTHING RETURNING *,disbursed_on::text AS disbursed_on_text`;
   if(!receipt)return {error:"receipt_reference_conflict",status:409};
   const actor="staff:"+auth.actor.userId,reason="reviewed_paid_web_pickup_cash_return";
   await releaseReservations(tx,orderId,"RELEASED");
   await tx`UPDATE payments SET status='REFUNDED',updated_at=NOW() WHERE id=${snap.payment_id}`;
   await tx`UPDATE checkout_sessions SET status='CANCELLED',updated_at=NOW() WHERE id=${snap.checkout_id}`;
   await tx`UPDATE fulfillments SET status='CANCELLED',updated_at=NOW() WHERE id=${snap.fulfillment_id}`;
   await tx`UPDATE orders SET status='CANCELLED',cancellation_reason=${reason},updated_at=NOW() WHERE id=${orderId}`;
   await tx`UPDATE cancellation_reviews SET status='RESOLVED_CASH' WHERE id=${id}`;
   await tx`INSERT INTO payment_status_history(payment_id,from_status,to_status,actor,reason) VALUES(${snap.payment_id},'PAID','REFUNDED',${actor},${reason})`;
   await tx`INSERT INTO order_status_history(order_id,from_status,to_status,actor,reason) VALUES(${orderId},${snap.order_status},'CANCELLED',${actor},${reason})`;
   await tx`INSERT INTO fulfillment_status_history(fulfillment_id,from_status,to_status,actor,reason) VALUES(${snap.fulfillment_id},${snap.fulfillment_status},'CANCELLED',${actor},${reason})`;
   await tx`INSERT INTO fulfillment_tracking_events(fulfillment_id,event_type,status,description) VALUES(${snap.fulfillment_id},'STATUS_CHANGED','CANCELLED','Cancelación revisada tras constancia de devolución de efectivo')`;
   await writeAuditEvent(tx,{...auditActor(auth.actor),action:"cancellation_review.cash_return_recorded",resourceType:"CancellationReview",resourceId:id,locationId,outcome:"SUCCESS",metadata:{orderId,paymentId:Number(snap.payment_id),authorizationId:Number(a.id),receiptId:Number(receipt.id),amountMinor:b.amountMinor,currency:"HNL"}});
   return {receipt:receiptView(receipt),replayed:false};
  });
  return json(result,result.error?result.status||409:result.replayed?200:201);
 }catch{return json({error:"cash_resolution_requires_reconciliation"},409)}
}
