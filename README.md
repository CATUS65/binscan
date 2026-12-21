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
| Proveedores de precio (mismo código en navegador y servidor): eBay + UPCitemdb (market), Demo; Keepa disponible | `web/js/providers/` |
| Proxy Node/Express (guarda la key, cachea, cola con límite de ritmo; también sirve la app) | `server/index.js` |

Para migrar a Capacitor + ML Kit: crear `web/js/detector/mlkit.js` con la misma interfaz
(`init()`, `detect(source,w,h)` → `[{text, format, points}]`) y elegirlo en `detector/index.js`.

## Precios: eBay (mercado) + UPCitemdb (nombre/foto)
- **Precio eBay** = mediana de los anuncios **nuevos** con **precio fijo** ("Cómpralo ya") en ebay.com para ese UPC/EAN/ISBN
  (Browse API `item_summary/search?gtin=…&filter=buyingOptions:{FIXED_PRICE},conditionIds:{1000},priceCurrency:USD`, token de aplicación).
  Si no hay nuevos, muestra como referencia la mediana de otros estados (no se usa como precio).
- **Nombre e imagen**: UPCitemdb plan gratis (máx. 6/min y 100/día por IP); si no responde, se usan título y foto del anuncio de eBay.
- **¿Conviene?** ganancia estimada = precio eBay − comisión eBay (13,6 % + $0,40, editable) − precio en caja/mesa. Sin envío.
  El precio en caja/mesa general va arriba; cada hallazgo tiene su propio campo para el precio de la etiqueta.
- eBay **no** acepta llamadas desde el navegador (sin CORS, verificado) y el Client Secret debe quedar privado:
  por eso las consultas pasan por el servidor `server/` (proveedor `market`).
- Intercambiable: `web/js/providers/market.js` → `priceSources`. Para sumar Amazon, agregar un módulo con `lookup(code, opts)`
  que devuelva `{status, price, title, image, url, extra}` (ver `keepa.js`, ya incluido).

## Servidor recomendado: Cloudflare Workers (gratis, no se duerme)
`worker/index.js` + `wrangler.jsonc`: sirve la app y `/api/lookup` + `/api/health` en una sola dirección `https://binscan.<tu-subdominio>.workers.dev`.
Dashboard de Cloudflare → Workers & Pages → Create → Import a repository → `CATUS65/binscan` → Deploy.
Después: Settings → Variables and Secrets → agregar `EBAY_CLIENT_ID` y `EBAY_CLIENT_SECRET` como *Secret*.
Caché por código en el borde de Cloudflare (14 días). Local: `npx wrangler dev` (claves en `.dev.vars`).

## Alternativa: Render (gratis, se duerme)
Botón: https://render.com/deploy?repo=https://github.com/CATUS65/binscan (usa `render.yaml`; pide `EBAY_CLIENT_ID` y `EBAY_CLIENT_SECRET`).
La dirección que da Render (`https://….onrender.com`) **es la app completa**: abrirla en el celular.
El plan gratis se duerme tras 15 min sin uso; la primera consulta después tarda ~1 min.
Variables opcionales: `UPCITEMDB_KEY`, `APP_TOKEN`, `ALLOWED_ORIGINS`, `CACHE_DAYS`, `USE_UPCITEMDB=0`, `EBAY_MARKETPLACE` (EBAY_US).
`/api/health?check=1` prueba las claves de eBay.

## Desarrollo y pruebas
```bash
npm install
npm run dev                 # http://localhost:8080 (modo demo)
node test/make-scenes.mjs   # genera mesas sintéticas con 12/20/24 cajas + etiquetas Amazon y un video panorámico
npm test                    # unit tests + e2e en Chromium (foto, cámara falsa, offline, eBay/UPCitemdb simulados)
```
Resultados de la última corrida: 12/12 y 24/24 códigos en un solo cuadro; con cámara en vivo 5,0 cuadros/s y hasta 15 códigos por cuadro,
0 falsos positivos, cola offline que se vacía al volver la conexión.
