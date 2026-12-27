# Proveedores polacos

Inventario de todo lo polaco que hay hoy en el addon: **3 proveedores**, un
extractor compartido (Byse) y la plomería de idioma que los activa sola cuando se
pide audio polaco. Todo condicional: nada de esto entra en la lista por defecto.

## Los 3 proveedores

| ID | Sitio | Catálogo | Rutas aceptadas | Reproductor | Estado | Base |
| --- | --- | --- | --- | --- | --- | --- |
| `vestroiakr` | `vestroiakr.blogspot.com` | películas, series y dibujos (Blogspot) | IMDb/TMDb (feed de Blogger), `vestroiakr:<slug>`, URL del post; series con `:temporada:episodio` | Byse y FileMoon (Veev se ignora: sin extractor) | condicional | `VESTROIAKR_BASE` |
| `bajeczki24` | `bajeczki24.pl` (estático) | películas, seriales y dibujos | `bajeczki24:<slug>`, URL de ficha; sin buscador: casa el título contra el sitemap | Byse | condicional | `BAJECZKI24_BASE` |
| `archiveorg` | `archive.org` | solo películas polacas con licencia CC/dominio público | `archiveorg:<identifier>`, `https://archive.org/details/<id>`; con IMDb/TMDb exige título (y año) exactos | MP4/MKV alojados en Archive | condicional | `ARCHIVE_ORG_BASE` |

Detalles que importan:

- **`vestroiakr`** (`src/vestroiakr.js`): el feed `?alt=json` de Blogger devuelve
  el HTML del post; se puntúa título+año y, si el título del post está en polaco,
  se exige que el texto nombre el título pedido antes de aceptar (nunca otra
  película). Los episodios salen de la marca «ODCINEK n» / «SEZON k» más cercana
  por encima de cada enlace.
- **`bajeczki24`** (`src/bajeczki24.js`): sin buscador en servidor. El índice es
  `sitemap-index.xml` → `sitemap-0.xml` (≈4.970 rutas medidas el 2026-12-26) en
  memoria con TTL de 6 h; rutas `/filmy/<género>/<slug>/` y
  `/seriale|bajki/<slug>/<temporada>/<episodio>/`. Con IMDb solo acierta si el
  slug coincide; lo fiable es el slug propio o la URL.
- **`archiveorg`** (`src/archiveorg.js`): filtra `mediatype=movies`, idioma `pl` y
  `licenseurl` CC/PD explícita; solo MP4/MKV y solo películas (series y episodios
  devuelven `[]`). La licencia es una declaración del upload, no una auditoría de
  derechos.

## Extractor compartido: Byse

`src/byse.js` no es un proveedor: es el reproductor que usan Vestroia y
Bajeczki24 (hosts rotativos `bysewihe.com`, `byseraguci.com`, `bysesayeveum.com`,
`gn1r5n.org`…). Cinco pasos, sin navegador:

1. `GET /api/videos/<code>/embed/details` → `embed_frame_url` (el host del frame
   cambia; la API vive en el host del frame).
2. `GET …/embed/settings` → si el vídeo exige captcha.
3. `POST …/embed/captcha` → reto proof-of-work.
4. `POST …/embed/captcha/verify` → token.
5. `POST …/embed/playback` → payload AES-256-GCM con el `.m3u8`, del que se elige
   la mejor variante.

## Activación

Tres vías, ninguna obligatoria:

1. **Pedir polaco**: con `?lang=pl` (o `pl` en la config del addon) los tres se
   suman solos a la resolución, aunque el usuario no haya elegido proveedores.
   Controla esto `STREAM_POLISH_ON_DEMAND` (`0` lo desactiva).
2. **Explícita**: `STREAM_PROVIDERS=…,vestroiakr,bajeczki24,archiveorg`,
   `?providers=…` en `/[config]/stream/…`, o el selector web (aparecen como
   «Condicional»).
3. **Por ID propio**: `vestroiakr:<slug>`, `bajeczki24:<slug>`, `archiveorg:<id>`
   se resuelven directamente, sin búsqueda.

`POLISH_CATALOGS = ['vestroiakr', 'bajeczki24', 'archiveorg']` en `src/index.js` es
la lista que usa la vía 1; los tres están en `CONDITIONAL_PROVIDERS` y
`providerRegistryIssues()` no reporta nada.

## Plomería de idioma

- `src/languages.js`: `pl: ['pl', 'polish', 'polaco', 'polski', 'polsku', 'pol']`.
- `src/presentation.js`: etiquetas «polski»/«polaco» en el nombre del stream.
- `src/provider-common.js` y `src/fourmovie.js`: `polish → pl` en los mapas de
  idioma de metadatos.
- `public/app.js`: `pl` está entre los idiomas de la interfaz.
- `tests/hardening.test.js`: exige que los tres catálogos sigan siendo
  condicionales (nunca activos por defecto).

## Pruebas

| Archivo | Qué cubre | Tests |
| --- | --- | --- |
| `tests/polish-providers.test.js` | Vestroia (feed, tabla de episodios, casado) y Bajeczki24 (sitemap, slug, episodio) de punta a punta | 15 |
| `tests/byse.test.js` | protocolo Byse completo (details → settings → captcha PoW → playback AES-GCM) | 10 |
| `tests/archiveorg.test.js` | licencia, idioma, mediatype, título/año exactos, solo películas | 14 |

## Lo que NO hay (y por qué)

- **Veev** (`veev.to`): Vestroia lo publica como respaldo, pero no hay extractor
  público verificado; se ignora en lugar de entregar un embed.
- **cda.pl, fanfilm, ekino-tv, zalukaj, iitv, polsatboxgo, vod.tvp.pl**: no están
  implementados en este repo. El índice de canales del proyecto de referencia
  (Alfa, 253 canales revisados el 2026-12-27) tampoco trae ninguno polaco, así que
  no hay código que portar: harían falta sitios y rutas nuevas.
- **`seriesmetro`**: el nombre engaña, **no es polaco**; publica audio
  Latino/Castellano y por eso vive entre los latinos (`src/seriesmetro.js`).
- **`byse.js`** no aparece como proveedor en el selector: es extractor de hosts.

## Si algún día hay que añadir otro polaco

1. Nuevo `src/<id>.js` con `resolve<Id>(type, rawId, opts)` que devuelva streams
   del contrato del repo (`name`, `title`, `url`, `behaviorHints`).
2. Registrar en `src/provider-registry.js` (`PROVIDER_REGISTRY` +
   `CONDITIONAL_PROVIDERS`, **no** en `DEFAULT_PROVIDER_IDS`) y en
   `src/resolve.js` con su nota de uso.
3. Añadir el id a `POLISH_CATALOGS` si debe auto-activarse al pedir `pl`.
4. Selector web (`public/app.js`, `status: 'conditional'`), `manifest.json`
   (alias/URL propia) y `docs/`.
5. Fixtures locales en `tests/`; `npm run verify` debe quedar en verde.
