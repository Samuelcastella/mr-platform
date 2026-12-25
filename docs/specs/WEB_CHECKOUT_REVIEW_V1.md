# MR עדולם · Revisión de entrega y total (M02, M03 y M04)
Propuesta de reparación · 2026-12-24 · Sin migración

| Requisito | Criterio y evidencia de cierre |
|---|---|
| MR-01 · Destino vigente | La ficha permite cotizar antes del carrito. La cotización de ficha es orientativa y no modifica el checkout. Solo la última consulta del formulario actual habilita el domicilio. Una respuesta tardía, exitosa o fallida, no altera la opción elegida. Un departamento sin tarifa no permite avanzar. |
| MR-02 · Reservas | PostgreSQL 16. Repetir orders.integration.ts con 50 compradores. Debe haber un 201 y 49 conflictos de existencias. Dos procesos de expiración liberan una sola vez. Registrar runtime exacto y tiempos de espera. |
| MR-03 · Retiro | Al abandonar domicilio, vaciar y omitir sus cuatro campos. La API descarta también los de clientes anteriores. Probar retiro limpio y con dirección residual. |
| MR-04 · Total | Mostrar productos, envío y total en HNL. Antes del pago, cotejar lo visto con la orden y entrega del servidor. Un cambio de total, flete o plazo requiere aceptación explícita. Conservar claves de reintento. Verificar con 500 + 60 y 500 + 120. |

El campo opcional reviewedTotalMinor es una precondición en centavos, nunca un precio de venta. Si no coincide bajo bloqueo de la orden, responder 409 sin registrar un pago. Clientes anteriores sin el campo conservan su contrato. La revisión actualizada corresponde a una reserva pendiente con la tarifa ya congelada. La confirmación final usa el monto del checkout. Validar con test/design.js, checkout.integration.ts y fulfillment.integration.ts. Probar también respuesta perdida, retorno a retiro y cambio de departamento en navegador.

Despliegue propuesto por revisión separada. Primero API y luego web. Para revertir, restaurar primero la web anterior y luego la API. No hay cambios de esquema ni ajustes retroactivos de direcciones ya guardadas.

## Verificación local de la propuesta

Base d0fe92c. PostgreSQL 16.16 desechable y datos ficticios. Bun 1.5.0 completó 12 rondas de orders.integration.ts antes de los cambios de aplicación y 3 + 5 después. En cada una pasaron 41 controles, incluida la contención por la última unidad. Este resultado reduce el riesgo observado con 1.2.0 y 1.2.22, sin aislar su causa raíz. Verificar la versión real del runtime en el destino antes de promover. El archivo .bun-version y packageManager documentan la versión ensayada, no cambian por sí mismos un servicio ya desplegado.

Pasaron 114 controles de checkout, 64 de fulfillment y la regresión unitaria de contra entrega. El storefront pasó npm test, con 51 controles de humo y las pruebas de comportamiento. En Chromium a 390 × 844 se comprobó cada caso con el proxy y la API locales.

| Caso | Resultado observado en el laboratorio |
|---|---|
| Respuesta de Cortés después de la de Francisco Morazán | Conservó L 120, 3–4 días y total L 620 |
| Respuesta perdida después de guardar checkout | Reintento sin segundo pago |
| Domicilio → retiro | Dirección omitida y flete cero |
| Retiro directo | L 500, con consulta previa desde la ficha sin contaminar el formulario |
| Transferencia y contra entrega (dos casos) | L 560 por pedido, pagos pendientes |
| Contra entrega con retiro y zona sin tarifa (dos casos) | Ambas combinaciones bloqueadas |
| Flete de L 60 a L 90 entre revisión y confirmación | El total pasa de L 560 a L 590. No hay petición de pago hasta la segunda aceptación |

Siete órdenes con un pago pendiente por orden. Sin dinero real, ni validación o modificación de producción. Para reproducir el cambio de flete, usar solo la base DEMO, con un artículo de L 500 y una zona de Cortés LOCAL_DELIVERY. Una vez en revisión, cambiar el flete de 6000 a 9000 centavos en la configuración de esa zona antes del primer clic. Revisar las peticiones en el navegador y conciliar las tablas orders, fulfillments, checkout_sessions y payments.
