import { auditActor, permissionAllowed, readStaffSession, requireStaffPermission, writeAuditEvent } from "./auth";
type DB=any;
const json=(b:unknown,status=200)=>Response.json(b,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const day=(date:Date)=>{const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"America/Tegucigalpa",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day};
const validDay=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;

export async function handleCashLog(req:Request,url:URL,db:DB){
 if(url.pathname!=="/v1/internal/reports/cash-log")return null;
 if(req.method!=="GET")return json({error:"method_not_allowed"},405);
 const actor=await readStaffSession(req,db);
 if(!actor)return json({error:"unauthorized"},401);
 const locations=(await db`SELECT id,name,active FROM locations ORDER BY name,id`).filter((l:any)=>["reports.read","payments.read"].every(p=>permissionAllowed(actor.grants,p,Number(l.id))));
 if(!locations.length)return json({error:"forbidden"},403);
 const today=day(new Date());
 const raw=url.searchParams.get("locationId"),date=url.searchParams.get("date")||today;
 if(!validDay(date)||date>today||date<"2000-01-01")return json({error:"invalid_date"},400);
 if(raw===null)return json({locations,today,date});
 const locationId=Number(raw);
 if(!Number.isSafeInteger(locationId)||!locations.some((l:any)=>Number(l.id)===locationId))return json({error:"forbidden"},403);
 const report=await cashReport(db,locationId,date);
 const reviews=await cashReviews(db,locationId,date);
 return json({locations,today,date,timezone:"America/Tegucigalpa",currency:"HNL",locationId,report,reportDigest:digestReport(report),
   reviews,canRecordReview:permissionAllowed(actor.grants,"payments.confirm_manual",locationId)});
}

async function cashReport(db:DB,locationId:number,date:string){
 const [report]=await db`
 WITH bounds AS (
   SELECT (${date}::date::timestamp AT TIME ZONE 'America/Tegucigalpa') AS starts,
          ((${date}::date+1)::timestamp AT TIME ZONE 'America/Tegucigalpa') AS ends
 ), cash AS (
   SELECT p.id,p.status,p.amount_minor,p.external_reference,o.grand_total_minor,o.id AS order_id,o.order_number,o.channel,
          c.metadata->>'source' AS checkout_source,p.evidence->>'mode' AS evidence_mode,w.receipt_reference AS web_reference,
          w.amount_minor AS web_amount,w.staff_user_id AS web_staff
   FROM payments p JOIN orders o ON o.id=p.order_id JOIN checkout_sessions c ON c.id=p.checkout_session_id
   LEFT JOIN web_pickup_cash_receipts w ON w.payment_id=p.id AND w.order_id=o.id AND w.location_id=o.location_id AND w.currency=p.currency
   WHERE o.location_id=${locationId} AND o.currency='HNL' AND p.currency='HNL' AND p.method='CASH' AND p.provider='OFFLINE'
 ), paid AS (
   SELECT h.payment_id,MIN(h.created_at) AS paid_at,COUNT(*) AS events,
          BOOL_AND(h.actor LIKE 'staff:%' AND h.reason='cash_received_by_staff') AS specific_evidence,
          BOOL_AND(h.actor='staff:'||p.web_staff::text AND h.reason='web_pickup_cash_received_by_staff') AS web_evidence
   FROM payment_status_history h JOIN cash p ON p.id=h.payment_id
   WHERE h.to_status='PAID' GROUP BY h.payment_id
 ), recorded_payments AS (
   SELECT p.*,h.paid_at,
     (((p.checkout_source='staff_phone_pickup' AND h.specific_evidence) OR
       (p.channel='WEB' AND h.web_evidence AND p.evidence_mode='web_pickup_cash_received_by_staff'
         AND p.web_reference=p.external_reference AND p.web_amount=p.amount_minor)) AND h.events=1
      AND NULLIF(trim(p.external_reference),'') IS NOT NULL AND p.amount_minor=p.grand_total_minor
      AND p.status IN ('PAID','PARTIALLY_REFUNDED','REFUNDED')) IS TRUE AS documented
   FROM cash p JOIN paid h ON h.payment_id=p.id CROSS JOIN bounds b
   WHERE h.paid_at>=b.starts AND h.paid_at<b.ends
 ), recorded_refunds AS (
   SELECT r.id,r.amount_minor,r.recorded_at,r.disbursed_on,p.order_number,p.channel,rc.return_number
   FROM return_cash_receipts r JOIN cash p ON p.id=r.payment_id
   JOIN return_cases rc ON rc.id=r.return_case_id AND rc.order_id=p.order_id CROSS JOIN bounds b
   WHERE r.currency='HNL' AND r.recorded_at>=b.starts AND r.recorded_at<b.ends
   UNION ALL
   SELECT r.id,r.amount_minor,r.recorded_at,r.disbursed_on,p.order_number,p.channel,'CANCEL-'||p.order_number
   FROM cancellation_review_cash_receipts r JOIN cancellation_review_cash_authorizations a ON a.id=r.authorization_id
   JOIN cash p ON p.id=a.payment_id AND p.order_id=a.order_id CROSS JOIN bounds b
   WHERE r.currency='HNL' AND r.recorded_at>=b.starts AND r.recorded_at<b.ends
 ), records AS (
   SELECT CASE WHEN documented THEN 'CASH_RECEIVED' ELSE 'LEGACY_REVIEW' END AS kind,
     order_number AS reference,channel,amount_minor,paid_at AS registered_at,NULL::date AS disbursed_on
   FROM recorded_payments
   UNION ALL
   SELECT 'CASH_REFUND',return_number,channel,amount_minor,recorded_at,disbursed_on FROM recorded_refunds
 ), pending AS (
   SELECT COUNT(*) AS n,COALESCE(SUM(amount_minor),0) AS amount FROM cash WHERE status='PENDING'
 ), unresolved AS (
   SELECT COUNT(*) AS n FROM return_cases rc JOIN cash p ON p.order_id=rc.order_id
   WHERE rc.status='COMPLETED' AND rc.requested_resolution='REFUND' AND rc.resolution_status='PENDING_HANDOFF'
   AND NOT EXISTS(SELECT 1 FROM return_cash_receipts r WHERE r.return_case_id=rc.id)
 ), unresolved_cancellations AS (
 SELECT COUNT(*) AS n FROM cancellation_review_cash_authorizations a JOIN cash p ON p.id=a.payment_id AND p.order_id=a.order_id
 WHERE NOT EXISTS(SELECT 1 FROM cancellation_review_cash_receipts r WHERE r.authorization_id=a.id)
 ), missing AS (
   SELECT COUNT(*) AS n FROM cash p LEFT JOIN paid h ON h.payment_id=p.id WHERE p.status IN ('PAID','PARTIALLY_REFUNDED','REFUNDED') AND h.payment_id IS NULL
 )
 SELECT
   COALESCE(SUM(amount_minor) FILTER(WHERE kind='CASH_RECEIVED'),0)::text AS received_minor,
   COALESCE(SUM(amount_minor) FILTER(WHERE kind='CASH_REFUND'),0)::text AS refunded_minor,
   (COALESCE(SUM(amount_minor) FILTER(WHERE kind='CASH_RECEIVED'),0)-COALESCE(SUM(amount_minor) FILTER(WHERE kind='CASH_REFUND'),0))::text AS net_minor,
   COALESCE(SUM(amount_minor) FILTER(WHERE kind='LEGACY_REVIEW'),0)::text AS review_minor,
   COUNT(*) FILTER(WHERE kind='LEGACY_REVIEW')::text AS review_count,
   COUNT(*) FILTER(WHERE kind='CASH_RECEIVED')::text AS received_count,
   COUNT(*) FILTER(WHERE kind='CASH_REFUND')::text AS refund_count,
   COUNT(*) FILTER(WHERE kind='CASH_REFUND' AND disbursed_on<>${date}::date)::text AS refund_other_day_count,
   COUNT(*)::text AS record_count,
   md5(COALESCE(string_agg(jsonb_build_array(kind,reference,channel,amount_minor::text,registered_at,disbursed_on)::text, '|' ORDER BY registered_at,kind,reference,amount_minor),'')) AS ledger_fingerprint,
   (SELECT n::text FROM pending) AS pending_count,(SELECT amount::text FROM pending) AS pending_minor,
   (SELECT n::text FROM unresolved) AS unresolved_returns_count,(SELECT n::text FROM unresolved_cancellations) AS unresolved_paid_cancellations_count,(SELECT n::text FROM missing) AS missing_paid_history_count,
   COALESCE((SELECT jsonb_agg(jsonb_build_object('kind',r.kind,'reference',r.reference,'channel',r.channel,'amountMinor',r.amount_minor::text,
     'registeredAt',r.registered_at,'disbursedOn',r.disbursed_on::text) ORDER BY r.registered_at DESC,r.reference)
     FROM (SELECT * FROM records ORDER BY registered_at DESC,reference LIMIT 50) r),'[]'::jsonb) AS records
 FROM records`;
 return report;
}

const hash=(v:unknown)=>new Bun.CryptoHasher("sha256").update(JSON.stringify(v)).digest("hex");
function reportSummary(r:any){
 return Object.fromEntries(["received_minor","refunded_minor","net_minor","review_minor","review_count","received_count","refund_count","refund_other_day_count","record_count","ledger_fingerprint","pending_count","pending_minor","unresolved_returns_count","unresolved_paid_cancellations_count","missing_paid_history_count"].map(k=>[k,String(r[k])]));
}
const digestReport=(r:any)=>hash(reportSummary(r));
const amt=(v:unknown,signed=false)=>typeof v==="string"&&(signed?/^-?\d{1,15}$/:/^\d{1,15}$/).test(v)?BigInt(v):null;
const mapReview=(r:any)=>({id:String(r.id),previousId:r.previous_id==null?null:String(r.previous_id),date:r.review_date_text,recordedAt:r.recorded_at,staffUserId:String(r.staff_user_id),
 openingMinor:String(r.opening_minor),countedMinor:String(r.counted_minor),otherMinor:String(r.other_minor),expectedMinor:String(r.expected_minor),differenceMinor:String(r.difference_minor),
 reviewRequired:r.review_required,note:r.note,reportDigest:r.report_digest,report:r.report_summary});
async function cashReviews(db:DB,locationId:number,date:string){
 const rows=await db`SELECT *,review_date::text AS review_date_text FROM cash_count_reviews WHERE location_id=${locationId} AND review_date=${date}::date ORDER BY id DESC LIMIT 10`;
 return rows.map(mapReview);
}
export async function ensureCashCountSchema(db:DB){
 await db`CREATE TABLE IF NOT EXISTS cash_count_reviews(
   id BIGSERIAL PRIMARY KEY, location_id BIGINT NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
   review_date DATE NOT NULL, previous_id BIGINT REFERENCES cash_count_reviews(id) ON DELETE RESTRICT,
   staff_user_id BIGINT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT, recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
   opening_minor BIGINT NOT NULL CHECK(opening_minor>=0),counted_minor BIGINT NOT NULL CHECK(counted_minor>=0),
   other_minor BIGINT NOT NULL,expected_minor BIGINT NOT NULL,difference_minor BIGINT NOT NULL,
   review_required BOOLEAN NOT NULL,note TEXT NOT NULL,report_digest TEXT NOT NULL,
   report_summary JSONB NOT NULL CHECK(jsonb_typeof(report_summary)='object'),
   idempotency_key TEXT NOT NULL,idempotency_hash TEXT NOT NULL,
   UNIQUE(staff_user_id,idempotency_key), CHECK(difference_minor=counted_minor-expected_minor)
 )`;
 await db`CREATE INDEX IF NOT EXISTS cash_count_reviews_location_day ON cash_count_reviews(location_id,review_date,id DESC)`;
}
export async function handleCashCountReview(req:Request,url:URL,db:DB){
 if(url.pathname!=="/v1/internal/reports/cash-log/reviews")return null;
 if(req.method!=="POST")return json({error:"method_not_allowed"},405);
 if(Number(req.headers.get("content-length")||0)>8192)return json({error:"payload_too_large"},413);
 let b:any;try{b=await req.json()}catch{return json({error:"invalid_json"},400)}
 const locationId=b?.locationId,date=b?.date;
 const key=req.headers.get("idempotency-key")||"",digest=b?.reportDigest;
 const opening=amt(b?.openingMinor),counted=amt(b?.countedMinor),other=amt(b?.otherMinor,true);
 const previousId=b?.previousId===null?null:typeof b?.previousId==="string"&&/^[1-9]\d{0,17}$/.test(b.previousId)?b.previousId:undefined;
 const note=typeof b?.note==="string"?b.note.trim():"";
 if(!Number.isSafeInteger(locationId)||locationId<1||typeof date!=="string"||!validDay(date)||date>day(new Date())||date<"2000-01-01"||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)||typeof digest!=="string"||!/^[a-f0-9]{64}$/.test(digest)||
  opening===null||counted===null||other===null||previousId===undefined||note.length>240||b.confirmed!==true)return json({error:"invalid_review"},400);
 const auth=await requireStaffPermission(req,db,"reports.read",{locationId,requireCsrf:true});
 if(!auth.ok)return auth.response;
 if(!["payments.read","payments.confirm_manual"].every(p=>permissionAllowed(auth.actor.grants,p,locationId)))return json({error:"forbidden"},403);
 const actor=auth.actor;
 const fingerprint=hash({locationId,date,previousId,digest,opening:String(opening),counted:String(counted),other:String(other),note});
 try{
  const result=await db.begin(async(tx:DB)=>{
   // Lock location rows only for review writes; immutable evidence never mutates source balances.
   const [location]=await tx`SELECT id FROM locations WHERE id=${locationId} FOR UPDATE`;
   if(!location)return {error:"not_found",status:404};
   const [existing]=await tx`SELECT *,review_date::text AS review_date_text FROM cash_count_reviews WHERE staff_user_id=${actor.userId} AND idempotency_key=${key.toLowerCase()}`;
   if(existing)return existing.idempotency_hash===fingerprint?{review:mapReview(existing),replayed:true}:{error:"idempotency_conflict",status:409};
   const [latest]=await tx`SELECT id FROM cash_count_reviews WHERE location_id=${locationId} AND review_date=${date}::date ORDER BY id DESC LIMIT 1`;
   if((latest?String(latest.id):null)!==previousId)return {error:"newer_review",status:409};
   const report=await cashReport(tx,locationId,date),summary=reportSummary(report);
   if(digestReport(report)!==digest)return {error:"report_changed",status:409};
   const expected=opening+BigInt(summary.net_minor)+other,difference=counted-expected;
   const requiresReview=difference!==0n||other!==0n||["review_count","refund_other_day_count","missing_paid_history_count","unresolved_returns_count","unresolved_paid_cancellations_count"].some(k=>BigInt(summary[k])!==0n);
   if((requiresReview||previousId!==null)&&!note)return {error:"note_required",status:400};
   const lim=9223372036854775807n;
   if(expected>lim||expected< -lim||difference>lim||difference< -lim)return {error:"amount_out_of_range",status:409};
   const inserted=await tx`INSERT INTO cash_count_reviews(location_id,review_date,previous_id,staff_user_id,opening_minor,counted_minor,other_minor,expected_minor,difference_minor,review_required,note,report_digest,report_summary,idempotency_key,idempotency_hash)
      VALUES(${locationId},${date}::date,${previousId}::bigint,${actor.userId},${String(opening)}::bigint,${String(counted)}::bigint,${String(other)}::bigint,${String(expected)}::bigint,${String(difference)}::bigint,${requiresReview},${note},${digest},${JSON.stringify(summary)}::text::jsonb,${key.toLowerCase()},${fingerprint})
      ON CONFLICT(staff_user_id,idempotency_key) DO NOTHING RETURNING *,review_date::text AS review_date_text`;
   if(!inserted.length)return {error:"idempotency_conflict",status:409};
   await writeAuditEvent(tx,{...auditActor(actor),action:"cash_count.review_recorded",resourceType:"CashCountReview",resourceId:String(inserted[0].id),locationId,outcome:"SUCCESS",metadata:{date,reviewRequired:requiresReview}});
   return {review:mapReview(inserted[0]),replayed:false};
  });
  return "error" in result?json(result,result.status):json(result,result.replayed?200:201);
 }catch(error:any){
  console.error("cash_count_review_failed",String(error?.code||"unknown"));
  return json({error:"review_record_failed"},500);
 }
}
