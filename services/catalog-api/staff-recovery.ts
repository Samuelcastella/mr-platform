import { createHash, randomBytes } from "node:crypto";

type DB = any;
type Audit = (db: DB, entry: {
  actorType: "SYSTEM" | "SERVICE";
  actorService?: string;
  action: string;
  resourceType: "StaffUser";
  resourceId: string;
  outcome: "SUCCESS";
}) => Promise<void>;

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export async function ensureRecoverySchema(db: DB) {
  await db`
    CREATE TABLE IF NOT EXISTS staff_password_recovery (
      user_id BIGINT PRIMARY KEY REFERENCES staff_users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      recipient TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ
    )`;
  // A previously issued secret must not come back to life after an account is
  // locked, disabled, or reverified, even if its original identity is restored.
  // Staff row is already locked by the UPDATE, matching issue/redeem ordering.
  await db.unsafe(`
    CREATE OR REPLACE FUNCTION invalidate_staff_recovery_on_identity_change()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      DELETE FROM staff_password_recovery WHERE user_id = NEW.id AND consumed_at IS NULL;
      RETURN NEW;
    END;
    $$`);
  await db.unsafe(`
    CREATE OR REPLACE TRIGGER staff_recovery_identity_change
    AFTER UPDATE OF email_normalized, email_verified_at, status ON staff_users
    FOR EACH ROW WHEN (
      OLD.email_normalized IS DISTINCT FROM NEW.email_normalized OR
      OLD.email_verified_at IS DISTINCT FROM NEW.email_verified_at OR
      OLD.status IS DISTINCT FROM NEW.status
    )
    EXECUTE FUNCTION invalidate_staff_recovery_on_identity_change()`);
}

// Called only from the authorized operator job, not from a public route.
export async function issueStaffRecovery(db: DB, email: string, origin: string, audit: Audit,
  deliver: (recipient: string, link: string) => Promise<void>) {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.origin !== origin || base.username || base.password) {
    throw new Error("invalid_recovery_origin");
  }
  const token = randomBytes(32).toString("base64url");
  const hash = digest(token);
  const recipient = await db.begin(async (tx: DB) => {
    const [staff] = await tx`
      SELECT id, email_normalized FROM staff_users
      WHERE email_normalized = ${email.trim().toLowerCase()} AND status = 'ACTIVE'
        AND email_verified_at IS NOT NULL
      FOR UPDATE`;
    if (!staff) return null;
    await tx`
      INSERT INTO staff_password_recovery(user_id, token_hash, recipient, expires_at)
      VALUES (${staff.id}, ${hash}, ${staff.email_normalized}, NOW() + INTERVAL '15 minutes')
      ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash,
        recipient = EXCLUDED.recipient, expires_at = EXCLUDED.expires_at, consumed_at = NULL`;
    await audit(tx, {
      actorType: "SERVICE", actorService: "staff-recovery-operator",
      action: "security.staff_recovery_issued", resourceType: "StaffUser",
      resourceId: String(staff.id), outcome: "SUCCESS"
    });
    return staff.email_normalized as string;
  });
  if (!recipient) return false;
  try {
    await deliver(recipient, base.origin + "/recover-password#" + token);
    return true;
  } catch {
    await db`DELETE FROM staff_password_recovery WHERE token_hash = ${hash}`;
    throw new Error("recovery_delivery_failed");
  }
}

export async function redeemStaffRecovery(db: DB, token: unknown, password: unknown, audit: Audit) {
  if (typeof password !== "string" || password.length < 12 || password.length > 256) {
    return "invalid_password";
  }
  if (typeof token !== "string" || !tokenPattern.test(token)) return "invalid_recovery";
  const hash = digest(token);
  const [lookup] = await db`
    SELECT user_id FROM staff_password_recovery
    WHERE token_hash = ${hash} AND expires_at > NOW() AND consumed_at IS NULL`;
  if (!lookup) return "invalid_recovery";
  return await db.begin(async (tx: DB) => {
    // Take the user lock before the token lock, matching the issuer and login.
    const [staff] = await tx`
      SELECT id, email_normalized FROM staff_users WHERE id = ${lookup.user_id}
        AND status = 'ACTIVE' AND email_verified_at IS NOT NULL FOR UPDATE`;
    if (!staff) return "invalid_recovery";
    const [claimed] = await tx`
      UPDATE staff_password_recovery SET consumed_at = NOW()
      WHERE user_id = ${staff.id} AND token_hash = ${hash} AND recipient = ${staff.email_normalized}
        AND expires_at > clock_timestamp() AND consumed_at IS NULL RETURNING user_id`;
    if (!claimed) return "invalid_recovery";
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    await tx`UPDATE staff_users SET password_hash = ${passwordHash}, updated_at = NOW() WHERE id = ${staff.id}`;
    await tx`UPDATE staff_sessions SET status = 'REVOKED', revoked_at = NOW()
      WHERE user_id = ${staff.id} AND status = 'ACTIVE'`;
    await audit(tx, {
      actorType: "SYSTEM", action: "security.staff_password_recovered",
      resourceType: "StaffUser", resourceId: String(staff.id), outcome: "SUCCESS"
    });
    return "ok";
  });
}
