import { createHash } from "node:crypto";
import { auditActor, authorizeInternal, writeAuditEvent } from "./auth";

type DB = any;
type InquiryData = {
  kind: string; name: string; contact: string; countryCode: string | null;
  productId: number | null; message: string | null;
};
const json = (body: unknown, status: number) => Response.json(body, {
  status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function ensureMoreUnitsInquirySchema(db: DB) {
  await db`ALTER TABLE public_inquiries ADD COLUMN IF NOT EXISTS more_units JSONB`;
  await db`ALTER TABLE public_inquiries ADD COLUMN IF NOT EXISTS more_units_key TEXT`;
  await db`ALTER TABLE public_inquiries ADD COLUMN IF NOT EXISTS more_units_hash TEXT`;
  await db`CREATE UNIQUE INDEX IF NOT EXISTS idx_public_inquiries_more_units_key ON public_inquiries(more_units_key)`;
  await db`ALTER TABLE public_inquiries ADD COLUMN IF NOT EXISTS more_units_response JSONB`;
  await db`CREATE TABLE IF NOT EXISTS more_units_responses (
    inquiry_id BIGINT NOT NULL REFERENCES public_inquiries(id) ON DELETE RESTRICT,
    revision INTEGER NOT NULL CHECK(revision>0), request_key TEXT NOT NULL, request_hash TEXT NOT NULL,
    payload JSONB NOT NULL, staff_user_id BIGINT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(inquiry_id,revision), UNIQUE(inquiry_id,request_key)
  )`;
}

export function decodeMoreUnits(value: unknown) {
  return typeof value === 'string' ? JSON.parse(value) : value ?? null;
}

function result(row: any, replayed: boolean) {
  return json({ ok: true, replayed, inquiry: {
    id: Number(row.id), token: row.public_token, status: row.status,
    createdAt: row.created_at, updatedAt: row.updated_at, moreUnits: decodeMoreUnits(row.more_units)
  }}, replayed ? 200 : 201);
}

function normalizeDeliveryIntent(value: any) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.kind !== "delivery_quote" ||
      Object.keys(value).some(k=>!["kind","countryCode","countryName","region","city","preferredCarrier","preferredMode"].includes(k))) return null;
  const readText=(v:unknown,min:number,max:number)=>typeof v==="string" && !/[\u0000-\u001f\u007f]/.test(v) &&
    v.trim().length>=min && v.trim().length<=max ? v.trim() : null;
  const countryCode=value.countryCode;
  const suppliedCountry=readText(value.countryName,2,80);
  const countryName=countryCode==="HN"?"Honduras":countryCode==="US"?"Estados Unidos":countryCode===null?suppliedCountry:null;
  const city=readText(value.city,2,100),region=value.region==null||value.region===""?null:readText(value.region,2,100);
  const preferredCarrier=value.preferredCarrier==null||value.preferredCarrier===""?null:readText(value.preferredCarrier,2,80);
  const preferredMode=value.preferredMode==null?null:value.preferredMode;
  if (preferredMode!==null&&!['CONSOLIDATED','STANDARD','EXPRESS','FLEXIBLE'].includes(preferredMode)) return null;
  if (!countryName||countryName!==suppliedCountry||!city||
      (value.region!=null&&value.region!==""&&!region)||
      (value.preferredCarrier!=null&&value.preferredCarrier!==""&&!preferredCarrier)) return null;
  return {kind:"delivery_quote",countryCode,countryName,region,city,preferredCarrier,preferredMode,quoteStatus:"pending"};
}

export async function submitMoreUnitsInquiry(req: Request, db: DB, data: InquiryData, requested: any, deliveryRoute=false) {
  const requestKey = (req.headers.get("idempotency-key") || "").toLowerCase();
  if (data.kind !== "product_request" || !data.productId ||
      !requested || typeof requested !== "object" || Array.isArray(requested)) {
    return json({ error: "invalid_quantity_request" }, 400);
  }
  if (!uuid.test(requestKey)) return json({ error: "invalid_request_key" }, 400);
  const variantId = requested.variantId, totalQuantity = requested.totalQuantity;
  if (!Number.isSafeInteger(variantId) || variantId < 1) return json({error:"invalid_variant"},400);
  if (!Number.isSafeInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 1000)
    return json({error:"invalid_requested_quantity"},400);
  if (requested.contactConsent !== true) return json({error:"contact_consent_required"},400);
  if (!deliveryRoute && Object.hasOwn(requested,"deliveryIntent")) return json({error:"use_delivery_quote_endpoint"},400);
  if (deliveryRoute && Object.keys(requested).some(k=>!["variantId","totalQuantity","contactConsent","deliveryIntent"].includes(k)))
    return json({error:"invalid_delivery_intent"},400);
  const deliveryIntent=deliveryRoute?normalizeDeliveryIntent(requested.deliveryIntent):null;
  if (deliveryRoute && !deliveryIntent) return json({error:"invalid_delivery_intent"},400);
  // No added field for the historical contract: identical old replays keep their hash.
  const hash = createHash("sha256").update(JSON.stringify({ ...data, variantId, totalQuantity, contactConsent:true, ...(deliveryIntent?{deliveryIntent}:{}) })).digest("hex");
  const read = async () => (await db`
    SELECT id, public_token, status, created_at, updated_at, more_units::text AS more_units, more_units_hash
    FROM public_inquiries WHERE more_units_key=${requestKey} LIMIT 1
  `)[0];
  const existing = await read();
  if (existing) return existing.more_units_hash === hash
    ? result(existing, true) : json({error:"idempotency_conflict"},409);
  const variants = await db`
    SELECT p.name AS product_name,v.id,v.sku,v.size,v.color
    FROM products p JOIN product_variants v ON v.product_id=p.id
    WHERE p.id=${data.productId} AND p.status='active' AND v.id=${variantId} AND v.active
    LIMIT 1
  `;
  if (!variants.length) return json({error:"variant_not_available"},409);
  const v = variants[0], publicToken = crypto.randomUUID();
  const moreUnits = JSON.stringify({ variantId, productName:v.product_name, sku:v.sku,
    size:v.size||null,color:v.color||null,totalQuantity,quantityMeaning:"total_requested",
    contactConsent:true, ...(deliveryIntent?{deliveryIntent}:{}) });
  const metadata = JSON.stringify({ source:"storefront", requestedProduct:v.product_name,
    size:v.size||null,color:v.color||null,requestedQuantity:totalQuantity });
  const rows = await db`
    INSERT INTO public_inquiries(kind,name,contact,country_code,product_id,message,metadata,public_token,more_units,more_units_key,more_units_hash)
    VALUES(${data.kind},${data.name},${data.contact},${data.countryCode},${data.productId},${data.message},${metadata}::text::jsonb,
      ${publicToken},${moreUnits}::text::jsonb,${requestKey},${hash})
    ON CONFLICT(more_units_key) DO NOTHING
    RETURNING id,public_token,status,created_at,updated_at,more_units::text AS more_units
  `;
  if (rows.length) return result(rows[0], false);
  const raced = await read();
  return raced?.more_units_hash === hash ? result(raced,true) : json({error:"idempotency_conflict"},409);
}

export async function respondMoreUnits(req: Request, db: DB, id: number) {
  const auth = await authorizeInternal(req,db,"inquiries.write",{mutation:true});
  if (!auth.ok) return auth.response;
  if(auth.actor.type!=="USER") return json({error:"human_response_required"},403);
  const key=(req.headers.get("idempotency-key")||"").toLowerCase();
  if(!uuid.test(key))return json({error:"invalid_request_key"},400);
  let b:any;
  try { b=await req.json() } catch { return json({error:"invalid_json"},400) }
  const allowed=["availability","quantity","unitPriceMinor","currency","readyDate","message","expectedRevision","confirmed"];
  if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).some(k=>!allowed.includes(k))||b.confirmed!==true||
    !Number.isSafeInteger(b.expectedRevision)||b.expectedRevision<0)return json({error:"invalid_response"},400);
  if(!["confirmed","unconfirmed","unavailable"].includes(b.availability))return json({error:"invalid_availability"},400);
  const quantity=b.quantity??null,unitPriceMinor=b.unitPriceMinor??null,readyDate=b.readyDate??null,message=b.message??null;
  // Legacy writers omitted currency and always quoted HNL. Preserve that
  // semantic and the old idempotency hash for HNL requests.
  const currency=unitPriceMinor===null?null:("currency" in b?b.currency:"HNL");
  if(message!==null&&(typeof message!=="string"||message.length>500))return json({error:"invalid_message"},400);
  if(b.availability==="confirmed"&&(!Number.isSafeInteger(quantity)||quantity<1||quantity>1000))return json({error:"quantity_required"},400);
  if(b.availability!=="confirmed"&&(quantity!==(b.availability==="unavailable"?0:null)||unitPriceMinor!==null||readyDate!==null))return json({error:"unconfirmed_fields"},400);
  if(unitPriceMinor!==null&&(!Number.isSafeInteger(unitPriceMinor)||unitPriceMinor<0||unitPriceMinor>1000000000))return json({error:"invalid_price"},400);
  if((unitPriceMinor===null&&b.currency!=null)||(unitPriceMinor!==null&&!["HNL","USD"].includes(currency)))return json({error:"invalid_currency"},400);
  if(readyDate!==null&&(typeof readyDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(readyDate)||!Number.isFinite(Date.parse(readyDate))||new Date(readyDate).toISOString().slice(0,10)!==readyDate))return json({error:"invalid_date"},400);
  const normalized={availability:b.availability,quantity,unitPriceMinor,readyDate,message:message?.trim()||null,expectedRevision:b.expectedRevision,...(currency==="USD"?{currency}: {})};
  const hash=createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
  const actor=auth.actor;
  const out:any=await db.begin(async(tx:DB)=>{
    const [r]=await tx`SELECT id,more_units::text AS more_units,more_units_response::text AS more_units_response FROM public_inquiries WHERE id=${id} FOR UPDATE`;
    const request=decodeMoreUnits(r?.more_units);
    if(!request||request.quantityMeaning!=="total_requested")return {error:"not_found",status:404};
    const [prior]=await tx`SELECT request_hash,payload::text AS payload FROM more_units_responses WHERE inquiry_id=${id} AND request_key=${key}`;
    if(prior)return prior.request_hash===hash?{response:decodeMoreUnits(prior.payload),replayed:true}:{error:"idempotency_conflict",status:409};
    const revision=decodeMoreUnits(r.more_units_response)?.revision||0;
    if(revision!==b.expectedRevision)return {error:"response_changed",status:409};
    if(quantity!==null&&quantity>request.totalQuantity)return {error:"quantity_exceeds_requested",status:400};
    const response={revision:revision+1,availability:b.availability,confirmedQuantity:quantity,unitPriceMinor,
      totalPriceMinor:unitPriceMinor===null?null:unitPriceMinor*quantity,currency,readyDate,message:normalized.message,recordedAt:new Date().toISOString()};
    const payload=JSON.stringify(response);
    await tx`INSERT INTO more_units_responses(inquiry_id,revision,request_key,request_hash,payload,staff_user_id)
      VALUES(${id},${response.revision},${key},${hash},${payload}::text::jsonb,${actor.userId})`;
    await tx`UPDATE public_inquiries SET more_units_response=${payload}::text::jsonb,updated_at=NOW() WHERE id=${id}`;
    await writeAuditEvent(tx,{...auditActor(actor),action:"inquiry.more_units_response_recorded",resourceType:"Inquiry",resourceId:id,outcome:"SUCCESS",metadata:{revision:response.revision,availability:response.availability}});
    return {response,replayed:false};
  });
  return out.error?json({error:out.error},out.status):json(out,out.replayed?200:201);
}
