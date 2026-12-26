export const recoveryScript = `
(() => {
  const form = document.querySelector("form");
  const notice = document.querySelector("[role=status]");
  const token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    notice.textContent = "Abre el enlace completo que recibiste por correo.";
    form.hidden = true;
    return;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    if (data.get("password") !== data.get("confirmPassword")) {
      notice.textContent = "Las contraseñas no coinciden.";
      return;
    }
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      const response = await fetch("/recover-password", {
        method: "POST", headers: { "content-type": "application/json" },
        credentials: "omit", body: JSON.stringify({token, password: data.get("password")})
      });
      if (response.ok) {
        form.reset();
        location.replace("/login?recovered=1");
        return;
      }
      notice.textContent = response.status === 400
        ? "El enlace no es válido, caducó o ya se usó."
        : "No se pudo restablecer la contraseña. Intenta más tarde.";
    } catch {
      notice.textContent = "No se pudo conectar. Intenta más tarde.";
    } finally {
      button.disabled = false;
    }
  });
})();
`;

export function recoveryPage(css: string) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Restablecer contraseña · MR עדולם</title><style>${css}</style>
  <script src="/recover-password.js" defer></script></head><body>
  <main class="login"><div class="eyebrow">Acceso privado</div><h1>Elige una contraseña nueva</h1>
  <p role="status" aria-live="polite"></p><noscript>Activa JavaScript para abrir este enlace privado.</noscript>
  <form method="post" action="/recover-password">
  <label>Contraseña nueva<input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="256"></label>
  <label>Confirma la contraseña<input type="password" name="confirmPassword" autocomplete="new-password" required minlength="12" maxlength="256"></label>
  <button>Guardar contraseña</button></form><p><a href="/login">Volver al acceso</a></p></main></body></html>`;
}

export function recoveryUnavailablePage(css: string) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Recuperación no disponible · MR עדולם</title><style>${css}</style></head><body>
  <main class="login"><div class="eyebrow">Acceso privado</div><h1>Recuperación no disponible</h1>
  <p role="status">La recuperación de contraseña no está disponible en este momento.
  Intenta abrir el enlace desde tu correo más tarde o solicita ayuda al responsable autorizado. No compartas tu contraseña ni códigos.</p>
  <p><a href="/login">Volver al acceso</a></p></main></body></html>`;
}
