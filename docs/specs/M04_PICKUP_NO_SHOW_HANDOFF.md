# M04 — Retiro no atendido: seguimiento y liberación
Candidato, sin publicación. En el piloto PHONE una prenda puede ser única: confirmar reserva quita su vencimiento automático. No se inventa horario, plazo de apartados, política de reprogramación ni autorización de la encargada.

## Requisitos
- En Pedidos telefónicos, al elegir ubicación, mostrar una bandeja de retiros administrados listos, con efectivo pendiente, separada de los últimos 20 pedidos. Sólo si la sesión tiene orders.create, orders.read y payments.read en la ubicación. No incluye datos personales, referencias de pago, pedidos WEB, pagos confirmados o cancelaciones. Orden por actualización de retiro más antigua; máximo 50, indicar cantidad total. No significa que el cliente esté atrasado ni aplica vencimiento automático. La búsqueda de SKU no filtra esta bandeja.
- En recibo READY/PENDING, indicar que sigue apartada; revisar acuerdo con cliente y escalar a quien tiene permiso. Sólo el servidor habilita cancelación por responsable y motivo. Si pagó, la vía de cancelación rápida no procede.
- Reutilizar transición administrada transaccional. Cancelación antes de efectivo: orden/entrega/checkout/pago CANCELLED, cantidad física intacta, activo reservado liberado, una auditoría, sin SALE ni reembolso. Reintento devuelve mismo resultado. Carrera efectivo/cancelación: no pueden ganar ambas; si gana efectivo, reserva sigue activa y no hay SALE antes de retiro; si gana cancelación, ningún PAID.
- Establecer roles y regla comercial de retiro con la encargada antes del piloto real. Una prenda DEMO no representa inventario real.

## Aceptación
PostgreSQL desechable + Control Center HTTP y navegador HTTPS: una unidad L30, preparar y dejar lista, WEB bloqueado, cajero ve alerta sin permiso de cancelar, supervisor cancela con motivo y confirmación, reintento idempotente, WEB reserva de nuevo. Bandeja no muestra pagado/cancelado ni otra ubicación y no filtra por consulta de producto. Prueba de carrera adversa después de las comprobaciones de caja. Sin cambio de esquema ni política real.

## Evidencia local — 24 dic. 2026 UTC
PostgreSQL 18.7 y Bun 1.5.0, base nueva DEMO loopback. 200 comprobaciones PHONE/caja/inasistencia, 386 regresiones funcionales (órdenes, checkout, fulfillment, posventa, RBAC y Control Center), 26 estáticas: 612 en total. Chromium HTTPS verificó bandeja, recibo de cajero sin acción, cancelación por administrador y recarga a 320/390/1280 px. El responsable acotado también canceló desde el formulario HTTP real; doble envío dejó una auditoría y una transición de pago. WEB volvió a reservar la misma prenda sin SALE. Un intento tardío de efectivo fue rechazado. La concurrencia entre efectivo y cancelación permitió sólo una acción sin saldo contradictorio ni salida física. El recibo pagado no ofrece cancelación rápida. No se creó ningún reembolso por inasistencia.

CI WebKit exacto pendiente; iPhone físico, logística, roles reales y respaldo siguen pendientes. El API anterior ignora la bandeja y el flujo administrado: no considerar segura una reversión de versión cuando ya se utilicen registros reales. 
