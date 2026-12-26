import { expect, test } from "bun:test";
import { gmailRecoveryDelivery, recoveryMailSubject, assertRecoveryPanelReady } from "../staff-recovery-mail";

const from = "sender@example.test", to = "staff@example.test";
const dummyAuth = "fictitious_NotARealCredential123";
const dummyLink = "https://panel.example.test/recover-password#" + "x".repeat(43);

test("Gmail request selects only the approved sender and registered recipient", async () => {
  let invoked = 0;
  const request = (async (url: string, init: RequestInit) => {
    invoked++;
    expect(url).toBe("https://gmail.googleapis.com/gmail/v1/users/sender%40example.test/messages/send");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + dummyAuth);
    const payload = JSON.parse(init.body as string);
    expect(Object.keys(payload)).toEqual(["raw"]);
    const [header, body] = Buffer.from(payload.raw, "base64url").toString().split("\r\n\r\n");
    expect(header).toContain("From: " + from + "\r\nTo: " + to);
    expect(header).not.toMatch(/(?:\r\n)(?:Cc|Bcc):/i);
    expect(header).toContain(Buffer.from(recoveryMailSubject).toString("base64"));
    expect(header).not.toContain(dummyAuth);
    expect(Buffer.from(body, "base64").toString()).toContain(dummyLink);
    return new Response('{"id":"fake-provider-id"}', { status: 200 });
  }) as typeof fetch;
  await gmailRecoveryDelivery(from, dummyAuth, request)(to, dummyLink);
  expect(invoked).toBe(1);
});

test("Gmail rejects injected headers, does not follow redirects and hides provider errors", async () => {
  let invoked = 0;
  const fake = (async () => {
    invoked++;
    return new Response("sensitive-provider-body", { status: 403 });
  }) as typeof fetch;
  expect(() => gmailRecoveryDelivery(from + "\r\nCc: other@example.test", dummyAuth, fake)).toThrow("invalid_mailbox");
  expect(() => gmailRecoveryDelivery(from, "", fake)).toThrow("invalid_mail_credential");
  const deliver = gmailRecoveryDelivery(from, dummyAuth, fake);
  await expect(deliver(to + "\r\nBcc: other@example.test", dummyLink)).rejects.toThrow("invalid_mailbox");
  expect(invoked).toBe(0);
  await expect(deliver(to, dummyLink)).rejects.toThrow("delivery_failed");
  expect(invoked).toBe(1);
});

const panelOrigin = "https://panel.example.test";
test("issuer preflight confirms exact configured HTTPS origin before issuing", async () => {
  let calls = 0;
  const fake = (async (url: string, init: RequestInit) => {
    calls++;
    expect(url).toBe(panelOrigin + "/recover-password");
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    return new Response(null,{ status: 200, headers: {"x-mr-staff-recovery-origin":panelOrigin} });
  }) as typeof fetch;
  await assertRecoveryPanelReady(panelOrigin, fake);
  expect(calls).toBe(1);
  for (const invalid of ["http://panel.example.test", panelOrigin + "/", panelOrigin + "?q=1", panelOrigin + "#secret", "https://operator@panel.example.test"]) {
    await expect(assertRecoveryPanelReady(invalid, fake)).rejects.toThrow("invalid_recovery_origin");
  }
  expect(calls).toBe(1);
});

test("issuer preflight fails closed if panel/API is unavailable or marker differs", async () => {
  for (const [status,marker] of [[404,panelOrigin],[503,panelOrigin],[302,panelOrigin],[200,null],[200,"https://other.example.test"]] as const) {
    const fake = (async () => new Response(null,{status,headers:marker ? {"x-mr-staff-recovery-origin":marker}: {}})) as typeof fetch;
    await expect(assertRecoveryPanelReady(panelOrigin,fake)).rejects.toThrow("recovery_panel_unavailable");
  }
  const fake = (async () => {throw new Error("private-provider-response");}) as typeof fetch;
  await expect(assertRecoveryPanelReady(panelOrigin,fake)).rejects.toThrow("recovery_panel_unavailable");
});
