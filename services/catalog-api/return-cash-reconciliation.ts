import { auditActor, authorizeInternal, writeAuditEvent } from "./auth";
type DB=any;
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const problem=(error:string,status=409)=>({error,status});
const minor=(v:unknown)=>{const n=Number(v);return Number.isSafeInteger(n)&&n>=0?n:null};
const hash=(v:unknown)=>new Bun.CryptoHasher("sha256").update(JSON.stringify(v)).digest("hex");
const day=(value:Date)=>{const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"America/Tegucigalpa",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(value).map(p=>[p.type,p.value]));return parts.year+"-"+parts.month+"-"+parts.day};
const clean=(v:unknown,max:number)=>typeof v==="string"&&v.trim().length<=max?v.trim():"";
function validDay(value:string){return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+"T00:00:00Z"))&&new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value}

export async function ensureReturnCashSchema(db:DB){
 await db`CREATE TABLE IF NOT EXISTS return_cash_receipts(
   id BIGSERIAL PRIMARY KEY,
   return_case_id BIGINT NOT NULL UNIQUE REFERENCES return_cases(id) ON DELETE RESTRICT,
   payment_id BIGINT NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
   amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
   currency CHAR(3) NOT NULL CHECK(currency='HNL'),
   receipt_reference TEXT NOT NULL UNIQUE,
   disbursed_on DATE NOT NULL,
   item_amounts JSONB NOT NULL CHECK(jsonb_typeof(item_amounts)='array'),
   idempotency_key TEXT NOT NULL UNIQUE,
   idempotency_hash TEXT NOT NULL,
   staff_user_id BIGINT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
   recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 )`;
 await db`CREATE INDEX IF NOT EXISTS return_cash_receipts_payment_idx ON return_cash_receipts(payment_id)`;
}
function mapReceipt(r:any){
 if(!r)return null;
 const items=typeof r.item_amounts==="string"?JSON.parse(r.item_amounts):r.item_amounts;
 return {id:Number(r.id),caseId:Number(r.return_case_id),method:"CASH",amountMinor:Number(r.amount_minor),currency:r.currency,receiptReference:r.receipt_reference,disbursedOn:String(r.disbursed_on_text||r.disbursed_on).slice(0,10),recordedAt:r.recorded_at,items};
}
async function readReceipt(db:DB,id:number){
 const rows=await db`SELECT id, return_case_id, amount_minor,currency,receipt_reference,disbursed_on::text AS disbursed_on_text,recorded_at,item_amounts,idempotency_key,idempotency_hash
 FROM return_cash_receipts WHERE return_case_id=${id}`;
 return rows[0]||null;
}
async function paymentSummary(db:DB,id:number){
 const rows=await db`SELECT p.status,p.amount_minor,COALESCE(SUM(cr.amount_minor),0)::bigint refunds
 FROM return_cash_receipts own JOIN payments p ON p.id=own.payment_id
 LEFT JOIN return_cash_receipts cr ON cr.payment_id=p.id
 WHERE own.return_case_id=${id} GROUP BY p.id,p.status,p.amount_minor`;
 if(!rows.length)return null;
 const row=rows[0],collected=minor(row.amount_minor),refunded=minor(row.refunds);
 if(collected===null||refunded===null||refunded>collected||!(row.status==="REFUNDED"&&refunded===collected||row.status==="PARTIALLY_REFUNDED"&&refunded>0&&refunded<collected))return null;
 return {collectedMinor:collected,refundedMinor:refunded,retainedMinor:collected-refunded,currency:"HNL"};
}
async function context(db:DB,id:number,lock=false){
 const rows=lock?await db`
 SELECT rc.id,rc.order_id,rc.status case_status,rc.resolution_status,rc.requested_resolution,o.status order_status,o.location_id,o.currency order_currency,o.subtotal_minor,o.discount_total_minor,o.tax_total_minor,o.shipping_total_minor,o.grand_total_minor,o.created_at order_created_at,
 p.id payment_id,p.status payment_status,p.provider,p.method,p.amount_minor,p.currency payment_currency
 FROM return_cases rc JOIN orders o ON o.id=rc.order_id JOIN payments p ON p.order_id=o.id WHERE rc.id=${id} FOR UPDATE OF rc,p
 `:await db`
 SELECT rc.id,rc.order_id,rc.status case_status,rc.resolution_status,rc.requested_resolution,o.status order_status,o.location_id,o.currency order_currency,o.subtotal_minor,o.discount_total_minor,o.tax_total_minor,o.shipping_total_minor,o.grand_total_minor,o.created_at order_created_at,
 p.id payment_id,p.status payment_status,p.provider,p.method,p.amount_minor,p.currency payment_currency
 FROM return_cases rc JOIN orders o ON o.id=rc.order_id JOIN payments p ON p.order_id=o.id WHERE rc.id=${id}`;
 return rows[0]||null;
}
async function assess(db:DB,r:any){
 if(!r)return problem("cash_payment_missing");
 if(r.case_status!=="COMPLETED"||r.resolution_status!=="PENDING_HANDOFF"||r.requested_resolution!=="REFUND")return problem("return_not_ready");
 if(!["COMPLETED","DELIVERED"].includes(r.order_status)||r.provider!=="OFFLINE"||r.method!=="CASH"||r.payment_currency!=="HNL"||r.order_currency!=="HNL")return problem("unsupported_payment");
 if(!["PAID","PARTIALLY_REFUNDED"].includes(r.payment_status))return problem("payment_not_paid");
 const [confirmation]=await db`SELECT MIN(created_at) AS paid_at FROM payment_status_history WHERE payment_id=${Number(r.payment_id)} AND to_status='PAID'`;
 if(!confirmation?.paid_at)return problem("payment_evidence_missing");
 const amount=minor(r.amount_minor),grand=minor(r.grand_total_minor),subtotal=minor(r.subtotal_minor);
 if(amount===null||grand===null||subtotal===null||amount!==grand||grand!==subtotal||[r.discount_total_minor,r.tax_total_minor,r.shipping_total_minor].some(v=>minor(v)!==0))return problem("allocation_review_required");
 const rows=await db`SELECT id,quantity,unit_price_minor,currency,line_total_minor FROM order_items WHERE order_id=${Number(r.order_id)}`;
 let total=0;
 for(const row of rows){const unit=minor(row.unit_price_minor),qty=minor(row.quantity),line=minor(row.line_total_minor);if(unit===null||qty===null||qty<1||line===null||row.currency!=="HNL"||!Number.isSafeInteger(unit*qty)||unit*qty!==line)return problem("allocation_review_required");total+=line}
 if(!Number.isSafeInteger(total)||total!==grand)return problem("allocation_review_required");
 const items=await db`
 SELECT ri.id,ri.order_item_id,ri.quantity_requested,ri.quantity_received,oi.quantity purchased_quantity,oi.unit_price_minor,oi.currency
 FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id AND oi.order_id=${Number(r.order_id)}
 WHERE ri.return_case_id=${Number(r.id)} ORDER BY ri.id`;
 const [count]=await db`SELECT count(*)::int n FROM return_items WHERE return_case_id=${Number(r.id)}`;
 if(!items.length||items.length!==Number(count.n))return problem("return_items_invalid");
 let refund=0;
 const allocations=[];
 for(const item of items){
   const qty=minor(item.quantity_received),req=minor(item.quantity_requested),purchased=minor(item.purchased_quantity),unit=minor(item.unit_price_minor);
   if(qty===null||req===null||purchased===null||unit===null||qty<1||qty!==req||qty>purchased||item.currency!=="HNL"||!Number.isSafeInteger(qty*unit))return problem("return_items_invalid");
   // Completed physical cases are quantity-governed by M09. Cross-check prior financial quantity as defense in depth.
   const prior=await db`SELECT COALESCE(SUM((a.value->>'quantity')::bigint),0)::bigint n FROM return_cash_receipts cr CROSS JOIN LATERAL jsonb_array_elements(cr.item_amounts) a WHERE cr.payment_id=${Number(r.payment_id)} AND (a.value->>'orderItemId')::bigint=${Number(item.order_item_id)}`;
   const priorQty=minor(prior[0]?.n);if(priorQty===null||priorQty+qty>purchased)return problem("refund_quantity_exceeded");
   refund+=qty*unit;allocations.push({orderItemId:Number(item.order_item_id),quantity:qty,amountMinor:qty*unit});
 }
 if(!Number.isSafeInteger(refund)||refund<=0)return problem("refund_amount_invalid");
 const paidRows=await db`SELECT COALESCE(SUM(amount_minor),0)::bigint n FROM return_cash_receipts WHERE payment_id=${Number(r.payment_id)}`;
 const recorded=minor(paidRows[0]?.n);
 if(recorded===null||(r.payment_status==="PAID"&&recorded!==0)||(r.payment_status==="PARTIALLY_REFUNDED"&&(recorded<=0||recorded>=amount)))return problem("payment_reconciliation_required");
 if(refund>amount-recorded)return problem("refund_balance_exceeded");
 return {amountMinor:refund,currency:"HNL",method:"CASH",collectedMinor:amount,recordedMinor:recorded,remainingMinor:amount-recorded,paidOn:day(new Date(confirmation.paid_at)),items:allocations};
}
export async function handleReturnCash(req:Request,url:URL,db:DB){
 const route=url.pathname.match(/^\/v1\/internal\/returns\/(\d+)\/cash-receipt$/);
 if(!route)return null;
 const id=Number(route[1]);if(!Number.isSafeInteger(id)||id<1)return json(problem("not_found",404),404);
 if(!["GET","POST"].includes(req.method))return json(problem("method_not_allowed",405),405);
 const access=await db`SELECT o.location_id FROM return_cases rc JOIN orders o ON o.id=rc.order_id WHERE rc.id=${id}`;
 if(!access.length)return json(problem("not_found",404),404);
 const auth=await authorizeInternal(req,db,"payments.refund",{locationId:Number(access[0].location_id),mutation:req.method==="POST"});
 if(!auth.ok)return auth.response;
 if(auth.actor.type!=="USER")return json(problem("human_finance_operator_required",403),403);
 if(req.method==="GET"){
   const existing=await readReceipt(db,id);
   if(existing)return json({receipt:mapReceipt(existing),paymentSummary:await paymentSummary(db,id),eligible:false});
   const quote=await assess(db,await context(db,id));
   return json("error" in quote?{eligible:false,reason:quote.error}:{eligible:true,quote});
 }
 let body:any;
 try{body=await req.json()}catch{return json(problem("invalid_json",400),400)}
 const key=clean(req.headers.get("idempotency-key"),128),reference=clean(body?.receiptReference,80).toUpperCase();
 const date=clean(body?.disbursedOn,10);
 if(key.length<8||!/^[A-Z0-9][A-Z0-9._-]{2,79}$/.test(reference)||!validDay(date)||date>day(new Date())||body?.disbursed!==true||!Number.isSafeInteger(body?.amountMinor)||body.amountMinor<=0)return json(problem("invalid_receipt_evidence",400),400);
 const digest=hash({id,reference,date,disbursed:true,amountMinor:body.amountMinor});
 const actor=auth.actor;
 let result:any;
 try{result=await db.begin(async(tx:DB)=>{
   const r=await context(tx,id,true);
   if(!r)return problem("cash_payment_missing");
   if(Number(r.location_id)!==Number(access[0].location_id))return problem("location_changed");
   const existing=await readReceipt(tx,id);
   if(existing)return existing.idempotency_key===key&&existing.idempotency_hash===digest?{receipt:mapReceipt(existing),replayed:true}:problem("receipt_already_recorded");
   if(date<day(new Date(r.order_created_at)))return problem("invalid_receipt_date",400);
   const quote=await assess(tx,r);if("error" in quote)return quote;
   // The original amount must be re-confirmed by the operator; never silently accept a changed quote.
   if(body?.amountMinor!==quote.amountMinor)return problem("refund_amount_changed");
   if(date<quote.paidOn)return problem("invalid_receipt_date",400);
   const inserted=await tx`INSERT INTO return_cash_receipts(return_case_id,payment_id,amount_minor,currency,receipt_reference,disbursed_on,item_amounts,idempotency_key,idempotency_hash,staff_user_id)
   VALUES(${id},${Number(r.payment_id)},${quote.amountMinor},'HNL',${reference},${date}::date,${JSON.stringify(quote.items)}::text::jsonb,${key},${digest},${actor.userId}) ON CONFLICT DO NOTHING RETURNING id`;
   if(!inserted.length)return problem("receipt_reference_or_key_in_use");
   const target=quote.recordedMinor+quote.amountMinor===quote.collectedMinor?"REFUNDED":"PARTIALLY_REFUNDED";
   await tx`UPDATE payments SET status=${target},updated_at=NOW() WHERE id=${Number(r.payment_id)}`;
   await tx`INSERT INTO payment_status_history(payment_id,from_status,to_status,actor,reason) VALUES(${Number(r.payment_id)},${r.payment_status},${target},${"staff:"+actor.userId},'cash_return_receipt_recorded')`;
   await tx`UPDATE return_cases SET resolution_status='RESOLVED',updated_at=NOW() WHERE id=${id}`;
   await writeAuditEvent(tx,{...auditActor(actor),action:"return.cash_receipt_recorded",resourceType:"ReturnCase",resourceId:id,locationId:Number(r.location_id),outcome:"SUCCESS",metadata:{receiptId:Number(inserted[0].id),paymentId:Number(r.payment_id),amountMinor:quote.amountMinor,currency:"HNL",paymentStatus:target}});
   return {receipt:mapReceipt(await readReceipt(tx,id)),replayed:false};
 });}catch(error:any){
   // Do not log receipt references or staff/customer evidence from DB error details.
   console.error("cash_return_receipt_transaction_failed",String(error?.code||"unknown"));
   return json(problem("receipt_record_failed",500),500);
 }
 return "error" in result?json(result,result.status):json(result,result.replayed?200:201);
}
