# MR עדולם — Conciliación de PR #156 y #157
P0 · 2026-12-25 UTC · candidato para producción tras respaldo y CI.
Bases: main d0fe92c, #156 10001b3a, #157 b530e4d9. No fusionar por separado.

## Matriz de contrato
* #156 conserva la fuente de verdad: Order bajo bloqueo, presupuesto de entrega congelado, expiración, reserva exacta, recuperación de intentos y reaceptación del total. La precondición canónica es expectedAmountMinor; aceptar reviewedTotalMinor como alias de #157, validar ambos y rechazar discrepancias, canonicalizar un único hash, nunca aceptar precio del cliente.
* Retiro STORE_PICKUP descarta dirección, municipio y referencia de domicilio en API. Reintento exacto anterior con campos residuales debe devolver el registro anterior y no crear otro ni reescribirlo.
* Exponer orderTotalMinor como campo aditivo de fulfillment; la web #156 sigue consultando Order autoritativo. Cotizador orientativo en la ficha usa una secuencia independiente y no escribe mrDeliveryQuote ni afecta el carrito.
* La CI general y packageManager ya fijan Bun 1.5.0 en #156; añadir .bun-version de #157. Conservar los flujos de cobro, devolución, caja, teléfono, pausa y cierre de cancelación.
* Pruebas aisladas, sin pedidos reales. Repetir discrepancia de centavos y doble alias; reintento histórico de fulfillment, cotización fuera de orden, nivel móvil, suite general. No cambiar plan Railway; respaldo real independiente y comprobado antes del despliegue.

## Evidencia local de la integración
PostgreSQL 18.7 desechable/Bun 1.5.0. Suite general completa con 644 controles explícitos (incluye 200 PHONE y smoke), devoluciones y Chromium 320/390/1280, prueba del alias válido replay canónico (un pago), discrepancia centavo y conflicto doble alias (sin pago), retiro descarta domicilio y conserva reintentos. Ensayo adicional de fulfillment con un fixture histórico de hash y dirección antiguos: HTTP 200 replay, una fila, dirección histórica sin reescribir. La ficha conserva la cotización más reciente y no altera el estado del checkout. No datos reales en pruebas de aplicación.

## Respaldo de producción separado
25 dic. 03:16 UTC: exportación lógica PostgreSQL 18.7 de solo lectura, verificación de restauración en una instancia aislada sin red (11 fotos, 4,826,328 bytes de imágenes). Archivo CMS AES-256-GCM con certificado RSA, 5,810,947 bytes; hash SHA-256 2602a22193dc22f69f1a6d28d4589b615e265f79ddb827fd6a92a200ca6e86af, relectura del objeto cifrado verificada. Guardado en bucket privado dedicado MRPrivateBackups, ruta pre-release/2026-12-25T03Z/, manifiesto JSON. La clave de recuperación se entregó al propietario por canal privado y NO está en Git. El servicio de respaldo temporal fue eliminado, los cinco servicios originales permanecen en Railway. El bucket MRImages no contenía objetos. No se restauró producción ni se realizó una compra. No se modificó el plan. El respaldo lógico no incluye globales de clúster ni configuraciones externas.
