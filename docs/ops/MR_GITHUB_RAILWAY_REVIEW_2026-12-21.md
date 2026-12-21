# MR עדולם · Estado de revisión y despliegue
Corte: 21 de diciembre de 2026, UTC.
Fuente del código y especificaciones: [Samuelcastella/mr-platform](https://github.com/Samuelcastella/mr-platform).
Fuente del despliegue: entorno production del proyecto MR en Railway.

## Estado constatado (lectura del entorno)
- main: d0fe92c614b457a6968f83c0b9e177d44fb9ea67.
- storefront: en línea, último despliegue SUCCESS d0fe92c6.
- catalog-api: en línea, último despliegue SUCCESS 3651a13b; el despliegue posterior de main se omitió (SKIPPED).
- control-center: en línea, último despliegue SUCCESS 7ad73d69; el posterior de main se omitió (SKIPPED).
- Postgres y storefront-preview: en línea. La antigua vista previa no es la tienda actual. No había configuración pendiente ni despliegues con problemas en el momento de lectura. No se accedió a datos de producción.

## Rama de revisión
[Comparar cambios con main](https://github.com/Samuelcastella/mr-platform/compare/main...review/catalogo-retiro-2026-12-20).
- Catálogo: filtro por talla, condición, disponibilidad; galería de producto; respeto de variante exacta.
- M04: recuperación del checkout sin duplicar pedido o reserva, seguimiento de retiro y estados separados de orden, pago y entrega.
- M09: solicitud por artículo desde Mis pedidos; cola/recepción/inspección/cierre en Control Center con roles y trazabilidad de existencias.
- M09→M03: constancia de efectivo de desembolso ya realizado, cantidades/importes históricos, pendiente hasta evidencia y protección contra duplicados. [Especificación y pruebas](../specs/M09_CASH_RETURN_RECONCILIATION.md).
- GitHub no devolvió ejecuciones Actions ni resultados de estado para el commit de posventa ba7b50ae7d083e75cd1ec1f35ae7a8f90d9fd9cb. Las pruebas locales (datos DEMO) son evidencia distinta de CI.

## Próximas puertas de aceptación
1. Revisión de rama y CI/PR; confirmar política de revisiones y entornos antes de publicar.
2. Verificar escenario en entorno aislado con configuración comparable a producción, sin cargar datos reales.
3. Validar ubicación y horario reales del retiro, tarifa/plazo de entregas y política de cambios/reembolsos con responsables. No inventar esos datos ni transferir políticas de Walmart/Temu.
4. Autorizar lanzamiento y comprobar despliegues SUCCESS por servicio; no interpretar un SKIPPED como nuevo código live.
5. Diseñar el caso de cambio con reserva/entrega del artículo sustituto; margen histórico, impuestos y descuentos, otros métodos de pago, control fiscal y devolución parcial física quedan como módulos sucesivos.

Este documento es un checkpoint, no un monitor de disponibilidad ni una autorización de lanzamiento.

## Confirmación posterior del checkpoint
- El commit de conciliación `998b736ce82fc8dbed3f1b36fe585916b112d2a8` quedó verificado en GitHub, cuatro commits por delante de main. No había resultados de Actions ni checks para dicho commit; no se confunde la prueba local con CI remota.
- Railway también tiene el entorno `Postgre SQL`, con catalog-api, storefront, control-center (fuente main), Postgres 18 y bases temporales de pruebas anteriores. Es un candidato para revisar staging existente antes de crear recursos nuevos, **no** evidencia de que actualmente sea desechable o esté aislado de datos reales. No conectar, redeplegar, migrar ni escribir en estas bases hasta verificar sus referencias y alcance. No se modificó el entorno durante esta revisión.

## Puerta de publicación: revisión P0 del 21/12 (11:44 UTC en adelante)
- En ambos ambientes los tres servicios siguen main, con filtros de archivos independientes y Wait for CI desactivado (checkSuites=false). Por ello, fusionar main **no es una prueba de staging**: puede desplegar ambos ambientes y servir distintos commits simultáneamente. [Railway: autodeploys](https://docs.railway.com/deployments/github-autodeploys).
- Los dos servicios llamados storefront-preview son Functions de imagen; ninguno prueba la rama de revisión. El entorno Postgre SQL tiene almacenamiento Postgres físicamente separado, pero los valores de conexión y CATALOG_API_URL se ocultan al conector. Identidad de servicios/volúmenes no demuestra que los datos sean ficticios. [#150](https://github.com/Samuelcastella/mr-platform/issues/150) sigue abierta.
- Plan de sandbox simulado (dry-run, sin crear recursos): incluye catalog-api, storefront, control-center y Postgres 18 vacío según el plan; FINANCING_DATABASE_URL apunta a postgres-m15-staging-isolated, excluido del corte. No se certifica el resto de referencias ni que los secretos heredados sean DEMO. No se creó ni se conectó un sandbox. Antes de usar Railway para QA, aislar todas las referencias y desactivar financiación e integraciones externas; preferir datos DEMO desde cero. No clonar volúmenes reales.
- Recuperación: en la lectura de hoy, producción no reportó snapshots ni programación de respaldos y PITR estaba desactivado. El ZIP de GitHub no protege la base de datos. Antes de publicar modificaciones de esquema, preparar y comprobar restauración de la base (aprobación separada).
- Nueva especificación P0: [arranque y readiness](../specs/CATALOG_STARTUP_READINESS_QA.md). Pruebas locales y workflow aislado de revisión: ningún checkout de producción, ninguna clave Railway, ningún efecto sobre despliegues. El objetivo para un futuro paso es tener evidencia CI y luego una prueba accesible en Railway con una base DEMO recién creada/validada.

### Matriz para aprobar una versión exacta
| Servicio | SHA production constatado | Candidato | Evidencia requerida antes de publicar |
| --- | --- | --- | --- |
| storefront | d0fe92c6 | HEAD congelado de rama de revisión | smoke + navegador + compatibilidad con API antigua/nueva |
| control-center | 7ad73d69 | mismo HEAD congelado | integración staff/CSRF, posventa, caja |
| catalog-api | 3651a13b | mismo HEAD congelado | PostgreSQL 18 vacío, readiness, órdenes, pagos, entrega, retornos, migración y restauración |
Conservar SHA y URL de ejecución en la decisión de lanzamiento. El orden preferido es API compatible primero; luego Control Center y storefront. Validar convivencia en cada transición; marcar salud solo al verificar SUCCESS y SHA correspondiente por servicio. Ningún cambio de configuración o producción se autorizó en esta verificación.
