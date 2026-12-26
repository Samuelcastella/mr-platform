# MR עדולם — P2, reconciliación de proveedores, rentabilidad y CRM

Fecha: 2026-12-26. Candidato de revisión; **no publicado**.

Base comprobada: `cf1974801dc5d67f2a17f2929cb05c44deafd8b2` (P1, PR #173).
La integración acumulada anterior #165 estaba basada en `71b2d9b2`
y no era mergeable. No se reutiliza su árbol porque no contiene los
cambios de P1 posteriores. Se aplican únicamente los cambios fuente P2
y sus pruebas sobre la base actual:

| PR fuente | Commit fuente | Alcance y criterio de aceptación |
|---|---|---|
| #159 | `d6aad752f4a05356686d9defa1fd51c059e206eb` | Proveedores/M08. Los importes de compra multiplicados/acumulados deben ser exactos en unidades menores; los desbordamientos se rechazan antes de crear pedido, líneas o auditoría. |
| #164 | `5c50046b63bffd0f6af4fbda6862df104b9d9486` | Finanzas analíticas e inteligencia. La cobertura de costo y margen proxy sólo incluyen registros históricos verificados de la misma moneda; no se convierte ni inventa un costo. |
| #166 | `05ab9800e5acfd4904c5f42ef45bfbba5c48f128` | M07 privacidad CRM. Una persona sin permiso no puede distinguir identificadores ni heredar la verificación de un canal/correo/teléfono modificado. |

Invariantes: ningún cambio a tienda pública, checkout, existencias, pagos,
logística, recuperación de cuenta, flags, migraciones ni deploy. El cambio
UI se limita a Inteligencia en Control Center. No se habilita fiscalidad,
marketplace, comunicaciones, liquidaciones ni cobros.

## Evidencia local DEMO

Bun 1.5.0 y PostgreSQL 18.7, bases locales desechables separadas,
identidad `mr_p2_demo` y conexión loopback verificada antes de pruebas.
Ningún dato ni conexión real.

- Proveedores: 37/37 comprobaciones.
- Inteligencia: 35/35, incluidas 3 nuevas aserciones de la ruta real
  `/product-intelligence` con acceso StaffUser, API nueva y fixture de API
  anterior. Resultados sintéticos: margen HNL 290.00, cobertura 45.5%,
  exclusiones por moneda y costos sin evidencia. No representan datos de MR.
- CRM: 37/37.
- Build API y Control Center: aprobado.
- CI de la rama final: pendiente de ejecución/confirmación al crear PR.
- El piloto real y navegador móvil físico no fueron ejercitados.

## Pendientes operativos P2 (no cerrados por este candidato)

- Proveedores: confirmar proveedor/moneda/condiciones reales, recepción,
  costo y trazabilidad de una compra real, con operador autorizado.
- Finanzas/inteligencia: conciliación de ventas, inventario, costos y cuentas
  verificadas; no confundir margen analítico con utilidad contable.
- Fiscalidad Honduras: política y obligaciones oficiales SAR/BCH, numeración
  y configuración real antes de cualquier facturación fiscal; sin emisión ni
  afirmación de cumplimiento.
- Marketplace: validar alta de vendedores, catálogo de terceros, contrato,
  políticas, permisos, liquidación y operación; no activar pagos.
- Experiencia móvil: verificar P1 en dispositivo real y cambios P2 pertinentes;
  el candidato no afecta storefront.

Antes de publicación: revisar PR, verificar CI contra commit exacto,
reconciliar nuevamente si cambia main, obtener autorización y respaldo
recuperable, y verificar Railway sin mezclar P1/P2. No fusionar automáticamente.
