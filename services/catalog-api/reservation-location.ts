// Public stock and order reservations share the same active location selector.
// Keep existing first-active-location policy until a commercial routing policy
// is specified. No cross-location aggregation or automatic transfer.
export function parseReservationLocation(value: unknown): number | null | undefined {
  if (value == null) return null;
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

export async function resolveReservationLocation(db: any, requested: number | null): Promise<number | null> {
  const rows = await db`
    SELECT id FROM locations
    WHERE active AND (${requested}::bigint IS NULL OR id = ${requested}::bigint)
    ORDER BY id LIMIT 1`;
  return rows.length ? Number(rows[0].id) : null;
}
