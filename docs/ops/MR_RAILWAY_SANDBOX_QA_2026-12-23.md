# MR עדולם — Ensayo temporal Railway (23 de diciembre de 2026)

## Alcance y aislamiento
Candidato exacto `aebdd7175e0aadc5d7dcaa82676dd8d9ed342391` (rama review/catalogo-retiro-2026-12-20), aprobado previamente por [GitHub Actions](https://github.com/Samuelcastella/mr-platform/actions/runs/51253298270). Se autorizó un sandbox temporal vacío. Creado 14:10 UTC, configuración comprobada por API: `networkIsolation=ISOLATED`, sin dominios públicos, servicios heredados ni volúmenes reales. PostgreSQL 18.7 desechable, Bun 1.5.0 y datos DEMO; conexión exclusivamente local, entorno de ejecución limpio. No se modificó producción ni se fusionó main.

## Evidencia funcional en Railway
| Área | Resultado comprobado |
| --- | --- |
| M02/M03 actualización de API | 57 aserciones aprobadas: API desplegada 3651a13b → candidato → anterior; dos pedidos PHONE L30, disponibilidad bloqueada en WEB, cancelación y expiración únicas; cero pago y SALE. |
| Arranque, pedidos, pagos, retiro, devolución, Control Center | 406 líneas de comprobaciones correctas (incluyen arranque y regresión comercial); seis pruebas unitarias de arranque sin fallos. |
| M09/M03, navegador Chromium | 320, 390 y 1280 px: dos reintegros DEMO de L30, fechas/estado y separación de información interna. |
| M01/M03 galería y compra | Cuatro imágenes PNG diferenciadas y quinta imagen única, subidas por Control Center; bytes PostgreSQL y públicos idénticos; selección de fotos conserva variante y L30. Compra desde catálogo con respuesta POST perdida, recarga/reanudación, una orden/reserva/checkout/retiro y pago efectivo pendiente, sin SALE. |

## Incidencias del sandbox
CLI exec devolvió HTTP 503; se usó la mutación oficial sandboxExec con sesión autenticada del CLI. El entorno Linux carecía de NSS/NSPR y fuentes; las primeras pruebas de navegador no finalizaron. Se instalaron las dependencias únicamente en el sandbox y se repitieron las pruebas de navegador sobre fixtures DEMO, con resultado exitoso (RETURN_BROWSER_PASS y PHOTO_CHECKOUT_PASS). No fue un cambio del código comercial.

## Cierre y pendientes
Sandbox propio destruido y ausencia confirmada por lista Railway, 23 dic. 14:18 UTC aproximadamente (0 activos en el entorno verificado). Sin recursos temporales pendientes ni cobros reales de pedidos. El uso computacional del ensayo es facturable según Railway; importe no verificado.
No es un despliegue comercial. WebKit pasó en GitHub Actions, no en este sandbox; falta iPhone físico, pruebas de carrito alterado/vencimiento en navegador, actualización de pedido pagado y posventa, verificación de fotos reales, logística confirmada, respaldo de datos y revisión antes de publicación.
