# MR עדולם — P2, reconciliación de administración y marketplace

Candidato de revisión exclusivamente, fecha 2026-12-26.
Base: cf1974801dc5d67f2a17f2929cb05c44deafd8b2 (P1 #173). Se aplican
el PR #175 (e99eb0caaf4c77a4826f4ec5fe1c8f4c2854a72e) y el PR #177
(8294d971e7f6ad6da110f18a2702111e85c95bc6) en una rama independiente.
No se modifica ninguna rama candidata previa.

## Alcance y aceptación
- Compras M08: importes exactos; no aceptar un desbordamiento y no escribir
  pedido de compra, líneas ni auditoría en caso de rechazo.
- M07 CRM: no enumerar identificadores privados, no heredar la verificación
  al cambiar un dato de contacto.
- Inteligencia: evidencia histórica de costo de la misma moneda, producto,
  variante y ubicación; conservar ventas brutas, excluir margen no verificable.
  Control Center con API previa oculta valores no verificables.
- M11 Marketplace: un proveedor inactivo no puede crear/aceptar invitación,
  autenticarse, operar con sesión existente, editar/enviar/aprobar/reactivar
  por vías genéricas. Bloqueo de fila y revalidación ante desactivación
  concurrente. El operador conserva revisión/rechazo con los permisos vigentes,
  pero no puede aprobar comercio inactivo.

Las modificaciones funcionales son la unión de ambos PR; el único archivo
de código común es Control Center, donde se conservan sus dos cambios
independientes (inteligencia y revisión de proveedor).
No cambia esquema, storefront, pickup, checkout, recuperación, flags,
datos reales, pagos, comunicaciones, liquidaciones ni Railway.

## Validación DEMO
Pruebas funcionales con Bun 1.5.0 y PostgreSQL 18.7 local desechable;
comprobar cada conjunto y la regresión secuencial sobre el árbol integrado.
Confirmar el CI sobre el SHA exacto antes de proponer publicación.
Mantener ambas propuestas originales abiertas para trazabilidad.

## Lo que no cierra
Proveedor y tienda deben validar condiciones reales, costos/recepción e
inventario; finanzas deben conciliar cobros y cuentas; fiscalidad requiere
aplicabilidad SAR/BCH y operación autorizada; marketplace todavía exige
contratos, política de revocación de sesiones, acuerdos de vendedores,
settlement, fiscalidad y prueba comercial real. Móvil físico y cierre P1
no están contemplados como demostrados por este candidato.

Antes de publicar, cualquier cambio a main requiere reconciliar y probar
otra vez; requerir respaldo restaurable y autorización expresa.
