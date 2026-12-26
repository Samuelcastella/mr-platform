# M02/M03/M04 — Consentimiento previo de plazo WEB

Revisión DEMO. No constituye política comercial. Flag de vencimiento apagado por defecto.
Base cf197480. Hallazgo de auditoría: el checkout mostraba sólo retiro gratis,
mientras startPickupHoldInTx podía iniciar automáticamente cualquier duración
configurada al llegar a READY. Un cliente no informado o con cliente antiguo
podría perder la reserva sin haber visto esas condiciones.

## Contrato
- El catálogo activo informa, junto a locationId de inventario, sólo la
  política pública de esa ubicación, si existe. Versión 1, ubicación y minutos
  transcurridos exactos; no se publican valores por defecto.
- Revisión CASH + STORE_PICKUP muestra esa duración y explica inicio al quedar
  listo, posible liberación si no se registra pago/retiro, y consulta de horario.
  La misma acción de confirmar exige aceptar explícitamente el plazo mostrado.
- Checkout guarda en metadata el consentimiento exacto validado contra el
  canal WEB, modalidad, método, ubicación y política actual. Un cliente antiguo,
  una consulta fallida o una política cambiada no impiden comprar pero excluyen
  el pedido del vencimiento automático. No se acepta una duración inventada ni
  se recrea consentimiento a posteriori. Idempotencia conserva solicitud original.
- En READY sólo se inscribe si el consentimiento sellado coincide con política
  vigente; en ejecución, cualquier plazo antiguo sin consentimiento exacto
  se mantiene pausado, sin mutaciones. No se acortan plazos sellados válidos.
- No tocar órdenes, pagos, fotos, datos reales, flags de despliegue ni inventario
  real; el fixture 60 minutos es ficticio y no es recomendación.

## Criterios
Pruebas DEMO sobre checkout, READY, expiración, cliente antiguo, duración/tienda
incorrectas, política apagada, idempotencia, reserva sin consentimiento, y
revisión web con el propio código de interfaz. Operación requiere aún confirmar
horarios, feriados, comunicación de Ready, cupo de caja y política comercial.

## Evidencia local reproducible

PostgreSQL 18.7, Bun 1.5.0, puertos TCP locales DEMO 55866/37911,
Control Center 37913, storefront 37912. Fixture original de #168 ampliado:
`scripts/qa/pickup-hold-local.ts` y navegador
`scripts/qa/pickup-hold-consent-browser.cjs`.

- 106 comparaciones de integración con política DEMO vigente. Incluye
  checkout idempotente, cliente sin consentimiento, duración/ubicación
  incorrecta, pausa de un plazo histórico sin evidencia, carrera cobro /
  vencimiento / entrega, cambio de política de 60 a 61 minutos entre checkout
  y READY (no inscribe), y preservación de plazo ya sellado. El importe,
  inventario y auditoría siguen bajo invariantes existentes.
- Chromium móvil real 320/390px: revisión explícita antes de confirmar, cero
  POST antes de confirmar, transferencia sin plazo, regreso a efectivo,
  checkout DEMO exacto L30 y consentimiento leído en BD, READY crea el plazo.
- 15 comparaciones con flag OFF y 15 con configuración inválida: sin plazo,
  sin consentimiento almacenado, sin expiración ni modificaciones de reserva.
- Node, pruebas de diseño de la tienda: contrato de política, tipos/location
  exactos, ausencia segura, texto explícito y payload; pruebas previas pasan.
- El ensayo inicial detectó almacenamiento JSONB como string cuando se
  interpolaba JSON.stringify; la rama ahora usa jsonb_build_object con campos
  tipados para consentimiento y comprobación real de objeto. No reescribe
  metadatos legacy; se preserva compatibilidad para checkouts sin consentimiento.

CI reutiliza la regresión existente de #168 con WebKit por defecto.
No se desplegó ni se activó el flag. No se consultaron pedidos reales. El
cliente aún necesita un canal humano de aviso de READY y que se pacten el
horario comercial, reglas de feriados, duración y registro de efectivo.
Conservar apagado hasta validación operativa y autorización expresa.
