# M09 — Solicitud de cambio sin prometer una sustitución

**Contexto:** Las piezas individuales de segunda mano pueden no tener otra talla/unidad disponible. El flujo actual admite EXCHANGE como preferencia; aprobación, recepción, inspección y cierre físico no ejecutan un reemplazo. No convertir un cambio a reembolso ni crédito sin confirmación explícita y un flujo separado.

**Criterio:** Durante la solicitud, aprobación y cierre físico de un EXCHANGE aún pendiente, cliente y Control Center muestran «Cambio solicitado · disponibilidad por confirmar» y explican que no se ha confirmado una prenda sustituta. El panel identifica la acción pendiente de coordinar disponibilidad, SKU/talla, aceptación del cliente y diferencias antes de registrar otra operación; la solicitud no reserva, cobra ni desembolsa automáticamente. Si rechazada/cancelada, se muestra cerrada sin sustitución registrada; si estado no reconocido, se pide verificación. El cierre físico no equivale a finalizar el cambio. Para REFUND se mantiene conciliación existente.

**Prueba DEMO:** Solicitud EXCHANGE de una unidad de una compra pagada, sin sustituto; aprobación/recepción/inspección, disposición cuarentena y cierre. Comprobar que cliente/panel indican disponibilidad por confirmar, no hay nuevo pedido, reserva, pago ni constancia; importe anterior L60 permanece PAID, física separada. No se establece política de reemplazo ni se toca producción.

Patrones de experiencia considerados: [Walmart](https://www.walmart.com/help/article/start-return-online/a760300a0bfb4cd4891e43f092c8bd18) distingue solicitar reembolso/reemplazo; [Temu](https://www.temu.com/return-and-refund-policy.html) distingue devolución de nueva compra. Aplicar claridad al caso hondureño sin copiar políticas.

## Evidencia local 2026-12-23
PostgreSQL 18.7 + Bun 1.5.0, DB desechable. API y Control Center reales: 41 órdenes, 112 checkout, 63 fulfillment, 51 returns, 97 panel (364 líneas ok) incluyendo 16 comprobaciones nuevas del cambio; pruebas de diseño y smoke storefront verdes. Se completó recepción e inspección en cuarentena de una pieza DEMO de un pedido de L60 ya pagado; pago histórico PAID/L60 intacto, stock 0/reservado 0, sin nuevo pedido, reserva, pago ni recibo, y API rechazó convertir el caso en recibo en efectivo. Esto no implementa la entrega del reemplazo.
