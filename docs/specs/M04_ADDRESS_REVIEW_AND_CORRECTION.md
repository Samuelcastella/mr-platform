# M04 / P1 — Revisar destino antes de confirmar y gestionar correcciones

**Estado:** revisión de dirección antes de ordenar publicada anteriormente; candidato posterior al pedido de solicitud/pausa/revisión, no habilitado. Aplicación del nuevo destino pendiente de política y confirmación operativa.
**Base de auditoría:** main `167087a61c996580de0fbc2a59f6db03728f5d2e`. No datos, pedidos, pagos, fotografías, direcciones ni despliegues reales modificados.

## Hallazgos LOM

- **M04-ADR-01:** en checkout existían modalidades y campos de dirección; revisión mostraba departamento/municipio/dirección en párrafos sin control explícito para regresar y corregir, sin confirmación diferenciada de modalidad y destino. Volver al checkout recreaba los campos vacíos. Evidencia: `web/storefront/index.html` checkoutView/reviewView/reviewOrder. Impacto alto: error de destino antes de la reserva; confianza alta (código y prueba reproducible).
- **M04-ADR-02:** `.field{display:flex}` podía sobreescribir el estado HTML hidden en los grupos de dirección y transferencia. Cambiar retiro limpia datos residuales, pero los campos deben ocultarse y deshabilitarse también. Evidencia: CSS y deliveryFields. Impacto medio; confianza alta sobre regla CSS, prueba de navegador en CI.
- **M04-ADR-03:** fulfillment crea un snapshot de destino. Los estados de despacho y cancelación ya están protegidos, pero no existe una solicitud específica, autenticada y gobernada para corregir domicilio confirmado. No debe sustituirse el destino en producción mediante edición directa. Evidencia: `services/catalog-api/fulfillment.ts` y contratos M04/M03.

## Implementación candidata (antes de ordenar)

1. Selección explícita de modalidad. Retiro: no requiere dirección; campos ocultos/deshabilitados y valores residuales eliminados. Entrega a domicilio: departamento, municipio, dirección obligatorios; referencia descriptiva opcional. Longitudes compatibles con servidor: 120 municipio, 500 dirección/referencia. No se inventa ni valida geográficamente la dirección.
2. La revisión presenta modalidad, departamento, municipio, dirección y referencia con etiquetas independientes. El retiro indica expresamente «No se enviará a domicilio». Métodos de pago separados. La persona revisa y marca la casilla de confirmación; el botón de crear pedido y la llamada de inicio quedan bloqueados hasta entonces.
3. «Editar datos y entrega» conserva los datos ya revisados en sessionStorage en la misma pestaña, sin escribir al servidor; cotización anterior descartada, nueva consulta de tarifa por departamento y nueva revisión obligatoria. La confirmación no persiste en el navegador. Texto de dirección tratado como datos y escapado.
4. La reserva, el domicilio y el pago siguen utilizando sus contratos individuales e idempotentes. Una vez iniciado un intento, no se permiten cambios locales de dirección que alterarían su fingerprint. Se reanuda el mismo pedido; si cambió tarifa o ETA, se muestra el total actualizado y los datos previamente revisados, sin cambiar el destino automáticamente. El flujo explícito de aceptación de total actualizado permanece separado.
5. No se cambian tarifas de operación, ubicación de retiro, dirección comercial, políticas de entrega ni inventario.

### Criterios de aceptación

- Con dirección DEMO inicial, revisar, editar y regresar con todos los datos preservados; actualización de dirección/referencia se refleja de forma exacta y escapada en revisión, y el payload final solo lleva los datos corregidos. No hay POST de orden al editar ni sin revisión marcada.
- Cambio de domicilio a retiro oculta/deshabilita y borra los campos; resumen inequívoco, snapshot de retiro sin dirección. No se inventa ubicación de tienda ni horario.
- Volver/recargar antes de confirmar requiere nueva aceptación. Dirección obligatoria y límites válidos; cotización ausente/error bloquea entrega a domicilio. El formulario no considera suficiente que el cliente simplemente escriba algo si falta otro campo obligatorio.
- Reanudar un intento anterior conserva su fingerprint, idempotencia y destino. Diferencia de tarifa exige reconfirmación de total; pago no se inicia automáticamente.

## Diseño objetivo posterior a la creación del pedido (aplicación del destino no implementada ni autorizada)

### Flujo recomendado: solicitar revisión, no cambiar automáticamente

1. Cliente identificado por token público de **ese** pedido solicita corregir un destino de entrega a domicilio. El token se verifica contra pedido, fulfillment vinculado, modalidad y estado. Retiro no puede convertirse en envío mediante esta solicitud; hacerlo requeriría revisión comercial separada.
2. La nueva dirección se guarda en una solicitud durable con identificador propio y versión/revisión del destino histórico. No sobrescribir el snapshot original; estados propuestos `REQUESTED`, `REVIEWING`, `NEEDS_CUSTOMER_RECONFIRMATION`, `APPLIED`, `REJECTED`, `WITHDRAWN`, `CLOSED`. Validar campos como en fulfillment inicial y rechazar duplicados mediante clave idempotente; una sola revisión activa por pedido. La vista pública sólo muestra al titular los datos de su solicitud; no enumeración de destinos u otros pedidos.
3. Sólo pedidos con entrega a domicilio **antes del despacho** y aún operables (fulfillment PENDING/PREPARING/READY, order no terminal). Adquirir locks Order → Fulfillment, el mismo orden de bloqueo de checkout/cancelación. Una solicitud activa debe pausar despacho y entrega de ese pedido hasta resolución operativa, incluyendo rutas genéricas, intentos y cualquier integración courier. No despachar a la dirección antigua mientras se determina la nueva. Estados terminales, reserva expirada, entrega o despacho previo: no reapertura automática; indicar revisión de atención al cliente sin prometer desvío. Carrera solicitud/despacho: sólo una operación válida gana; si despacho gana, negar modificación.
4. Supervisor autorizado de la **misma ubicación** revisa la solicitud, calcula de nuevo la cotización server-side y verifica municipio/destino conforme al proceso real. No otorgar permisos nuevos a toda la organización: definir permiso granular de revisión y resolución, CSRF, sesión individual, ubicación; denegar otros roles/sucursales; auditar actor, identificador, transición y motivo sin replicar dirección o token en logs ni listados generales.
5. Si cambia departamento, proveedor, tipo, ETA, moneda, tarifa o total económico, mantener destino histórico y pausa. Mostrar propuesta/importe al cliente; reconfirmación explícita y revisión financiera separada cuando exista checkout/pago. No cambiar un pedido pagado, generar cargo, reembolso, descuento ni nueva cotización comercial sin autorización adicional. La reconfirmación y eventual aplicación deben ser atómicas y verificar la versión vigente de cotización y estado, no datos del cliente.
6. Si la operación aprueba una política de corrección con cotización exactamente igual y destino revisado por el titular, definir transacción atómica de resolución que actualice sólo el snapshot de fulfillment y registre versión histórica, sin tocar stock/pago/importe ni inventar tarifas. Cerrar solicitud/retirar pausa sólo después de registrar resultado. Rechazo o retiro de solicitud no debe revelar información a terceros ni convertir automáticamente el pedido en entregado.
7. Integrar con cancelación y devoluciones para impedir revisiones contradictorias o despachos durante una revisión; determinar precedencia al cerrar la orden. No enviar enlaces de terceros, geocodificar ni contactar transportistas sin autorización. Acordar retención de dirección original/solicitud y acceso mínimo antes de producción.

### Pruebas DEMO requeridas antes de implementar/publicar postorden

- Token de otro pedido, anónimo, rol/sucursal ajena, CSRF, duplicados y claves conflictivas.
- Corrección legítima antes de despacho; reconsulta de tarifa; precio y pago intactos; aprobación operativa con trazabilidad.
- Carrera despacho/solicitud; resubmisión; expiración/cancelación concurrente; estado terminal/no-show; propiedad incorrecta y transición directa.
- Cotización inexistente, diferencia de precio/ETA/servicio, pago ya registrado, reconfirmación caduca: no cambiar destino ni importe.
- Rechazo/retiro seguro, historial mínimo, escape de caracteres, accesibilidad en iPhone. Sin uso de PII real. Validación real posterior sólo con pedido controlado autorizado.

## Candidato posterior al pedido: solicitud y pausa, sin aplicación de destino

**Estado:** código candidato / pruebas DEMO; no publicado ni habilitado. `ENABLE_WEB_ADDRESS_REVIEW=true` habilita nuevas solicitudes; por defecto está apagado. El bloqueo de una solicitud ya persistida no depende de la bandera. Antes de habilitar, desplegar todos los componentes y evitar volver a APIs antiguas que desconozcan la pausa.

- Cliente: token del pedido WEB exacto, entrega LOCAL_DELIVERY/COURIER, estados CONFIRMED/PENDING, PROCESSING/PREPARING o READY/READY; una solicitud activa por orden. Dirección original, cotización y propuesta son snapshots durables; versión e historial append-only; las claves rechazadas por conflicto no pueden reabrir una revisión tras su cierre.
- Orden de bloqueos Order → Fulfillment; mientras exista revisión activa se rechazan cambios de estado, despacho, entrega y solicitud contradictoria de cancelación. El formulario de cancelación sigue separado. Retirar la solicitud exige que el titular confirme que puede recibir en dirección original; rechazar exige verificación de esa dirección con el titular por un operador autorizado. Ningún contacto se envía automáticamente.
- Cola de ubicación, permiso granular `fulfillment.address_review` más `orders.read` y `fulfillment.read`, sesión individual + CSRF. Solo roles administrativos/gerenciales preexistentes obtienen el nuevo permiso con sus alcances actuales; no se modifica su alcance. Cola sin direcciones y sin PII; detalle por ID autorizado. Auditoría y eventos de estado no replican dirección ni token.
- Revisión recalcula la tarifa, moneda, proveedor, plazo y servicio vigente del departamento. Si falta o difiere, marca NEEDS_CUSTOMER_RECONFIRMATION, conserva pausa y destino. Si coincide, REVIEWING, sin afirmar validación del domicilio. No hay ruta de aplicación de dirección; incluso una cotización idéntica necesita política comercial y confirmación explícita futura. No se actualizan destino, inventario, pago, total ni envío. No se llama proveedor externo.
- Pendiente antes de activar: retención y acceso a direcciones, aceptación de reglas, flujo de propuesta/reconfirmación y aplicación transaccional exacta para las correcciones que sí se autorizan. Si el cliente realmente no puede recibir en dirección original, no debe retirarse/rechazarse la solicitud para forzar el despacho; mantener pausa y negociar resolución autorizada.

### Evidencia local DEMO

- Bun 1.5.0, PostgreSQL 18.7 aislado TCP 127.0.0.1; ejecución independiente con nueva base para cada caso; navegador Chromium móvil 320/390/1280.
- `scripts/qa/address-review-local.ts`: contrato/token ajeno y propio, retiro excluido, conflicto de cancelación en ambas direcciones, idempotencia concurrente, clave conflictiva no reabre después de cierre, ubicación y rol/CSRF, cola sin datos de dirección, revisión de precio igual/cambiado, carrera con despacho, rechazo tras verificación explícita del destino original, historial y conciliación sin cambio de pago/precio/stock. OK.
- `scripts/qa/address-review-browser.cjs`: entrada desde Mis pedidos, dirección registrada, formulario, envío por proxy, pérdida de respuesta tras commit, recarga, escape de texto, retiro explícito, sin dirección en localStorage, sin desbordamiento. OK. La prueba detectó y se corrigió el bloqueo HTTP 405 del proxy durante desarrollo.
- Bandera desactivada: nuevas solicitudes no permitidas y transición normal posible. OK.
- Regresión `scripts/qa/cancellation-review-local.ts`: solicitud, retiro, permisos, carrera, conciliación y navegación móvil: OK.
- CI configurado para repetir en PostgreSQL 18 + WebKit; pendiente de ejecución en GitHub. iPhone físico y política comercial pendientes.
