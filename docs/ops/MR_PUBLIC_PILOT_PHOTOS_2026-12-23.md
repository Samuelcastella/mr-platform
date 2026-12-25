# MR עדולם — Verificación pública de prendas del piloto

Corte 23 dic. 2026, aproximadamente 21:29 UTC. Lectura exclusiva del [catálogo público](https://storefront-production-e7b5.up.railway.app/#/catalog) mediante su endpoint público, sin iniciar sesión, editar registros, agregar al carrito ni crear pedidos. Fotos: consulta a cada URL pública, respuesta JPEG y decodificación íntegra (1080 × 1440 px); revisión visual de las diez vistas, no replicación de las imágenes al repositorio.

| SKU | Precio HNL | Stock disponible informado | Fotografías públicas que cargan |
|---|---:|---:|---|
| CKJ-NEG-10-001 | 30 | 1 | 3: frente, espalda, etiqueta Calvin Klein talla 10 |
| ON-SLIM-14-001 | 30 | 1 | 3: frente, espalda, etiqueta Old Navy Slim talla 14 |
| AE-STRETCH-10-001 | 30 | 2 | 4: frente, espalda, etiqueta interior, parche trasero American Eagle |
| **Total piloto** | | **4** | **10 de 10** |

Primera consulta de la foto frontal Old Navy falló por conexión; al reintentar cargó y decodificó el JPEG y se verificó visualmente. No confundir disponibilidad pública con conteo físico. No declarar otras medidas de la prenda a partir de la talla de etiqueta. La cuarta ficha del catálogo (Gorra prueba) quedó sin cambios.

Pendiente #155: cotejar contra ficha administrativa y confirmar que cliente puede seleccionar todas las vistas tras publicar candidato; el storefront desplegado anterior conserva el arreglo pero renderiza solo una foto. Las 10 fotos existen y son accesibles públicamente: **no pedir que se vuelvan a subir**. Prueba de galería en Chromium/WebKit DEMO ya aprobada; falta Safari en iPhone físico. Resultado no sustituye un respaldo de PostgreSQL ni confirma entrega real.
