# M01 · Carga de fotos del catálogo

## Flujo
- Desde Productos e inventario, el personal puede elegir una foto del teléfono al crear un producto o agregar otra a una ficha existente. El enlace HTTPS sigue siendo opcional.
- Si el navegador puede leer la foto, muestra una vista previa y genera un JPEG de hasta 1600 px de lado largo. Si no logra convertirla, se acepta el archivo original JPG, PNG o WebP de hasta 4 MiB; HEIC depende de que el navegador pueda convertirlo. No se promete soporte para todos los modelos de iPhone.
- El servidor limita el tamaño y el tipo de imagen; la carga requiere sesión, permisos de catálogo y protección CSRF.
- Los archivos quedan en la base de catálogo con referencia a la imagen de producto. No se requiere un servicio adicional de almacenamiento en esta primera fase. Control Center accede a fotos de borradores con sesión autorizada. La tienda y la API pública solo muestran productos activos y sus fotos activas.
- Validar en entorno aislado antes de desplegar. Probar el flujo en Safari/iPhone, incluida una foto HEIC, antes de dar por verificada la compatibilidad con ese dispositivo.
