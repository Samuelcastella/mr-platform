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
