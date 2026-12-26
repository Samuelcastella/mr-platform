import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SQL } from "bun";
import { writeAuditEvent } from "../auth";
import { issueStaffRecovery } from "../staff-recovery";
import { gmailRecoveryDelivery } from "../staff-recovery-mail";

const env = Bun.env;
const api = new URL(env.API_BASE_URL || "http://127.0.0.1:3011");
const panel = new URL(env.CONTROL_CENTER_BASE || "http://127.0.0.1:3012");
if (env.ALLOW_DESTRUCTIVE_TEST_DB !== "true" || env.PGHOST !== "127.0.0.1" ||
    !/recovery_test/.test(env.PGDATABASE || "") ||
    api.hostname !== "127.0.0.1" || panel.hostname !== "127.0.0.1") {
  throw new Error("Use a disposable local database and both local services.");
}
const db = new SQL({
  hostname: env.PGHOST, port: Number(env.PGPORT), username: env.PGUSER,
  password: env.PGPASSWORD, database: env.PGDATABASE, max: 5
});
const email = `staff-${randomUUID()}@example.test`;
const oldPassword = "Local-Old-Recovery-Password!";
const newPassword = "Local-New-Recovery-Password!";
const exampleOrigin = "https://panel.example.test";
let links: string[] = [];
const sink = async (to: string, link: string) => {
  assert.equal(to, email);
  assert.ok(link.startsWith(exampleOrigin + "/recover-password#"));
  links.push(new URL(link).hash.slice(1));
};
const fakeGmail = (async (_url: string, init: RequestInit) => {
  const message = Buffer.from(JSON.parse(init.body as string).raw, "base64url").toString();
  const [headers, encoded] = message.split("\r\n\r\n");
  assert.ok(headers.split("\r\n").includes("To: " + email));
  const link = Buffer.from(encoded, "base64").toString().split("\n\n").at(-1)!;
  await sink(email, link);
  return new Response(null, {status: 200});
}) as typeof fetch;
const gmail = gmailRecoveryDelivery("operator@example.test", "fake_credential_for_gmail_tests", fakeGmail);
const issue = () => issueStaffRecovery(db, email.toUpperCase(), exampleOrigin, writeAuditEvent, gmail);
const recover = (token: string, password = newPassword, origin = panel.origin) => fetch(new URL("/recover-password", panel), {
  method: "POST", headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ token, password })
});
const login = (password: string) => fetch(new URL("/v1/auth/login", api), {
  method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email,password})
});

try {
  const oldHash = await Bun.password.hash(oldPassword, {algorithm:"argon2id"});
  const [staff] = await db`INSERT INTO staff_users(email_normalized,display_name,password_hash,status)
    VALUES(${email},'Cuenta ficticia',${oldHash},'ACTIVE') RETURNING id`;
  const [role] = await db`SELECT id FROM roles WHERE code='ADMIN'`;
  await db`INSERT INTO user_role_assignments(user_id,role_id,scope_type) VALUES(${staff.id},${role.id},'GLOBAL')`;
  assert.equal(await issue(), false, "unverified account has no recovery");
  const publicIssue = await fetch(new URL("/v1/auth/issue-staff-recovery", api), {
    method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({email})
  });
  assert.ok([401,403,404,405].includes(publicIssue.status), "no public recovery issuer");
  await db`UPDATE staff_users SET email_verified_at=NOW(), status='DISABLED' WHERE id=${staff.id}`;
  assert.equal(await issue(), false, "disabled account has no recovery");
  await db`UPDATE staff_users SET status='ACTIVE' WHERE id=${staff.id}`;
  const before = await login(oldPassword);
  assert.equal(before.status, 200);
  const cookie = before.headers.get("set-cookie")!.split(";")[0];
  assert.equal(await issue(), true);
  const sheet = await fetch(new URL("/recover-password", panel));
  assert.equal(sheet.status, 200);
  assert.equal(sheet.headers.get("x-mr-staff-recovery-origin"), panel.origin);
  const capability = await fetch(new URL("/v1/auth/recovery-ready",api));
  assert.equal(capability.status,200);
  assert.deepEqual(await capability.json(),{recoveryReady:true});
  assert.match(await (await fetch(new URL("/login", panel))).text(),/responsable autorizado/);
  assert.equal(sheet.headers.get("cache-control"), "no-store");
  assert.equal(sheet.headers.get("referrer-policy"), "no-referrer");
  assert.match(await sheet.text(), /Elige una contraseña nueva/);
  assert.match(await (await fetch(new URL("/recover-password.js", panel))).text(), /location\.hash/);
  assert.equal((await recover(links[0], newPassword, "https://another.example.test")).status, 403);
  assert.equal((await recover(links[0], "short")).status, 400);
  await db`UPDATE staff_password_recovery SET expires_at=NOW()-INTERVAL '1 second' WHERE user_id=${staff.id}`;
  assert.equal((await recover(links[0])).status, 400);
  await assert.rejects(issueStaffRecovery(db,email,exampleOrigin,writeAuditEvent,async()=> {
    throw new Error("fake delivery failure");
  }),/recovery_delivery_failed/);
  assert.equal((await db`SELECT token_hash FROM staff_password_recovery WHERE user_id=${staff.id}`).length, 0);
  assert.equal(await issue(), true);
  const changedEmail = `changed-${randomUUID()}@example.test`;
  await db`UPDATE staff_users SET email_normalized=${changedEmail}, email_verified_at=NOW() WHERE id=${staff.id}`;
  assert.equal((await recover(links.at(-1)!)).status, 400, "issued link cannot recover account with changed recipient");
  await db`UPDATE staff_users SET email_normalized=${email}, email_verified_at=NOW() WHERE id=${staff.id}`;
  assert.equal((await recover(links.at(-1)!)).status, 400, "restoring original email does not resurrect recovery");
  assert.equal(await issue(), true);
  await db`UPDATE staff_users SET status='LOCKED' WHERE id=${staff.id}`;
  assert.equal((await recover(links.at(-1)!)).status, 400, "issued link cannot unlock account");
  await db`UPDATE staff_users SET status='ACTIVE' WHERE id=${staff.id}`;
  assert.equal((await recover(links.at(-1)!)).status, 400, "reactivating a staff account does not resurrect recovery");
  assert.equal(await issue(), true);
  assert.equal(await issue(), true);
  const valid = links.at(-1)!;
  const [stored] = await db`SELECT token_hash,consumed_at FROM staff_password_recovery WHERE user_id=${staff.id}`;
  assert.equal(stored.token_hash.length, 64);
  assert.notEqual(stored.token_hash, valid);
  assert.equal(stored.consumed_at, null);
  assert.equal((await recover(links.at(-2)!)).status, 400);
  assert.equal((await recover("x".repeat(43))).status, 400);
  const statuses = (await Promise.all([recover(valid), recover(valid)])).map(x=>x.status).sort();
  assert.deepEqual(statuses, [200,400], "only one simultaneous redemption succeeds");
  assert.equal((await recover(valid)).status, 400);
  assert.equal((await fetch(new URL("/v1/auth/me",api),{headers:{cookie}})).status, 401);
  assert.equal((await login(oldPassword)).status, 401);
  const after = await login(newPassword);
  assert.equal(after.status, 200);
  const account = (await after.json()).user;
  assert.equal(account.id, Number(staff.id));
  assert.equal(account.roles[0].code, "ADMIN");
  const audit = await db`SELECT action,metadata FROM audit_events WHERE resource_type='StaffUser'
    AND resource_id=${String(staff.id)} AND action LIKE 'security.staff_%'`;
  assert.equal(audit.filter((x:any)=>x.action==="security.staff_password_recovered").length, 1);
  assert.equal(JSON.stringify(audit).includes(valid), false);
  assert.equal(JSON.stringify(audit).includes(newPassword), false);
  console.log("PASS: local UI + API + PostgreSQL; verified recipient, fake mail, expiry, failure, one-time race, sessions and roles.");
} finally {
  await db.close();
}
