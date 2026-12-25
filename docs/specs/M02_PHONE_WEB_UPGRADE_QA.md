# M02/M03 — Inventario compartido durante actualización (QA DEMO)

La operación hondureña históricamente recibía pedidos por llamada. El canal PHONE existe en el API, pero no acredita que la encargada pueda registrar pedidos desde Control Center.

## Criterio
En PostgreSQL 18 desechable, inicializar el esquema con el API desplegado `3651a13b6d790115701ad2b94dfe1310a5481a22`. Crear dos pedidos PHONE sin checkout (dos SKU DEMO distintos, una pieza L30 cada uno). Actualizar al candidato sobre la misma base sin limpiar ni copiar producción.

- Cada reserva sobrevive, conserva canal, SKU, precio histórico y cantidad; WEB no reserva la última pieza.
- Cancelar uno dos veces y vencer el otro con dos workers; en cada caso restaura disponibilidad una vez, sin cobro, sin movimiento SALE, sin órdenes adicionales.
- Volver al API anterior y consultar los pedidos y catálogo; conservar el estado cancelado y el inventario restaurado.
- El ensayo no prueba UI de telefonía, autorización de la encargada, recuperación de producción ni WebKit. No contactar clientes ni usar datos reales.

Relación: #145, #150, #155. La compatibilidad del pedido pagado, devolución parcial y paneles mixtos sigue siendo una prueba separada.

## Evidencia local 2026-12-22
API anterior exacto `3651a13b6d790115701ad2b94dfe1310a5481a22` → candidato `1b77a35a089a2e55b8827029e78db3cef9b2ce37` → API anterior, PostgreSQL 18.7 y Bun 1.5.0, una base recién creada `mr_upgrade_demo`. **57 comprobaciones correctas**: 15 al sembrar, 29 al actualizar y 13 al volver. Dos pedidos ficticios, cero cobros, cero salidas SALE, cero pedidos WEB fantasma. No se modificó Railway, producción ni catálogo. Ejecución reproducible: `bash scripts/qa/run-phone-web-upgrade.sh` con entorno local de QA y una base nueva. El paso CI se agrega de forma separada, no usa la base de la regresión destructiva.
