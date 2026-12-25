# MR עדולם — revisión acumulada de la prueba física iPhone
**NO PUBLICADO.** Base P1 main 167087a61c996580de0fbc2a59f6db03728f5d2e. El propietario probó tienda, favoritos, carrito, pedidos y solicitud de cancelación. No consultar/modificar los pedidos reales de prueba, no crear nuevos cobros ni pedidos.

| Hallazgo | Candidato | Criterio |
|---|---|---|
| Mis pedidos sólo mostraba datos técnicos | #169 | Ficha con foto actual cuando existe, detalle histórico nombre/variante/cantidad/importe, modalidad/sede, datos privados no expuestos. |
| Cancelación fácil de confundir | #169 | Recibida/pausa vs cancelada; retirar es secundario y explícitamente deja el pedido activo. |
| Dirección imprecisa | #170 | Modalidad clara, edición conserva datos, recotización y confirmación explícita antes del pedido; retiro sin domicilio. Corrección posterior queda como diseño de solicitud autenticada/revisión predespacho, no cambio automático. |
| Existencia retenida indefinidamente | #168 | Plazo opt-in desde READY, sólo retiro WEB efectivo impago elegible; expiración atomizada, sin registro de venta/reembolso; no retroactividad a pedidos históricos. |
| Más unidades sin existencias | #171 V2 | CTA directo; cantidad total libre 1–1000 y variante, contacto/consentimiento; solicitud estructurada que llega a Control Center, sin inventar precio/plazo ni producir pedidos, cobros o reservas. ACK dedicado contra API anterior. |

La integración muestra el plazo sólo si proviene del GET autenticado y coincide modalidad verificada. El teléfono no infiere vencimiento por reloj; DUE no significa cancelado; PAID no vence automáticamente; EXPIRED sólo muestra cierre confirmado. Flag ENABLE_WEB_PICKUP_HOLD_EXPIRY ausente/desactivado por defecto; antes de activarlo acordar plazo, ubicación, condiciones de horario y comunicación antes de checkout, registro inmediato de efectivo y procedimiento de despacho. No inventar SLA.

Pruebas locales PostgreSQL 18.7/Bun1.5: checkout fault/domicilio, recuperación, galería, fichas/carrito y cancelación con Chromium; 67 checks de vencimiento, stock/caja intactos salvo efectos DEMO legítimos. Smoke y diseño storefront aprobados. Solicitud de cantidades revisada en ACK exacto, regresión conjunta y CI pendiente del SHA final. Mantener P2 fuera de esta publicación futura; todo requiere autorización posterior.
