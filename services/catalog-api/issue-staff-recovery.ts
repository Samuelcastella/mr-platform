import { SQL } from "bun";
import { writeAuditEvent } from "./auth";
import { issueStaffRecovery } from "./staff-recovery";
import { gmailRecoveryDelivery, recoveryMailSubject, recoveryMailText, assertRecoveryPanelReady } from "./staff-recovery-mail";

// Operator-only job. The runtime environment and sending identity must already
// be approved. No token, link, recipient or provider body is printed.
const env = Bun.env;
const provider = env.STAFF_RECOVERY_MAIL_PROVIDER || "resend";
const required = ["STAFF_RECOVERY_EMAIL", "STAFF_RECOVERY_ORIGIN", "STAFF_RECOVERY_MAIL_FROM",
  "PGHOST", "PGUSER", "PGPASSWORD", "PGDATABASE"] as const;
if (env.STAFF_RECOVERY_ENABLED !== "true" || Bun.argv[2] !== "--confirmed" ||
    required.some(key => !env[key]) ||
    (provider !== "resend" && provider !== "gmail") ||
    (provider === "resend" && !env.STAFF_RECOVERY_RESEND_KEY)) {
  console.error("Recovery disabled or operator configuration incomplete.");
  process.exit(1);
}
const db = new SQL({
  hostname: env.PGHOST, port: Number(env.PGPORT || 5432), username: env.PGUSER,
  password: env.PGPASSWORD, database: env.PGDATABASE, tls: false, max: 1
});
async function readGmailAccessToken() {
  if (process.stdin.isTTY) throw new Error("secure_credential_pipe_required");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of Bun.stdin.stream()) {
    size += chunk.length;
    if (size > 4100) throw new Error("invalid_mail_credential");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

try {
  // Do not create or invalidate a recovery token until the fixed public panel
  // explicitly acknowledges readiness (including its upstream API).
  await assertRecoveryPanelReady(env.STAFF_RECOVERY_ORIGIN!);
  const delivery = provider === "gmail"
    ? gmailRecoveryDelivery(env.STAFF_RECOVERY_MAIL_FROM!, await readGmailAccessToken())
    : async (recipient: string, link: string) => {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { authorization: "Bearer " + env.STAFF_RECOVERY_RESEND_KEY,
          "content-type": "application/json" },
        body: JSON.stringify({
          from: env.STAFF_RECOVERY_MAIL_FROM, to: [recipient],
          subject: recoveryMailSubject,
          text: recoveryMailText(link)
        })
      });
      if (!response.ok) throw new Error("delivery_failed");
      await response.body?.cancel();
    };
  const sent = await issueStaffRecovery(db, env.STAFF_RECOVERY_EMAIL!, env.STAFF_RECOVERY_ORIGIN!,
    writeAuditEvent, delivery);
  if (!sent) throw new Error("not_eligible");
  console.log("Recovery delivery accepted.");
} catch {
  console.error("Recovery was not sent. Verify operator configuration and account eligibility.");
  process.exitCode = 1;
} finally {
  await db.close();
}
