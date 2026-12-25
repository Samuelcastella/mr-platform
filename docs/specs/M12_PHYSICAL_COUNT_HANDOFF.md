# M12 — Conteo físico por ubicación (candidato)
Estado: revisión, sin publicación. El conteo incluye las piezas reservadas: cantidad física no es disponibilidad de venta.

- Seleccionar ubicación y variante exacta; consultar cantidad física registrada, reservada y disponible únicamente para esa ubicación mediante sesión autorizada.
- Operador anota cantidad física contada y motivo. El servidor deriva el delta y su signo. Un conteo igual no genera ajuste; un conteo menor que reservas requiere revisar pedidos primero.
- Crear un borrador no cambia existencias. Guardar cantidad esperada y contada, ubicación, variante y actor. Idempotencia por actor y UUID; mismo contenido devuelve el borrador, distinto contenido rechaza.
- Bloquear si el stock físico esperado cambió entre consulta y creación, o entre borrador y aplicación. Bloquear si el conteo sería menor a reservas vigentes. El supervisor no puede aprobar su propia solicitud; puede rechazar el conteo ya aprobado si es necesario repetirlo. El ajuste publicado sigue siendo inmutable.
- Compatibilidad: columnas aditivas; solicitudes históricas de delta manual conservan comportamiento. El API antiguo no entiende la protección del conteo: una vez usados conteos reales, recuperar hacia adelante con versión que respete estos campos.
- Verificación: fixtures DEMO, dos ubicaciones, operador acotado, ausencia de CSRF, reintento (incluida simultaneidad), cantidad/reservas, cambio durante aprobación, ajuste exacto y movimiento único. No usar producción ni datos personales.

## Evidencia local (24 dic. 2026 UTC)
- PostgreSQL 18.7, Bun 1.5.0, conexión loopback desechable. El caso de operadora LOCATION usa el formulario real del Control Center, sin permiso global de catálogo ni compras; otra sucursal contiene 40 unidades y no aparece en su selector ni reemplaza la ubicación solicitada.
- DEMO: físico 3, reservado 1, disponible 2; la operadora cuenta 2, dos envíos crean un borrador, otro usuario aprueba y aplica una única diferencia de -1. Físico final 2, reservado 1.
- Pruebas M12 reproducen además cambio posterior de stock, reserva posterior, rechazo de conteo aprobado obsoleto, reintento simultáneo y no creación ante coincidencia. Los conteos coincidentes no quedan como acta de inventario completo; esta herramienta gestiona diferencias por variante y ubicación.
- Regresiones de pedidos, checkout, logística, devoluciones, permisos, Control Center y caja/PHONE (Chromium HTTPS). El formulario nuevo fue verificado a través de HTTP real con sesiones y CSRF, no en iPhone físico. Verificación CI exacta pendiente de publicación de la revisión.
