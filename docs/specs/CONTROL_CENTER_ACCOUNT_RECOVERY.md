# Recuperación de acceso del Control Center

## Alcance inicial
Restablecer la contraseña de una cuenta de personal existente, conservando la identidad, roles y trazabilidad. No volver a ejecutar el asistente de instalación, no habilitar cuentas inactivas y no cambiar el comercio público. La emisión inicia deshabilitada; no se modifica producción con esta especificación.

## Flujo
1. Un operador autenticado y autorizado verifica la solicitud de la persona y emite recuperación solo para la dirección previamente registrada y verificada de la cuenta activa. No admite una dirección de destino aportada para el envío ni expone listados de cuentas. No incluir credenciales ni tokens en la auditoría.
2. Emitir un secreto aleatorio criptográfico de 256 bits, persistir solo su digest, caducidad de 15 minutos, cuenta y consumo; anular emisiones previas del mismo usuario. Entregar exclusivamente al buzón verificado mediante canal aprobado, sin copiar el secreto en chat, repositorio o registros. Usar el origen fijo del panel, nunca el encabezado Host para construir enlaces. Si no se puede garantizar entrega segura, no emitir.
3. El formulario HTTPS del panel permite elegir y confirmar una contraseña nueva. GET nunca consume el código (los clientes de correo pueden preabrir enlaces). Mantener el secreto fuera de logs y recursos de terceros; preferir fragmento y POST desde el mismo origen. Usar respuestas sin caché, política de referencia no-referrer, límite de intentos y mensajes genéricos ante código inválido, vencido o usado.
4. El POST valida origen y contraseña, y en una transacción consume el código exactamente una vez, actualiza el hash Argon2id y revoca las sesiones anteriores. La persona vuelve a iniciar sesión normalmente. Auditar la emisión y el restablecimiento sin información sensible.

## Pruebas obligatorias en entorno desechable
- Emisión solo por operador autorizado y solo para cuenta activa con correo verificado. Ninguna prueba envía correo real.
- Vencimiento, consumo único, carrera entre solicitudes, código incorrecto y comprobación de que el correo no puede cambiarse.
- Contraseñas inválidas no cambian datos; el GET no cambia datos; la contraseña anterior y las sesiones revocadas ya no funcionan.
- El usuario conserva sus permisos y sus productos. Confirmar que ninguna respuesta ni registro expone el secreto o la contraseña.
- Fijar la retención y eliminación de los registros de recuperación. No desplegar ni emitir ningún enlace hasta verificar el envío y las pruebas.
