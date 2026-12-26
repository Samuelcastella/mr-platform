# MR עדולם — Conciliación P1 de Accesos, Dirección y Reserva de retiro

**Candidato independiente de P2, 2026-12-26 UTC. No publicado, sin activación real.**

## Fuentes conciliadas
- Base exacta `cf1974801dc5d67f2a17f2929cb05c44deafd8b2` (main tras #173). No se modifica main ni la revisión separada de P2.
- [#176 Accesos](https://github.com/Samuelcastella/mr-platform/pull/176), `77d95f1885a88de8040a30d0305fb97db64bd263`: puerta de disponibilidad del API/panel; preflight preemisión, acuse de recuperación exacto, guía de login.
- [#178 M04](https://github.com/Samuelcastella/mr-platform/pull/178), `fad88478dc9cf6f776e35470eb3f9c7d5f9875c5`: solicitud pospedido autenticada, pausa con revisión y rechazo/retiro. No se aplica destino nuevo, ni altera dinero o stock.
- [#179 M02/M04](https://github.com/Samuelcastella/mr-platform/pull/179), `4816f6471c0004f298544db45cf87b9ace27c8ea`: consentimiento explícito y sellado del plazo de retiro antes de checkout; si los términos no coinciden, no inscribe vencimiento. Sin consentimiento histórico no se ejecuta expiración automática.

Cherry-picks separados sobre la base; autoría y trazabilidad de las tres propuestas conservadas. Se revisó el merge automático en `auth.ts`, `index.ts` API/Control Center y `web/storefront/index.html`. El candidato incorpora ambos guardas M04, el scope de recuperación, el consentimiento/ubicación/pago y toda la ruta de consulta de cantidad previa (#173).

## Invariantes y aceptación
- Recuperación OFF: endpoints 404; sin envío real. Si se habilita, no emite hasta disponer de API y panel, no permite correos ajenos, y el secreto se consume una vez. No altera permisos ni inventario.
- Dirección OFF: ruta original válida y ninguna nueva solicitud; una pausa existente sigue protegida. Con bandera ON únicamente se registra propuesta/historia y pausa; no cambia automáticamente el destino, la tarifa o los fondos.
- Reserva de retiro OFF: catálogo sin política, no crea plazos ni libera reservas por inasistencia. Con bandera ON en DEMO exige coincidencia de términos de ubicación antes del checkout, efectivo pendiente y consentimiento exacto. READY inicia plazo, y no libera pedido pagado o sometido a revisión.
- Cancelación, preparación, cobro y stock deben conservar sus invariantes con las tres funcionalidades en el mismo árbol. No modificar semántica de #172/#173, no cobrar, reservar ni devolver dinero real.

## Evidencia local exacta (Bun 1.5.0 / PostgreSQL 18.7)
Base desechable dedicada `127.0.0.1`, datos ficticios DEMO, Chromium local 320/390/1280; las banderas se habilitaron solo para el proceso de prueba.
- Dirección ON: solicitud, versión, token, ubicación/rol/CSRF, cambio de cotización, idempotencia, carrera cancelación/despacho, dinero/inventario intactos. Chromium corrige desde Mis pedidos, recupera respuesta perdida, escapa datos y verifica no persistir dirección. Dirección OFF: vía anterior disponible. Ambos PASS, con recuperación y plazo de retiro ON en DEMO.
- Retiro: 106 controles PASS; Chromium móvil verifica revisión CASH+STORE_PICKUP, cero POST antes de confirmar, consentimiento exacto y plazo READY; sin `SALE` ni cambios de pago por expiración. Recuperación y dirección ON en DEMO.
- Cancelaciones: regresión completa PASS, navegador móvil 320/390/1280, recibo perdido tras commit, rol, tokens, retiro voluntario, carrera y bloqueo; demás flags ON solo en DEMO.
- Recuperación: 5 tests/52 aserciones de correo ficticio, panel real con upstream ficticio y preflight; recuperación HTTP+PG aislado PASS con dirección y vencimiento ON para el ensayo. Confirmado modo OFF: 404 panel/API y `pickupHoldPolicy:null` catálogo. Ningún correo ni cuenta real.
- `npm test` storefront PASS (contrato del proxy, acciones, diseño, tracking, checkout y saldos, dirección exacta y privacidad, devolución). `git diff --check` limpio.

El CI se amplía después de la validación funcional para ejecutar los mismos ensayos relevantes con flags combinados únicamente en pasos DEMO; la regresión general conserva su configuración original. No cambian flags de Railway ni despliegues.

## Puertas que no se cierran con estos ensayos
- Verificar CI exacto de la nueva combinación y solicitar autorización separada de respaldo/despliegue, sin fusionar ni activar por defecto.
- Dirección real de tienda, horarios/feriados, tarifa/ETA de entrega, plazo comercial de recogida, aviso al estar READY y registro inmediato de efectivo. Definir quién puede cancelar y reconciliar pagos.
- La corrección pospedido **no aplica el nuevo destino**; se necesita política y transacción de reconfirmación/recotización, autorización comercial, privacidad y retención.
- Recuperación real: operador autorizado, cuenta StaffUser previamente registrada y verificada, origen HTTPS y flags coordinados, remitente/OAuth `gmail.send` seguro y comprobación de recepción/acceso reales. No compartir secretos por chat.
- Confirmación desde iPhone físico, conteo físico y prueba comercial bajo autorización específica. No tratar pruebas DEMO como operación real; P2 mantiene revisión separada.
