# M03/M04 — entrega y cobro de retiro
Fecha: 2026-12-24. Entorno exclusivamente DEMO, PostgreSQL desechable.
## Requisitos antes del cambio
- Una entrega STORE_PICKUP no puede consumir existencias sin un pago PAID por el total histórico exacto y moneda del pedido. No aceptar COD como pago de retiro.
- Un pedido con fulfillment debe avanzar por su flujo coordinado, no por los estados genéricos de Order que consumen reserva o desincronizan entrega. Compatibilidad: órdenes históricas sin fulfillment ni checkout conservan el flujo anterior; DELIVERED → COMPLETED sigue permitido.
- El retiro no tiene despacho. La entrega a domicilio conserva pago confirmado o COD pendiente válido al despacho; no convertir COD a PAID automáticamente.
- Rechazos sin movimiento, historial de entrega ni modificación de estado. Al confirmar efectivo, el retiro se completa una sola vez.
## Aceptación
Reproducir el retiro WEB sin pago y la ruta genérica que consume inventario. Probar ambos en PostgreSQL con HTTP real; verificar pago pendiente, reserva y cantidad intactas, pago exacto, rechazo de cantidad/moneda alteradas, consumo único después de confirmar. Mantener las regresiones existentes (incluida recogida PHONE y COD).

## Evidencia reproducida (LOM MR-M04-20261224-04)
Fuente: candidato e54af95a2b12ba9519e556001c19d7410a2ef62e; PostgreSQL 18.7 / Bun 1.5.0, DEMO.
- Impacto alto, reproducible por rutas internas con autorización de entrega/estado; confianza alta en ensayo aislado, sin afirmar incidencia real en producción.
- Antes: HTTP 200 en entrega de retiro WEB impago de L30. Order COMPLETED, Fulfillment DELIVERED, Payment PENDING, cantidad 0, reserva 0, 1 SALE.
- Antes: HTTP 200 en estado directo de Order; mismo consumo y pago pendiente, pero Fulfillment READY.
- Después: ambos HTTP 409, Order y Fulfillment READY, Payment PENDING, cantidad 1, reserva 1, cero SALE.
- Despacho de retiro rechazado. El preparado y listo requieren gestión por Entregas cuando existe fulfillment. Pago PAID con L29 o moneda USD no autoriza entrega L30/HNL. Dos entregas simultáneas con pago correcto obtienen 200 y 409, entregan una sola unidad y una salida SALE.
- Checkout sin fulfillment: estado directo de consumo bloqueado con pago pendiente y permitido tras pago correcto. Las órdenes históricas sin checkout ni pago mantienen su contrato.
- Control Center autenticado oculta la entrega/avance inseguro y rechaza los formularios manipulados. La confirmación manual por API autorizada habilita entrega; aún falta un formulario específico de constancia de cobro WEB en el panel. No se inventa una pantalla existente.
- Despacho a domicilio rechaza prepago de importe erróneo y COD con importe de colección erróneo. COD legítimo sigue pendiente hasta conciliación separada. No se cubre aquí todo el cobro en entrega ni su flujo de incidencias.
- 392 comprobaciones HTTP y PostgreSQL de orders, checkout, fulfillment, returns, RBAC y Control Center; 200 PHONE con Chromium HTTPS real (320/390/1280); 52 pruebas unitarias/estáticas, 259 assertions. Ensayo específico nuevo aprobado. Se conservan comprobaciones de reembolso no pagado mediante inyección explícita de una anomalía histórica DEMO, tras demostrar que la API nueva ya no permite crearla.
- CI exacto pendiente al publicar la rama de revisión. Nuevo paso persistente Pickup payment guard and coordinated order transitions.
- No migraciones ni modificaciones de datos/servicios de producción. No fusionar sin reconciliar PR #157, respaldo de datos, revisión y autorización de despliegue.
