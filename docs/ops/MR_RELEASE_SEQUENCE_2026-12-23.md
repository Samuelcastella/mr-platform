# MR עדולם — Secuencia de publicación controlada (propuesta)

Fecha: 23 dic. 2026. PR #156 permanece borrador. No ejecutar hasta autorización específica del propietario y verificación de respaldo.

## Hallazgo operativo
Los tres servicios web/API en production y el entorno «Postgre SQL» siguen GitHub main, con checkSuites=false, sin cambios staged al corte de lectura. Las rutas de vigilancia son distintas; storefront vigila archivos de aplicación, catalog-api su directorio, Control Center su directorio. Los tres contienen cambios en el candidato: fusionar main puede arrancar seis despliegues sin orden certificado. El entorno «Postgre SQL» no está certificado como staging; no reutilizar sus variables ni credenciales para DEMO.

| Servicio | Base desplegada production | Salud |
| --- | --- | --- |
| catalog-api | 3651a13b | /health |
| control-center | 7ad73d69 | /health y comprobación /ready |
| storefront | d0fe92c6 | /ready |

Postgres y storefront-preview no son objeto del despliegue. Recuperación de pedido histórico ensayada con código exacto anterior y candidato; la API vieja no expone la nueva constancia de devolución, pese a conservar datos. Prioridad API primero y recuperación hacia adelante si ya se registró posventa nueva.

## Puertas y orden recomendado
1. Obtener autorización de copia PostgreSQL real y confirmar el respaldo en lista con hora/tamaño; acordar por separado una verificación de restauración, que trataría datos reales. No restaurar en el volumen original de producción.
2. Revisar y aprobar PR con CI verde de su head exacto, incluyendo compra ficticia, fotos, expiración, posventa e historial. Confirmar inspección del catálogo y no usar fotos de DEMO como evidencia real. El estado físico/logística se acuerda con encargada; no se inventa.
3. Autorizar y verificar la pausa de autodespliegues de los tres servicios **en ambos entornos** (sin desconectar repositorio, sin tocar variables, bases ni volúmenes). Revisar staged diff y efecto al aplicar; si una modificación provoca redeploy inesperado, detener. No asumir que activar Wait for CI establece orden.
4. Tras autorización de publicación, fusionar commit revisado solo cuando se confirme que no disparará servicios automáticamente. Ejecutar CI exacto del commit de main y exigir éxito antes de desplegar. El flujo propuesto ya incluye pushes a main.
5. Disparar solamente catalog-api de producción desde SHA verificado, comprobar que es SUCCESS, /live + /health + /ready, GET público de catálogo y ausencia de error de conexiones. Si falla, parar avance. Versiones anteriores de tienda y panel consultaron correctamente candidato en QA.
6. Desplegar Control Center y storefront de producción, uno a uno, verificando SHA y salud antes del siguiente. Validación de solo lectura: catálogo/variantes L30, diez imágenes públicas y vista seleccionable, login autorizado del panel, revisión de permisos. No ejecutar pedido, cobro ni devolución real sin autorización independiente.
7. Mantener el segundo entorno sin cambios hasta reconciliar sus referencias y el rol operativo. Restaurar autodeploy/Wait for CI solo después de una decisión explícita sobre la política futura. Registrar SHA activo de cada servicio y evidencias de navegación, no los valores de secretos.
8. Si falla el lanzamiento, suspender la ampliación de flujos y preferir recuperación hacia adelante; volver código anterior puede ocultar la nueva posventa. No restaurar datos a un momento previo cuando existan movimientos posteriores, ni revertir dinero a través de un rollback de código.

Fuentes oficiales: [autodeploys y Wait for CI](https://docs.railway.com/deployments/github-autodeploys), [acciones de despliegue](https://docs.railway.com/deployments/deployment-actions), [backups](https://docs.railway.com/volumes/backups). Las acciones de configuración/despliegue son propuestas, no realizadas.
