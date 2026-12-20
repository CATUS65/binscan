# BinScan

PWA (HTML/JS sin frameworks) para recorrer mesas de liquidación tipo "Super Bins" con el celular en modo video:
detecta **todos** los códigos de barras visibles en cada cuadro, consulta el precio de cada producto una sola vez
y marca en verde los que superan tu precio mínimo.

## Cómo funciona
| Parte | Archivo |
|---|---|
| Cámara trasera 1080p (opción 4K), autoenfoque continuo, toque para enfocar, linterna, zoom | `web/js/camera.js` |
| Detección múltiple, intercambiable: `BarcodeDetector` nativo si existe, si no ZXing-C++ (zxing-wasm) en un Web Worker, ~5 cuadros/s | `web/js/detector/` |
| Filtro anti-lecturas falsas: un código debe leerse en ≥2 cuadros (3 para EAN-8/UPC-E) y se descartan EAN-8/UPC-E parciales encima de otro código | `web/js/app.js` |
| Clasificación: UPC/EAN/ISBN = consultable; Amazon `X00…` (FNSKU), `LPN…`, ASIN = "sin precio", sin gastar consultas | `web/js/classify.js` |
| Caché persistente (IndexedDB) + cola offline con reintentos y respeto de límites | `web/js/store.js`, `web/js/db.js` |
| Proveedores de precio (mismo código en navegador y servidor): Keepa, UPCitemdb, Demo, Servidor | `web/js/providers/` |
| Proxy Node/Express (guarda la key, cachea, cola con límite de ritmo; también sirve la app) | `server/index.js` |

Para migrar a Capacitor + ML Kit: crear `web/js/detector/mlkit.js` con la misma interfaz
(`init()`, `detect(source,w,h)` → `[{text, format, points}]`) y elegirlo en `detector/index.js`.

## Proveedores (verificado contra las APIs reales, dic-2026)
- **Keepa** (recomendado, precio real de Amazon): `GET https://api.keepa.com/product?key=…&domain=1&code=UPC&stats=1`.
  Acepta llamadas directas desde el navegador (CORS `*`), así que basta pegar la key en ⚙︎ Ajustes.
  Compara con el mínimo el **promedio de 90 días** (o el precio actual, a elección en Ajustes); prioridad Amazon → Buy Box → Nuevo → Nuevo FBA → lista.
  Muestra además precio de usado, ranking de ventas (rápido ≤50k, medio ≤250k, lento) y vendidos/mes. Si un UPC tiene varios ASIN, toma el de mayor precio.
- **UPCitemdb**: no incluye precios de Amazon (usa la mediana de ofertas nuevas de otras tiendas).
  El plan gratis (100/día por IP, 6/min) solo permite CORS desde su propio sitio, así que se usa **a través del servidor**.
  Con key paga (DEV/PRO) funciona directo desde la app.
- **Demo**: precios falsos y deterministas para probar sin key.

## Servidor (opcional) en Railway
Sirve la app + `/api/lookup?code=` + `/api/health`. Variables:
`PROVIDER` (`keepa` | `upcitemdb` | `mock`), `KEEPA_KEY`, `UPCITEMDB_KEY` (vacío = plan gratis), `APP_TOKEN` (opcional),
`ALLOWED_ORIGINS` (por defecto `*`), `CACHE_DAYS` (14).
Railway: *New Project → Deploy from GitHub repo* → elegir este repo → *Variables* → agregar las de arriba → *Settings → Networking → Generate Domain*.
En la app: ⚙︎ Ajustes → Fuente de precios "Mi servidor" (URL vacía si abrís la app desde el dominio de Railway).

## Desarrollo y pruebas
```bash
npm install
npm run dev                 # http://localhost:8080 (modo demo)
node test/make-scenes.mjs   # genera mesas sintéticas con 12/20/24 cajas + etiquetas Amazon y un video panorámico
npm test                    # unit tests + e2e en Chromium (foto, cámara falsa con video, offline, Keepa real)
```
Resultados de la última corrida: 12/12 y 24/24 códigos en un solo cuadro; con cámara en vivo 5,0 cuadros/s y hasta 15 códigos por cuadro,
0 falsos positivos, cola offline que se vacía al volver la conexión.
