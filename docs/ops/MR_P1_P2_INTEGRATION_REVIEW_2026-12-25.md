# MR עדולם — integración P1/P2, revisión acumulada (2026-12-25 UTC)

**No es un despliegue.** Base de producción P0 `71b2d9b27ed7ceb5fceeeeeb90605c629c0daf70`.
Rama de integración deliberadamente separada; no modificar main/Railway ni datos, pagos o inventario reales. Los PR individuales siguen abiertos para revisión y permiten publicar por módulo.

| Área | PR | Criterio |
| --- | --- | --- |
| P1 M01 ficha/carrito | #160 | Tallas/color visibles, acciones agregar y comprar ahora, foto/descripcion pública explícita, quitar, exactitud de variante y total, compra rápida separada. |
| P1 M02 inventario | #163 | Catálogo usa misma ubicación reservable que pedidos WEB, no agrega existencias de almacenes u otras sedes. |
| P1 M04 logística | #158 | Tarifas con datos válidos, filtros de sede antes de límite, rechazo transaccional de intentos inválidos. |
| P1 M03/M09 | #162 | Cancelación de retiro pagado: revisión y registro humano separado de devolución de efectivo ya realizada, reserva retenida hasta conciliación. Flag **ENABLE_PAID_PICKUP_CANCELLATION=false** por defecto. |
| P1 Accesos | #161 | Revocación de enlaces tras cambio de identidad/estado; carrera, permisos y sesiones verificados en DEMO. **STAFF_RECOVERY_ENABLED=false** por defecto. |
| P2 M07 CRM | #166 | Autenticar/autorizar antes de consultar identificador; revocar verificación al cambiar destino o tipo del contacto. |
| P2 M08 | #159 | Total de compras exacto en enteros, rechaza desbordamiento y no escribe registros inválidos. |
| P2 inteligencia de producto | #164 | No mezcla moneda de costo y venta; margen excluye líneas sin evidencia de costo comparable. |

## Resolución acumulada
Conservar simultáneamente consulta de catálogo con `publicDescription` y alcance de inventario por ubicación; mantener formularios/seguridad de publicación, recuperación y caja. CI compartida conserva pasos de producto y cancelación pagada. Mitigación de QA: relay HTTPS local obtiene puerto efímero en lugar del fijo 37894, origen explícito validado como loopback; colisión transitoria observada en revisión M08. Cambio de prueba, no aplicación.

## Criterios pendientes para salida a operación
- CI exacta de esta combinación y nueva prueba real en iPhone del propietario sin confirmar ninguna compra real durante la prueba no transaccional.
- Originales reales: 4 productos incluyendo gorra, 5 unidades disponibles digitalmente, 11 fotos. Conteo físico, condición detallada, medidas y textos comerciales requieren confirmación local. No inventar datos.
- Verificar ubicación/horario de retiro y tarifas/plazos reales Cortés (la tienda no inventa tarifa), coordinación y permisos reales de encargada.
- Validar compra piloto con autorización de un pedido, pago, entrega y conciliación; nunca generar pedido real o devolver efectivo como parte del DEMO.
- Mantener flags apagados; recuperación real requiere correo verificado, remitente/entrega autorizados, política y controles; devolución en efectivo requiere dos operadores reales y procedimiento aprobado, sin downgrade tras activar.
- Respaldar y verificar recuperación según cambios de esquema antes de una publicación aprobada. Despliegue controlado API -> Control Center/tienda; verificación pública y de datos, sin alterar entorno secundario. No habilitar automáticamente funciones por pasar CI.

## Estado
Pruebas locales en PostgreSQL desechable y CI se registran para el SHA combinado. No implica cierre de P1 o P2 en operación: validación comercial y autorización siguen siendo requisitos.

### Segunda revisión acumulada
La primera combinación de #158–#164 pasó 26/26 PR y 1/1 push en SHA b6dcbb2aa129fc53a9fd2599c5818af757f0c803. Esta extensión agrega únicamente P2 M07 #166; repetir CI exacta para todo el árbol antes de publicar. Se preserva el expediente anterior como evidencia histórica no publicada.
