# Recuperación de acceso del Control Center

## Alcance inicial
Restablecer la contraseña de una cuenta de personal existente, conservando la identidad, roles y trazabilidad. No volver a ejecutar el asistente de instalación, no habilitar cuentas inactivas y no cambiar el comercio público. La emisión inicia deshabilitada; no se modifica producción con esta especificación.

## Flujo
1. Un operador autenticado y autorizado verifica la solicitud de la persona y emite recuperación solo para la dirección previamente registrada y verificada de la cuenta activa. No admite una dirección de destino aportada para el envío ni expone listados de cuentas. No incluir credenciales ni tokens en la auditoría.
2. Emitir un secreto aleatorio criptográfico de 256 bits, persistir solo su digest, caducidad de 15 minutos, cuenta y consumo; anular emisiones previas del mismo usuario. Invalidar toda emisión no consumida ante cambios de dirección verificada, fecha de verificación o estado de la cuenta, incluso si después se revierte el cambio. Entregar exclusivamente al buzón verificado mediante canal aprobado, sin copiar el secreto en chat, repositorio o registros. Usar el origen fijo del panel, nunca el encabezado Host para construir enlaces. Si no se puede garantizar entrega segura, no emitir.
3. El formulario HTTPS del panel permite elegir y confirmar una contraseña nueva. GET nunca consume el código (los clientes de correo pueden preabrir enlaces). Mantener el secreto fuera de logs y recursos de terceros; preferir fragmento y POST desde el mismo origen. Usar respuestas sin caché, política de referencia no-referrer, límite de intentos y mensajes genéricos ante código inválido, vencido o usado.
4. El POST valida origen y contraseña, y en una transacción consume el código exactamente una vez, actualiza el hash Argon2id y revoca las sesiones anteriores. La persona vuelve a iniciar sesión normalmente. Auditar la emisión y el restablecimiento sin información sensible.

## Pruebas obligatorias en entorno desechable
- Emisión solo por operador autorizado y solo para cuenta activa con correo verificado. Ninguna prueba envía correo real.
- Vencimiento, consumo único, carrera entre solicitudes, código incorrecto y comprobación de que el correo no puede cambiarse.
- Contraseñas inválidas no cambian datos; el GET no cambia datos; la contraseña anterior y las sesiones revocadas ya no funcionan.
- El usuario conserva sus permisos y sus productos. Confirmar que ninguna respuesta ni registro expone el secreto o la contraseña.
- Fijar la retención y eliminación de los registros de recuperación. No desplegar ni emitir ningún enlace hasta verificar el envío y las pruebas.

## Operación y validación antes de habilitar
- El job de emisión no se expone por HTTP. Ejecutar `bun services/catalog-api/issue-staff-recovery.ts --confirmed` desde un contexto autorizado e individual, con acceso a la base privada, solo después de verificar identidad y aprobación de entrega. Usar `STAFF_RECOVERY_EMAIL` para seleccionar la cuenta, no para reemplazar su dirección registrada. No grabar esa variable en infraestructura persistente. La API y el panel están apagados para recuperación salvo con `STAFF_RECOVERY_ENABLED=true` en ambos; `STAFF_RECOVERY_ORIGIN` debe ser el origen fijo HTTPS del panel en el job y el panel.
- La opción Resend requiere un remitente verificado `STAFF_RECOVERY_MAIL_FROM` y la credencial privada `STAFF_RECOVERY_RESEND_KEY`. Confirmar el remitente y desactivar rastreo de enlaces y aperturas antes de un envío real. Un 2xx del proveedor solo confirma aceptación, no recepción. No emitir a una cuenta real desde una prueba.
- Configurar límites de solicitudes en el ingreso además del límite por instancia de la API. Establecer una tarea de limpieza autorizada para purgar filas vencidas hace más de 24 horas. La caducidad se comprueba en cada intento y la tabla mantiene una sola fila por cuenta. No archivar códigos, hashes o contraseñas en informes.
- Ejecución local: iniciar API y Control Center en loopback con `STAFF_RECOVERY_ENABLED=true`, y configurar el origen del panel. Usar PostgreSQL local con nombre que contenga `recovery_test`. Con las variables de PostgreSQL, `API_BASE_URL`, `CONTROL_CENTER_BASE` y `ALLOW_DESTRUCTIVE_TEST_DB=true`, ejecutar `bun services/catalog-api/test/staff-recovery.integration.ts`. El destinatario y el buzón se simulan; la prueba no invoca al proveedor.


## Envío único por Gmail sin dominio propio
- Seleccionar `STAFF_RECOVERY_MAIL_PROVIDER=gmail` y fijar el remitente aprobado en `STAFF_RECOVERY_MAIL_FROM`. Gmail REST selecciona explícitamente ese buzón. El destinatario siempre proviene de la cuenta de personal verificada.
- Requiere una autorización temporal de Google con el permiso mínimo `gmail.send`, provista por un canal seguro al stdin del proceso efímero. La conexión de Gmail en el chat no proporciona ni debe revelar esa credencial al job. No guardar credenciales en variables de Railway, comandos, historial, GitHub ni registros de ejecución.
- Revisar con la persona el texto y el destinatario antes de un envío real. La integración local reemplaza Gmail por un receptor ficticio; no hay correo real hasta aprobar la activación, autorizar de forma segura al remitente y confirmar el envío.
- Referencia primaria: [Gmail messages.send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send).
