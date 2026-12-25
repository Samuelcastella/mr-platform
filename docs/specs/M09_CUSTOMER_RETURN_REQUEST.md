# M09 · Solicitud de devolución desde Mis pedidos
Estado: candidato para revisión, no política comercial publicada.
Referencias de experiencia: [Walmart](https://www.walmart.com/help/article/start-return-online/a760300a0bfb4cd4891e43f092c8bd18) y [Temu](https://www.temu.com/support/c3/support-f-50-s-201.html). Se adapta su selección por artículo y motivo, no sus tarifas, plazos ni derechos comerciales.
- El cliente con el token público de su pedido consulta artículos históricos y solicitudes; solamente puede solicitar una revisión en un pedido entregado/finalizado.
- Se selecciona la línea de compra exacta, cantidad, motivo y resolución preferida (cambio o reembolso). No se promete la aprobación, disponibilidad de sustituto, fecha ni dinero.
- La creación usa la misma transacción/ruta de dominio M09; conserva autenticación interna de aprobación, recepción, inspección y cierre. El actor de origen se registra como storefront-customer, sin fingir que el operador autorizó.
- El servidor verifica token y orden, limita motivos/nota, valida cantidades acumuladas y reutiliza idempotencia dentro del bloqueo de pedido; no consume ni repone inventario, no cambia pago.
- Respuesta pública mínima, sin notas internas, identificadores de operador, ubicación, tokens, ni decisiones de inspección.
- El cliente ve estados y referencia de solicitud, separados de resolución económica. Si se corta la conexión se reintenta la misma solicitud, no se crea otra.
- API GET y POST /v1/orders/:id/returns. GET token en consulta (contrato existente de pedidos); POST token en cuerpo, Idempotency-Key. Únicamente estas rutas públicas, no acciones internas.
- Pruebas: falta/token ajeno, pedido no entregado, línea ajena, cantidad excedida, mismo intento concurrente, solicitud visible y aprobada por ruta interna, rechazo libera cantidad, pago e inventario no mutados.
- Control Center: cola enlaza al detalle de compra, motivo y prenda; no aprueba a ciegas. Recepción completa únicamente en ubicación original, con confirmación explícita; recepción parcial queda pendiente de diseño y no se finge. Inspección exige asignar cada unidad recibida, sin valor predeterminado de reposición. El API aplica permisos y reintentos idempotentes. Cierre físico independiente del reembolso.
- Acceso del operador: listado global o filtrado por ubicaciones habilitadas para returns.read; los detalles y acciones siguen sujetos a autorización del servidor.
