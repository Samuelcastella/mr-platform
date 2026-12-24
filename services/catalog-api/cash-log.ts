import { permissionAllowed, readStaffSession } from "./auth";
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
 const [report]=await db`
 WITH bounds AS (
   SELECT (${date}::date::timestamp AT TIME ZONE 'America/Tegucigalpa') AS starts,
          ((${date}::date+1)::timestamp AT TIME ZONE 'America/Tegucigalpa') AS ends
 ), cash AS (
   SELECT p.id,p.status,p.amount_minor,p.external_reference,o.grand_total_minor,o.id AS order_id,o.order_number,o.channel,
          c.metadata->>'source' AS checkout_source
   FROM payments p JOIN orders o ON o.id=p.order_id JOIN checkout_sessions c ON c.id=p.checkout_session_id
   WHERE o.location_id=${locationId} AND o.currency='HNL' AND p.currency='HNL' AND p.method='CASH' AND p.provider='OFFLINE'
 ), paid AS (
   SELECT h.payment_id,MIN(h.created_at) AS paid_at,COUNT(*) AS events,
          BOOL_AND(h.actor LIKE 'staff:%' AND h.reason='cash_received_by_staff') AS specific_evidence
   FROM payment_status_history h JOIN cash p ON p.id=h.payment_id
   WHERE h.to_status='PAID' GROUP BY h.payment_id
 ), recorded_payments AS (
   SELECT p.*,h.paid_at,
     (p.checkout_source='staff_phone_pickup' AND h.events=1 AND h.specific_evidence
      AND NULLIF(trim(p.external_reference),'') IS NOT NULL AND p.amount_minor=p.grand_total_minor
      AND p.status IN ('PAID','PARTIALLY_REFUNDED','REFUNDED')) IS TRUE AS documented
   FROM cash p JOIN paid h ON h.payment_id=p.id CROSS JOIN bounds b
   WHERE h.paid_at>=b.starts AND h.paid_at<b.ends
 ), recorded_refunds AS (
   SELECT r.id,r.amount_minor,r.recorded_at,r.disbursed_on,p.order_number,p.channel,rc.return_number
   FROM return_cash_receipts r JOIN cash p ON p.id=r.payment_id
   JOIN return_cases rc ON rc.id=r.return_case_id AND rc.order_id=p.order_id CROSS JOIN bounds b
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
   (SELECT n::text FROM pending) AS pending_count,(SELECT amount::text FROM pending) AS pending_minor,
   (SELECT n::text FROM unresolved) AS unresolved_returns_count,(SELECT n::text FROM missing) AS missing_paid_history_count,
   COALESCE((SELECT jsonb_agg(jsonb_build_object('kind',r.kind,'reference',r.reference,'channel',r.channel,'amountMinor',r.amount_minor::text,
     'registeredAt',r.registered_at,'disbursedOn',r.disbursed_on::text) ORDER BY r.registered_at DESC,r.reference)
     FROM (SELECT * FROM records ORDER BY registered_at DESC,reference LIMIT 50) r),'[]'::jsonb) AS records
 FROM records`;
 return json({locations,today,date,timezone:"America/Tegucigalpa",currency:"HNL",locationId,report});
}
