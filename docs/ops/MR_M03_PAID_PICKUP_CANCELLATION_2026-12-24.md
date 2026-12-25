# MR עדולם — P1 · M03/M09 · Cancelación preentrega de retiro WEB pagado

**Estado:** candidato DEMO, función deshabilitada por defecto; sin merge ni despliegue. Base: `71b2d9b27ed7ceb5fceeeeeb90605c629c0daf70`. No se adoptó política comercial, no se contactó a clientes, no hubo pedidos ni devoluciones reales y no se utilizó Railway de producción.

## 1. Fallo reproducido

La versión P0 conoce una solicitud de cancelación previa (`REQUESTED/REVIEWING`) y un cierre exclusivamente sin cobro (`RESOLVED_UNPAID`). Una orden de retiro WEB efectivamente cobrada por R5 (constancia de efectivo del personal), sin entrega, queda PAID/READY con reserva activa; no tiene un circuito para decidir y registrar una devolución manual sin simular la entrega. El handler antiguo respondió HTTP 200 genérico al nuevo path de autorización, **sin** crear autorización ni modificar el pedido. No considerar un HTTP 200 por sí solo prueba de una operación de caja.

## 2. Especificación y alcance

- Sólo retiro en tienda WEB, CASH / OFFLINE, HNL, sin flete, READY/READY, checkout COMPLETED, un pago PAID exacto con constancia R5, historial PAID único, referencia/evidencia original e inventario reservado íntegros. No se contempla tarjeta, transferencia, COD, pago histórico sin comprobante R5, descuentos discrepantes, pagos parciales, entrega iniciada/completada, casos de devolución física ni datos inconsistentes. Esos casos requieren investigación separada.
- El cliente solicita y el equipo inicia revisión con las reglas existentes. Una autorización de devolución es una **decisión humana específica**, no la aceptación automática de una política. Se requiere sesión humana, permisos de lectura, cancelación y confirmación manual para la ubicación, CSRF, referencia y monto HNL exacto.
- `POST /v1/internal/cancellation-reviews/:reviewId/authorize-cash`: bajo bloqueo ubicación-orden-pago-inventario, verifica estado, registra una sola autorización y NO altera pago, reserva, orden, checkout ni entrega. Sigue en REVIEWING; el cobro sigue PAID; no se ofrece al cliente retirarla después de esta autorización. El cliente recibe un mensaje de pausa, no una promesa de dinero.
- `POST /v1/internal/cancellation-reviews/:reviewId/record-cash`: otro operador humano con permisos de reembolso y cancelación por ubicación registra **efectivo realmente entregado de regreso**, no efectúa un pago. Debe aportar id de autorización, importe exacto/currency, constancia distinta, fecha Honduras no anterior a autorización/cobro, y dos confirmaciones. La aplicación no puede verificar por sí sola la entrega física del dinero; la constancia conserva declaración del operador.
- Después de verificar de nuevo todos los invariantes en una transacción, registra una sola constancia; pago REFUNDED, orden/checkout/entrega CANCELLED, revisión RESOLVED_CASH, libera reserva existente una vez. Preserva cantidad física; 0 SALE, 0 devolución física, 0 restock. No modifica el intento OFFLINE histórico, que en R5 permanece PENDING ya que el evento de caja gobierna la confirmación manual.
- Repetir el importe y la misma evidencia devuelve la constancia previa, no un segundo pago; una evidencia diferente para la misma operación entra en conflicto. El DB serializa referencias compartidas con constancias de web pickup y devoluciones físicas. Referencias originales y sus historiales no se sobrescriben.
- Caja cuenta L30 recibidos y L30 devueltos una vez con neto L0 en el DEMO. Autorización no resuelta aparece separada de devoluciones físicas pendientes. El nuevo reporte y los movimientos quedan serializados por ubicación al guardar un arqueo; la referencia de arqueo distingue el reporte nuevo.
- Mientras hay una autorización sin constancia, se mantiene la pausa y reserva y no existe vía para "desautorizar" sin comprobar si el dinero se entregó. Una anomalía o resultado desconocido requiere conciliación humana: **no devolver efectivo nuevamente**. Ninguna fecha ni referencia comercial se inventa. No registrar una entrega ficticia.

## 3. Compatibilidad, instalación y recuperación

La migración es aditiva: conserva las revisiones R7, añade dos tablas de evidencia, el estado RESOLVED_CASH y guardas de base. El estado activo sigue siendo REVIEWING para que R6/R7 bloquee la preparación/entrega. Se verificó el arranque de la API anterior sobre el esquema nuevo y el rechazo DB del retiro por parte del cliente incluso desde código anterior.

**No es seguro regresar a la versión anterior después de activar y realizar una devolución**: el reporte de caja antiguo omite la nueva constancia (se reprodujo con el binario anterior). Un trigger rechaza escrituras de arqueo de versión antigua en ubicaciones/fechas afectadas, pero no puede impedir que una consulta GET antigua muestre información incompleta. El control operativo debe evitar versiones mixtas en caja y aplicar recuperación hacia adelante, no revertir schema ni borrar evidencia.

`ENABLE_PAID_PICKUP_CANCELLATION` debe permanecer ausente/falso en cualquier eventual release de infraestructura hasta confirmar:
1. Copia recuperable actual de base/fotos y migración ensayada; todos los servicios API/Control Center/storefront coherentes, sin instancia anterior atendiendo caja.
2. Política de elegibilidad, confirmación real de encarga/administrador, procedimiento de prueba de devolución manual y custodia de referencias, dos operadores autorizados reales, atribución de roles y ubicación.
3. Procedimiento para recuperar una devolución entregada pero no registrada, investigar discrepancia sin repetir el pago y conciliar caja física/fiscal con responsable. No se prometen plazos, elegibilidad ni políticas legales.
4. Autorización específica para habilitar en producción; prueba de aceptación controlada sin dinero real antes de cualquier piloto.
5. Si aparece incidente, detener **nuevas autorizaciones** con el flag falso en versión actual; las autorizaciones existentes conservan pausa, y pueden registrarse bajo sus guardas. No volver al lector antiguo; preservar movimientos y hacer recuperación hacia adelante.

## 4. Pruebas reproducibles y resultado

Base descartable PostgreSQL 18.7/Bun 1.5.0, productos y personal DEMO. Puerto local aislado 55866/37911; CI usa 55678/37891. El fixture rechaza configuración de Railway/URL DB; el sitio de navegador se sirve en localhost y no navega a recursos externos. 

- `scripts/qa/paid-pickup-resolution-local.ts` valida importes, moneda, sesiones y CSRF, rol y ubicación, separación de actores, ausencia de constancia R5, evidencia modificada/reserva dañada, autorización repetida y conflicto, estado antes/después, pausa física, carrera autorización/retiro, constancia repetida, referencia ya usada, fecha anterior, reportes, migración de CHECK original, formularios HTTP reales y reserva nueva de exacta pieza liberada.
- `scripts/qa/paid-pickup-resolution-browser.cjs` verifica Chromium/WebKit según ambiente: cliente ve pausa previa a devolución, después estado cancelado confirmado sin referencias privadas, sin acción de retiro, recarga, 320/390/1280px.
- Análisis de versiones mixtas local opcional: extraer `git archive 71b2d9b27ed7ceb5fceeeeeb90605c629c0daf70` en `/tmp/mr-paid-baseline-XXXXXX`, indicar ruta en `MR_PAID_BASELINE_DIR`. Arranca API anterior sobre la misma DB descartable, reproduce ausencia de autorización, bloquea retiro antiguo tras autorizar y registra límite de lectura y rechazo de arqueo antiguo.
- Resultado local con base, API antigua y Chromium: **78 comprobaciones** aprobadas. Flag desactivado por defecto: **11 comprobaciones** aprobadas, pedido y reserva intactos. Regresiones R5 cobro web, R6 revisión y R7 cierre sin cobro completas aprobadas con Chromium. Se rehicieron con los puertos locales aislados; el WebKit local no estaba disponible, CI ejecuta WebKit. CI de esta rama pendiente de resultado. Esto no significa que la operación comercial real esté validada.

## 5. Reglas de evidencia

El staff ve la referencia de autorización y de constancia de devolución en su ubicación, pero el cliente sólo estados y referencia de revisión, sin exponer referencias privadas. Una respuesta HTTP sin objeto de autorización/constancia no demuestra operación registrada. No confundir esta resolución con una devolución posentrega o con una venta consumida; no crear un caso de devolución física para cerrar un pedido todavía no entregado.
