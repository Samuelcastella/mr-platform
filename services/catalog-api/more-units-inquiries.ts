import { createHash } from "node:crypto";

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

export async function submitMoreUnitsInquiry(req: Request, db: DB, data: InquiryData, requested: any) {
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
  const hash = createHash("sha256").update(JSON.stringify({ ...data, variantId, totalQuantity, contactConsent:true })).digest("hex");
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
    contactConsent:true });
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
