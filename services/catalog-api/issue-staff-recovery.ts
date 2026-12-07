import { SQL } from "bun";
import { writeAuditEvent } from "./auth";
import { issueStaffRecovery } from "./staff-recovery";

// Operator-only job. The runtime environment and sending identity must already
// be approved. No token, link, recipient or provider body is printed.
const env = Bun.env;
const required = ["STAFF_RECOVERY_EMAIL", "STAFF_RECOVERY_ORIGIN", "STAFF_RECOVERY_MAIL_FROM",
  "STAFF_RECOVERY_RESEND_KEY", "PGHOST", "PGUSER", "PGPASSWORD", "PGDATABASE"] as const;
if (env.STAFF_RECOVERY_ENABLED !== "true" || Bun.argv[2] !== "--confirmed" ||
    required.some(key => !env[key])) {
  console.error("Recovery disabled or operator configuration incomplete.");
  process.exit(1);
}
const db = new SQL({
  hostname: env.PGHOST, port: Number(env.PGPORT || 5432), username: env.PGUSER,
  password: env.PGPASSWORD, database: env.PGDATABASE, tls: false, max: 1
});
try {
  const sent = await issueStaffRecovery(db, env.STAFF_RECOVERY_EMAIL!, env.STAFF_RECOVERY_ORIGIN!,
    writeAuditEvent, async (recipient, link) => {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { authorization: "Bearer " + env.STAFF_RECOVERY_RESEND_KEY,
          "content-type": "application/json" },
        body: JSON.stringify({
          from: env.STAFF_RECOVERY_MAIL_FROM, to: [recipient],
          subject: "Restablece tu contraseña del Control Center",
          text: "Abre este enlace para elegir una nueva contraseña. Caduca en 15 minutos. Si no lo solicitaste, ignora el mensaje.\n\n" + link
        })
      });
      if (!response.ok) throw new Error("delivery_failed");
      await response.body?.cancel();
    });
  if (!sent) throw new Error("not_eligible");
  console.log("Recovery delivery accepted.");
} catch {
  console.error("Recovery was not sent. Verify operator configuration and account eligibility.");
  process.exitCode = 1;
} finally {
  await db.close();
}
