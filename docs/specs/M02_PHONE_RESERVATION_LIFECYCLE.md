# M02 — Gestión de reserva telefónica sin cobrar

## Alcance
Desde el recibo administrativo, confirmar que el cliente aceptó la reserva (no cobro) o cancelarla si no se concretó. Sólo para pedidos PHONE registrados por staff, sin checkout, pago ni fulfillment asociado. No gestionar una entrega ni modificar roles reales. El estado CONFIRMED mantiene la reserva sin vencimiento según M02 existente; debe quedar explícito para la encargada. Cancelar requiere motivo. No admitir el cierre de venta desde esta pantalla.

## Acceptance
- GET autenticado, permiso orders.read en ubicación; no entregar token público. Acciones disponibles según permisos de ubicación (orders.confirm, orders.cancel). El cajero sin permiso de cancelación no ve ni puede ejecutar ese control.
- PATCH autenticado, CSRF, confirmación explícita, transacción con bloqueo de Order y verificación de ausencia de checkout/pagos/fulfillment. Confirmar sólo PENDING_CONFIRMATION con reserva vigente; si expiró, rechazar y liberar una sola vez. Cancelar PENDING_CONFIRMATION o CONFIRMED, libera una vez. Repetición del mismo destino responde estado actual sin duplicar auditoría. No cambia precios históricos, cantidades físicas ni crea SALE/pago/entrega.
- Pantalla muestra estado, reserva y datos del contacto autorizado. Si existe gestión de entrega/pago, no ofrecer acciones rápidas; derivar al flujo correspondiente.
- Probar cajero por ubicación, administrador que cancela, stock compartido, expiración, doble petición, restricciones de canal y flujo relacionado, navegador móvil. Usar HTTPS local para los cookies Secure: WebKit CI anterior no conservó sesión sobre HTTP. No debilitar cookies ni convertir la comprobación visual en mock.

## Evidencia 2026-12-23
El head anterior bedfe671 tuvo 24/25 flujos PR aprobados; la regresión aislada falló en WebKit durante la sesión del Control Center (no encontró el enlace después de login HTTP). La hipótesis del cookie Secure sobre HTTP se aborda con un relay HTTPS únicamente local con certificado efímero, sin cambios en los cookies productivos. Chromium comprobó cookie Secure/HttpOnly y recorrido completo. WebKit queda pendiente de CI: la computadora de prueba carece de GTK 4 y Graphene.

PostgreSQL 18.7/Bun 1.5.0: 70 comprobaciones PHONE/Control Center, incluidas expiración antes del worker, confirmación y cancelación concurrentes, doble auditoría (una por transición), ubicación ajena, checkout vinculado, ruta pública con reserva vencida y un pedido L35 DEMO confirmado en Chromium (320/390/1280). Regresión adicional: pedidos 41, checkout 112, fulfillment 63, devoluciones 51, RBAC 13 y Control Center 97: **447 comprobaciones locales en total**. La cantidad física se mantiene, no hay cobro, factura ni salida SALE en la nueva gestión. No se modificaron Railway ni clientes, productos o inventario reales.
