# P1 · Accesos y recuperación de cuenta · 2026-12-24

Estado: candidato para revisión aislada, NO publicado. Sin cambios de cuenta, permisos, datos ni configuración real.

## Evidencia
- Producción P0 como referencia de código: `71b2d9b27ed7ceb5fceeeeeb90605c629c0daf70`.
- PR #153: `eb0e0ee389fcf0f0f7d42c314925078b9ae22cbb`.
- Al intentar integrar se detectó un conflicto en el primer import del Control Center. Se conservan el script de navegación de P0 y el de recuperación.
- El ensayo local posterior se ejecutó con Bun 1.5.0 y PostgreSQL 18.7 (base `mr_recovery_test`, loopback), sin recursos de Railway o Google. API y panel iniciaron sanos.
- Con la funcionalidad apagada, tanto el POST de recuperación en API como la pantalla en el panel devuelven 404.
- Con la funcionalidad habilitada en DEMO, pasó la regresión de principio a fin mediante HTTP entre panel y API con base desechable y receptor Gmail simulado: cuenta sin verificar, deshabilitada o bloqueada, inexistencia de emisor público, cambio actual del destinatario, fallo de entrega, código vencido, contraseña débil, origen incorrecto, digest persistido, sustitución del enlace, consumo único concurrente, revocación de sesión y contraseña anterior, identidad y rol ADMIN conservados; auditoría sin contraseña ni código. Se amplió la prueba anterior con el cambio de destinatario, bloqueo y ausencia de emisión pública.
- 28 pruebas unitarias del panel y adaptador de correo, 237 aserciones. Ambas aplicaciones compilaron.
- Se incorpora CI reproducible con PostgreSQL desechable, recuperación apagada y encendida, adaptador simulado. El resultado remoto corresponde a la ejecución del nuevo SHA; no se presume aprobado.

## Rotura y reparación reproducida
- ACC-05: al cambiar el correo de una cuenta y volver al anterior, la regresión con el código de #153 devolvió HTTP 200 al usar el enlace anterior (se esperaba 400). El código quedaba temporalmente inválido, pero volvía a ser utilizable. No se reprodujo en producción.
- Corrección: un trigger transaccional PostgreSQL elimina el enlace no consumido en cualquier cambio de correo, fecha de verificación o estado de la cuenta. Respeta el orden de bloqueo usuario → recuperación. Después de la reparación pasó toda la regresión, con 400 tanto al restaurar el correo como después de desbloquear una cuenta. El trigger se instala únicamente al inicializar recuperación habilitada; si se deshabilita después de haberla importado permanece como protección de enlaces de recuperación ya existentes.

## Hallazgos (LOM)
- ACC-01: conflicto de integración, impacto alto/probabilidad comprobada/confianza alta. Resuelto en la copia; conservar compatibilidad de navegación.
- ACC-02: regresión no automatizada para la activación y el cambio de destinatario/bloqueo, impacto alto/confianza alta. Pruebas extendidas y CI dedicado; pendiente evidencia remota.
- ACC-03: operación no validada: el CLI es una herramienta de operador de infraestructura, no un endpoint de personal; no habilitar emisión a un tercero desde la UI. Antes de habilitar, confirmar responsable, identidad y correo registrado/verificado, remitente autorizado y procedimiento de emisión. Revalidar límites de ingreso y purga de registros caducados. Riesgo de activación prematura; funcionalidad apagada hasta obtener aprobación y validar estos controles.
- ACC-04: prueba en iPhone real y recepción en buzón real pendientes de autorización; el resultado de HTTP/DEMO no demuestra entrega real ni control de permisos de una persona específica.

No autoriza correo real, modificación de la cuenta, activación, ni despliegue. Revisar actualización de la base, retención, límites por instancia/ingreso y proveedor antes de cualquier publicación.
