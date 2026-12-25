# MR עדולם — M02/M03/M04 · Plazo de retiro WEB sin cobro

**Estado: candidato aislado, DESHABILITADO por defecto; no es una política comercial ni autoriza activar producción.** Base main `167087a61c996580de0fbc2a59f6db03728f5d2e`. No se modificaron existencias ni pedidos reales.

## Hallazgo

El vencimiento R0/R7 de una reserva provisional sólo opera en PENDING_CONFIRMATION. Al confirmar el checkout, se elimina expires_at. El no-show de PHONE existente sólo clasifica la bandeja de pedidos listos; no declara atraso, ni vence automáticamente. Por tanto, un retiro WEB efectivo pendiente ya READY puede reservar indefinidamente una de las últimas piezas.

## Especificación

La instalación añade una tabla de plazos `web_pickup_holds` y no agrega plazos a pedidos antiguos. Un plazo se sella bajo la misma transacción que llega a READY/READY, únicamente si la tienda habilitó la política y el snapshot exacto de R7 confirma retiro WEB, CASH/OFFLINE, pago PENDING, HNL exactos, checkout COMPLETED, flete cero, sin historial/evidencia de cobro, sin entrega/SALE/devolución física, reserva única por línea íntegra. La preparación CONFIRMED/PROCESSING, aunque tarde, no inicia reloj. Una tienda sin política, otro canal o método y registros antiguos no se enrolan.

La configuración opera por ubicación, con `ENABLE_WEB_PICKUP_HOLD_EXPIRY=true` y `WEB_PICKUP_HOLD_MINUTES_BY_LOCATION` como objeto JSON de ids de ubicación y número entero positivo de minutos. Faltante, vacío, malformado, valores fuera del límite técnico (525600 minutos) o flag false deshabilitan. No se propone un plazo comercial por defecto. El valor 60 usado exclusivamente en fixture DEMO **no es recomendación**. Cada nuevo plazo conserva su duración y fecha límite selladas, aunque cambie la configuración; retirar una ubicación/flag desactiva ejecución y nueva inscripción, no reescribe el plazo. Para reactivar políticas pausadas, revisar manualmente todos los plazos existentes y avisos antes de habilitar: no utilizar la reactivación como cancelación masiva.

La fecha es del reloj PostgreSQL, no del teléfono. Se comprueba desde worker programado cada minuto en la API habilitada, antes de nuevas reservas y en la consulta autenticada por token del pedido; el endpoint de mantenimiento de reservas también informa resultado del sweep. El worker limita lotes, usa locks de orden y SKIP LOCKED, audita cada cierre. Un atraso en la ejecución no equivale a liberación confirmada; consultar estado real. Con múltiples instancias, los locks y las condiciones del snapshot hacen la transición única. Otras operaciones que compiten por orden (cobro R5, pago genérico, entrega y cancelación R6) utilizan el mismo orden de locks. Si la consulta de cobro detecta plazo vencido sin evidencia, hace la transición de vencimiento y rechaza el cobro. Si existen anomalías o revisión activa, conserva la reserva y deriva a conciliación, no adivina.

El vencimiento cancela orden, checkout, pago pendiente y fulfillment en una única transacción, y libera las reservas existentes con estado EXPIRED sin cambiar la cantidad física, sin SALE, sin crear caso de devolución física/restock, sin ingreso ni salida de dinero. Conserva el historial original, un evento de seguimiento y auditoría con razón `web_pickup_hold_expired`. Un cobro R5 válido antes del plazo impide el vencimiento incluso si la persona tarda en retirar. Un pedido vencido nunca se reabre ni se entrega por su referencia anterior; el cliente puede iniciar una **nueva compra** sólo si queda disponibilidad. No se crea una compra automática.

## Lectura pública y operación interna

GET /v1/orders/:id con el token válido expone `pickupHold` o null. Campo: `readyAt`, `deadlineAt`, `durationMinutes`, `state`, `expiryEnabled`. Estados: HOLD (vigente sin cobro registrado), DUE (fecha vencida, resultado por verificar; no declarar liberación), REVIEW (pausa/conciliación), PAUSED (política desactivada), EXPIRED (cierre confirmado), PAID, INACTIVE. Cliente debe actualizar los estados autoritativos y mostrar hora Honduras; nunca inferir cobro ni disponibilidad a partir del plazo. UI de historial tiene tarea independiente y debe preservar este contrato; no se sustituye en esta rama.

Control Center → Cobros de retiro web → Consultar plazos de retiro: alcance por ubicación, permiso orders.read/payments.read; lista actual max 100, campo de política y estados, consulta sin mutaciones. La vista de caja indica fecha límite y oculta el registro si DUE; el servidor revalida aun si la pantalla quedó abierta. Endpoint staff /v1/internal/pickup-holds no expone tokens ni datos personales.

## Puertas de ACTIVACIÓN (pendientes; flag falso)

1. Dueño/encargada deben definir el plazo real de cada ubicación, calendario y horarios de apertura y reglas para feriados, retrasos/reprogramación. Este candidato cuenta minutos transcurridos, NO contempla horarios ni promete una fecha comercial por sí mismo.
2. Mostrar el plazo/condiciones antes de confirmar el pedido y el límite exacto cuando esté listo; comprobar si el canal de aviso está autorizado y disponible. No enviar correo/WhatsApp ni prometer avisos o recordatorios externos que no estén configurados. Si no puede garantizarse que el cliente sepa cuándo empieza la reserva, no habilitar.
3. Caja: verificar el pedido vigente al momento de recibir efectivo y registrar inmediatamente el cobro físico exacto **antes** del vencimiento. No recibir ni entregar contra una orden vencida. El sistema no puede detectar efectivo real no registrado; si existe discrepancia o pago físico cerca del límite, evitar doble cobro/entrega y conciliar con responsable. Si el procedimiento no asegura la transición antes del límite, diseñar un check-in/pausa humana autorizada y aprobar su resolución antes de activar. No inventar evidencia ni cerrar pedido pagado.
4. Versiones API y Control Center/storefront deben desplegarse coherentemente y validar copia recuperable. La versión anterior entiende los estados terminales, pero no aplica plazo previo al cobro en órdenes ya selladas ni muestra el nuevo campo. No operar mezcla de versiones con política activa; si hay incidente apagar flag y recuperar hacia adelante. No eliminar tabla/historia ni reactivar órdenes canceladas; revisar los plazos pausados antes de reactivar.
5. Los pedidos reales existentes no se han tocado. Los que el propietario esté gestionando siguen bajo las reglas anteriores y su decisión humana.

## Pruebas DEMO

PostgreSQL local 19.0, Bun 1.5.0, API y panel HTTP reales, base desechable 55866/37911. CI usa PostgreSQL 18/55678 y 37891. El fixture sólo permite pares locales conocidos/DB ficticia y rechaza configuración Railway; fake clock mediante desplazamiento de campos ready_at/deadline_at exclusivamente en DB DEMO, sin alterar los relojes del teléfono/servidor ni producción.

- **67 verificaciones**: dos fases retrasadas no vencen, reloj iniciado al llegar a READY, política por tienda, token incorrecto no ejecuta, carreras sweep/sweep/consulta, cobro después del plazo rechazado, pago antes del plazo conserva reserva y entrega legítima, revisión activa pausa, retiro de solicitud deja revalidar plazo, evidencia anómala y reserva dañada mantienen reserva sin salida, transferencia y otra tienda excluidas, nueva compra exacta tras liberar pieza, historial terminal único y caja sin ingreso por expiración. Panel interno muestra límite y cierre.
- **14** verificaciones flag desactivado, **14** configuración inválida: no plazo, no expiración, no modificación.
- CI con PostgreSQL 18 añadida a mr-isolated-review; resultado pendiente de verificarse.

Ni la fecha DEMO ni el resultado técnico constituyen política, SLA, pago, entrega o compra real. 
