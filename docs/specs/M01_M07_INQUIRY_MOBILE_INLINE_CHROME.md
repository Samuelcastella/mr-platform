# P1 — Mobile inquiry chrome remains in document flow

## Evidence and scope
The owner retested on physical iPhone 2026-12-26 and confirmed the new minus/plus quantity controls are visible but the header/navigation still covers the screen while entering a quantity. The issue is therefore not the old cached quantity controls. Desktop and simulated WebKit focus tests alone do not establish physical iOS correctness.

## Acceptance
- At mobile width <=760px the entire Contact/quantity inquiry route has a non-sticky header and in-flow navigation and status; no fixed chrome or overlay over the form, regardless of keyboard, blur, resize, scale, or event order.
- The navigation remains reachable in normal document flow below the form. On exit to catalog the normal navigation is restored.
- Do not disable native zoom, do not hijack scrolling or scrollIntoView in the inquiry route. All text/select field font sizes remain at least 16px.
- At 320 and 390px in Chromium and WebKit, check geometry and sustained 180px travel, focus/blur/resize without chrome reappearing, checkbox interaction, destination preference fields, no commerce write. Preserve all existing P1 and inquiry flows. Real iPhone verification still required.
- No changes to backend, data, pricing, shipping, orders or activation flags. Separate candidate; no deployment pending owner approval.

The previous test-only #188 strengthened synchronization to wait for stable frames and sustained 180px travel. This candidate retains that test strength and changes expectations to permanently in-flow navigation on the inquiry screen, since the user reported the keyboard-dependent layout still failed on device.

## Selector adaptativo de región (feedback iPhone)
- Honduras: desplegable nativo con sus 18 departamentos; Estados Unidos: 50 estados y Distrito de Columbia; otros países mantienen región de texto libre.
- El dato sigue siendo opcional y conserva el contrato de nombres del API. Cambiar país limpia la región y la ciudad anteriores. Ocultar y reabrir la consulta conserva la selección; no envía ni cotiza automáticamente.
- La ciudad o municipio sigue siendo un campo libre. No implica cobertura ni tarifas ni guarda direcciones personales.
- Localidades: los 298 municipios se extrajeron de las 18 hojas oficiales de INE Honduras, https://ine.gob.hn/2024/12/03/territorio/ (adjuntos 9635–9652). Estados Unidos: Gazetteer 2026, https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.2026.html, archivo nacional de places, 50 estados y DC. Catálogo de localidades censales, no directorio de direcciones postales. Opción Otra localidad y escritura libre para localidades ausentes o fallos de carga. El archivo se obtiene del propio sitio, no se envía destino a terceros.
- Paquetería: preferencia opcional de UPS, FedEx, DHL, servicio postal u otra escrita; no equivale a un proveedor contratado o habilitado ni a una tarifa. La selección se conserva como nombre en el mismo contrato API.
- Listas extensas: búsqueda opcional por nombre (insensible a mayúsculas y acentos) junto al selector nativo; conserva la opción elegida, sin seleccionar automáticamente. El país de contacto se rotula aparte y los detalles incluyen un ejemplo de fecha/alternativas, sin dirección exacta.
