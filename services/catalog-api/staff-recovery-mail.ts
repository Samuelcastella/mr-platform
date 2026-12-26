const mailbox = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
export const recoveryMailSubject = "Restablece tu contraseña del Control Center";

export function recoveryMailText(link: string) {
  return "Abre este enlace para elegir una nueva contraseña. Caduca en 15 minutos. Si no lo solicitaste, ignora el mensaje.\n\n" + link;
}

function exactMailbox(value: string) {
  if (value.length > 254 || !mailbox.test(value) || /[\r\n]/.test(value)) {
    throw new Error("invalid_mailbox");
  }
  return value;
}

export function gmailRecoveryDelivery(sender: string, accessToken: string, request: typeof fetch = fetch) {
  const from = exactMailbox(sender);
  if (!/^[A-Za-z0-9._~+/=-]{20,4096}$/.test(accessToken)) throw new Error("invalid_mail_credential");
  return async (recipient: string, link: string) => {
    const to = exactMailbox(recipient);
    const message = [
      "From: " + from, "To: " + to,
      "Subject: =?UTF-8?B?" + Buffer.from(recoveryMailSubject).toString("base64") + "?=",
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64", "",
      Buffer.from(recoveryMailText(link)).toString("base64").match(/.{1,76}/g)!.join("\r\n")
    ].join("\r\n");
    // Explicit mailbox selection prevents quietly sending through a different
    // Google account. Gmail authenticates access to that mailbox.
    const endpoint = "https://gmail.googleapis.com/gmail/v1/users/" + encodeURIComponent(from) + "/messages/send";
    const response = await request(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { authorization: "Bearer " + accessToken, "content-type": "application/json" },
      body: JSON.stringify({ raw: Buffer.from(message).toString("base64url") })
    });
    const ok = response.ok;
    await response.body?.cancel();
    if (!ok) throw new Error("delivery_failed");
  };
}

/** Check only the public panel, never send account data or mail credentials. */
export async function assertRecoveryPanelReady(origin: string, request: typeof fetch = fetch) {
  let base: URL;
  try { base = new URL(origin); } catch { throw new Error("invalid_recovery_origin"); }
  if (base.protocol !== "https:" || base.origin !== origin || base.username || base.password) {
    throw new Error("invalid_recovery_origin");
  }
  try {
    const response = await request(base.origin + "/recover-password", {
      method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
      signal: AbortSignal.timeout(5000)
    });
    const ready = response.status === 200 &&
      response.headers.get("x-mr-staff-recovery-origin") === base.origin;
    await response.body?.cancel();
    if (!ready) throw new Error("recovery_panel_unavailable");
  } catch {
    throw new Error("recovery_panel_unavailable");
  }
}
