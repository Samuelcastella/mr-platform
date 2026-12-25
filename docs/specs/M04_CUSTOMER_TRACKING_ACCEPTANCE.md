# M04 · Seguimiento de cliente (candidato)
Complementa M04_FULFILLMENT_LOGISTICS_V1. No cambia la política de cobro ni el esquema.
- Al confirmar, explicar que pedido recibido no significa listo para retirar; no presentar ETA de 0 días como promesa.
- En Mis pedidos, traducir estados autoritativos de orden, entrega y cobro; el progreso físico se basa en Fulfillment, no en el estado del pago.
- Para retiro, progreso PENDING → PREPARING → READY → DELIVERED; pedido cancelado prevalece sobre una entrega pendiente/obsoleta. Estado desconocido o consulta incompleta jamás autoriza salir a retirar.
- Mostrar cuándo se verificó el estado y una advertencia al perder conexión. Actualizar al entrar y bajo demanda; no disparar consultas desde el render repetido.
- Mantener cobro independiente: entrega completada no significa pago recibido, y el pago recibido no significa listo. Nunca inventar dirección, horario ni fecha de entrega.
- No registrar tokens, ni incluirlos en HTML. Escapar valores de API; consultar con tokens existentes; no crear pedidos.
- Pruebas: estados y fallos parciales, cancelación, caso de retiro listo y retirado, solicitud repetida no genera bucle, pago pendiente/recibido independiente. Ejecutar en ambiente ficticio local.
