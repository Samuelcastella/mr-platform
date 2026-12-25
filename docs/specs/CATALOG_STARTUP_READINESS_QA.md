# P0 · Arranque seguro de Catalog API y QA aislado
Relacionado con [#150](https://github.com/Samuelcastella/mr-platform/issues/150). Candidato para revisión, no autorización de producción.

## Requisitos e invariantes
- La API abre el servidor HTTP antes de inicializar el esquema. /live indica proceso vivo; /health (existente) y /ready devuelven 503 mientras espera PostgreSQL o prepara esquema. Las rutas comerciales responden 503 durante ese intervalo. No servir catálogo parcialmente inicializado.
- La espera usa una sonda SELECT NOW() en una conexión separada de la piscina comercial; límite global predeterminado 45 s, configurable entre 5 y 120 s, intento máximo 2 s. Solo errores transitorios de conexión reintentan; autorización, base inexistente y errores de esquema no. Si falla, salida no cero y código de error sin credenciales ni DSN.
- El esquema existente se inicializa una sola vez después de conexión verificada. No repetir INSERT, ALTER, pagos, reservas ni transacciones de negocio como parte de la espera. Si PostgreSQL se desconecta después, /health responde 503 y se recupera al reconectar; /live sigue siendo independiente.
- Mantener compatibilidad: Railway continúa usando /health, storefront consulta /health y /ready. No cambiar el healthcheck de producción durante QA.
- [Documentación Bun SQL](https://bun.sh/docs/runtime/sql): timeout de conexión y cierre del pool; [Railway healthchecks](https://docs.railway.com/deployments/healthchecks): no marcar despliegue saludable antes de 2xx. Los valores de conexión se obtienen de configuración explícita PG*, sin registrar secretos.

## Aceptación
- Tests unitarios: estado transitorio, permanente, configuración, límite, recuperación y sonda compartida.
- Test de integración con PostgreSQL 18 local: un proxy TCP local demora conexión; antes de iniciar se observan /live 200, /health y /ready 503, catálogo 503. Al restablecer conexión todos listos. Se desconecta/reconecta y comprueba que solo hubo una inicialización. Con DB ausente expira a 5 s; DB inexistente falla sin reintento y no registra nombre de DB.
- Regresión aislada: órdenes, checkout, entrega, devoluciones, conciliación manual en efectivo, Control Center, catálogo, navegador 320/390/1280 px. Fixture de L 60 con dos reintegros de L 30, sin duplicación. Sin integraciones externas ni datos reales.
- Ejecutar `scripts/qa/run-review-regression.sh` contra una base local desechable `mr_retiro_demo` (PGHOST=127.0.0.1, PGPORT=55678, PGUSER=mr_demo, API_BASE_URL=http://127.0.0.1:37891, PORT=37891, ALLOW_DESTRUCTIVE_TEST_DB=true, credenciales de fixture y Playwright+Chromium). El script rechaza URLs de BD/financiamiento y ambiente Railway. Workflow `MR isolated review` ejecuta en PostgreSQL 18 efímero, sin secretos reales ni despliegue.

## Evidencia local del 21 de diciembre de 2026
PostgreSQL 18.7, Bun 1.5.0; se ejecutó el mismo script de regresión que usa el workflow. 406 verificaciones `ok` (incluidos 7 escenarios del arranque y las 348 de integración financiera/comercial), 6 tests unitarios de startup, y navegador real 320/390/1280 px sin solicitudes externas. Todas satisfactorias. El primer intento reveló ERR_POSTGRES_CONNECTION_REFUSED; se añadió explícitamente a transitorios y se volvió a ejecutar. La prueba local no certifica GitHub Actions ni Railway staging.
