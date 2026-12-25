# M02 — Registrar un pedido telefónico en Control Center

## Piloto
La encargada históricamente recibe pedidos por llamada. Una venta telefónica debe reservar el mismo inventario que WEB, no generar un asiento de venta ni cobrar automáticamente. Este piloto admite una sola variante exacta por pedido, con cantidad 1–99 y moneda HNL; no promete domicilio, retiro, pago ni facturación. No asumir los permisos ni la ubicación de la encargada real.

## Criterios
- Usuario individual con orders.create y orders.read para la ubicación activa; sin credenciales de servicio. No mostrar variantes/stock de otras ubicaciones. CSRF obligatorio al reservar.
- Buscar por nombre/SKU, elegir ubicación explícita, variante y cantidad. Revisar nombre/teléfono, precio unitario, subtotal y aviso de reserva antes de confirmar; la lectura no crea un pedido.
- El API vuelve a comprobar precio, moneda y disponibilidad en la transacción existente de M02, reserva exactamente la cantidad y registra el actor en historial/auditoría. Si precio cambió, no reservar; WEB y PHONE compiten por la misma fila de inventario.
- Idempotencia por usuario y UUID: reintentar la misma confirmación no crea otro pedido; no reutilizar clave con datos diferentes. El prefijo reservado no está disponible en el endpoint público. Ante respuesta incierta, conservar los mismos datos y clave; comprobar antes de iniciar otro pedido.
- Mostrar número, estado pendiente y plazo de reserva vigente sin afirmar cobro, factura, despacho ni venta realizada. No mostrar token público ni enviarlo a terceros.
- Pruebas con dos ubicaciones, cajero acotado, stock ficticio, precio cambiado, doble envío, permiso/CSRF, colisión WEB, cancelación y liberación. No usar producción. La UI real de la encargada y política operativa deben validarse antes de publicación.

## Evidencia local, 2026-12-23
PostgreSQL 18.7 y Bun 1.5.0, base nueva local mr_retiro_demo: 39 comprobaciones de la pantalla real/API (incluye navegación Chromium a 320, 390 y 1280 px sin desbordamiento y recibo recargable), más 377 de regresión: pedidos 41, checkout 112, fulfillment 63, devoluciones 51, RBAC 13 y Control Center 97. Total 416. Dos ubicaciones ficticias, tres roles y precios L30/L35 DEMO. El doble envío simultáneo creó un único pedido y con la última pieza PHONE reservada WEB obtuvo 409; al cancelar, WEB pudo reservar. El precio alterado fue rechazado sin reserva. No se registró pago ni salida SALE. Ejecución reproducible mediante scripts/qa/run-review-regression.sh (agregado el paso después de probar localmente); CI utiliza WebKit para el navegador del nuevo flujo. No se certifica dispositivo iPhone real ni permisos de la encargada ni operación comercial completa. El canal PHONE histórico del endpoint público conserva compatibilidad; la ruta administrativa nueva exige sesión humana y clave propia. No es una autorización de publicación.
