import { Buffer } from "node:buffer";

const limit = 4 * 1024 * 1024;
export const photoKeyPattern = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
export const photoResource = new RegExp("^/v1/catalog-photos/(" + photoKeyPattern + ")$");

export function parseCatalogPhoto(value: unknown) {
  if (value == null) return null;
  if (typeof value !== "string" || !value.length || value.length > Math.ceil(limit / 3) * 4
      || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length < 12 || bytes.length > limit) return false;
  const mime = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    ? "image/jpeg"
    : bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    ? "image/png"
    : bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WEBP"
    ? "image/webp" : null;
  return mime ? {base64:value,mime} : false;
}

export async function ensureCatalogPhotos(db: any) {
  await db`CREATE TABLE IF NOT EXISTS catalog_photo_uploads (
    photo_key UUID PRIMARY KEY,
    image_id BIGINT NOT NULL UNIQUE REFERENCES product_images(id) ON DELETE CASCADE,
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
    bytes BYTEA NOT NULL CHECK (octet_length(bytes) BETWEEN 12 AND 4194304)
  )`;
}

export async function insertCatalogImage(db: any, data: {
  productId:number; url:string|null; alt:string; sort:number;
  photo:Exclude<ReturnType<typeof parseCatalogPhoto>,false>;
}) {
  const key = data.photo ? crypto.randomUUID() : null;
  const href = key ? "/api/v1/catalog-photos/" + key : data.url;
  const rows = await db`INSERT INTO product_images(product_id,url,alt_text,sort_order,active)
    VALUES(${data.productId},${href},${data.alt},${data.sort},TRUE)
    RETURNING id,product_id,url,alt_text,sort_order,active,created_at`;
  if (key && data.photo) {
    await db`INSERT INTO catalog_photo_uploads(photo_key,image_id,mime,bytes)
      VALUES(${key}::uuid,${rows[0].id},${data.photo.mime},decode(${data.photo.base64},'base64'))`;
  }
  return rows[0];
}

export async function serveCatalogPhoto(db:any, key:string, publishedOnly:boolean) {
  const rows = await db`SELECT m.mime,encode(m.bytes,'base64') AS encoded
    FROM catalog_photo_uploads m
    JOIN product_images i ON i.id=m.image_id
    JOIN products p ON p.id=i.product_id
    WHERE m.photo_key=${key}::uuid AND i.active
      AND (NOT ${publishedOnly}::boolean OR p.status = 'active') LIMIT 1`;
  if (!rows.length) return new Response(null,{status:404,headers:{"cache-control":"no-store"}});
  return new Response(new Uint8Array(Buffer.from(rows[0].encoded,"base64")),{
    headers:{
      "content-type":rows[0].mime,"cache-control":"no-store",
      "x-content-type-options":"nosniff","content-security-policy":"default-src 'none'; sandbox"
    }
  });
}

export async function readCatalogJson(req:Request) {
  const max = Math.ceil(limit / 3) * 4 + 64 * 1024;
  const reader = req.body?.getReader();
  if (!reader) return null;
  const chunks:Uint8Array[]=[];
  let length=0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks,length).toString("utf8"));
  } catch { return null; }
}
