# Proveedores polacos

Inventario de todo lo polaco que hay hoy en el addon: **4 proveedores**, dos
extractores propios de sus reproductores (Byse y CDA) y la plomería de idioma que
los activa sola cuando se pide audio polaco. Todo condicional: nada de esto entra
en la lista por defecto.

## Los 4 proveedores

| ID | Sitio | Catálogo | Rutas aceptadas | Reproductor | Estado | Base |
| --- | --- | --- | --- | --- | --- | --- |
| `vestroiakr` | `vestroiakr.blogspot.com` | películas, series y dibujos (Blogspot) | IMDb/TMDb (feed de Blogger), `vestroiakr:<slug>`, URL del post; series con `:temporada:episodio` | Byse, FileMoon y Veev (`extractVeev`, respaldo de Byse) | condicional | `VESTROIAKR_BASE` |
| `bajeczki24` | `bajeczki24.pl` (estático) | películas, seriales y dibujos | `bajeczki24:<slug>`, URL de ficha; sin buscador: casa el título contra el sitemap | Byse | condicional | `BAJECZKI24_BASE` |
| `archiveorg` | `archive.org` | solo películas polacas con licencia CC/dominio público | `archiveorg:<identifier>`, `https://archive.org/details/<id>`; con IMDb/TMDb exige título (y año) exactos | MP4/MKV alojados en Archive | condicional | `ARCHIVE_ORG_BASE` |
| `cdapl` | `cda.pl` / `ebd.cda.pl` | películas (y cualquier vídeo suelto) | `cdapl:<id>`, URL `/video/<id>/…`, `ebd.cda.pl/<W>x<H>/<id>`; con IMDb/TMDb de película busca por título | CDA (player propio) | condicional | `CDAPL_BASE` |

Con un IMDb/TMDb genérico los cuatro reintentan con el **título en polaco**
(`withLocalizedTitleInfo(..., { titleLanguage: 'pl-PL' })` de `src/titleinfo.js`:
TMDB con `language=pl-PL` si hay token, si no Nuvio pl-PL, validado por
IDs/año) cuando el primer pase con el título internacional de Cinemeta no
casa. Sin ese reintento ninguno resolvía por ID genérico: los slugs y posts
están en polaco («Kevin sam w domu») y CDA.pl pedía el alias de Nuvio en
español. Regresión en `tests/polish-localized.test.js`. Con el ID propio, el
slug o la URL no se pide ningún alias (no hace falta).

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
- **`cdapl`** (`src/cdapl.js`): el catálogo polaco más grande. Con id propio o URL
  resuelve sin buscar; con IMDb/TMDb de película consulta `/?q=` y casa por
  cobertura de tokens + año (umbral 70); con IMDb/TMDb de **serie** devuelve `[]`
  con traza, porque cda.pl publica cada episodio como vídeo suelto y su buscador
  no expone temporada/episodio de forma fiable. Descarta premium, geobloqueo y
  DASH.
- **`archiveorg`** (`src/archiveorg.js`): filtra `mediatype=movies`, idioma `pl` y
  `licenseurl` CC/PD explícita; solo MP4/MKV y solo películas (series y episodios
  devuelven `[]`). La licencia es una declaración del upload, no una auditoría de
  derechos.

## Extractores de los reproductores

- **Byse** (`src/byse.js`): Vestroia y Bajeczki24.
- **CDA** (`extractCda` en `src/hostextract.js`): el player de cda.pl y de
  cualquier agregador que lo embeba (ekino-tv, fanfilmy…). Cadena de yt-dlp:
  `/video/<id>/vfilm` → `player_data={…}` → fichero ofuscado (`_XDDD…`, rot13) →
  calidades alternativas por JSON-RPC `videoGetLink`. El extractor declara
  `format` (`MP4`/`HLS`): el CDN de CDA usa rutas como `<id>.mp4/upstream`,
  donde la extensión queda en medio y la detección por sufijo no la veía, así
  que `cdapl` descartaba el único medio del vídeo y devolvía `[]`. Premium
  («dostępny dla użytkowników premium»), geo («niedostępny w Twoim kraju») y los
  `.mpd` (DASH) se siguen descartando a propósito.
- **Veev** (`extractVeev`): ya no se ignora; es el respaldo de Byse en los posts
  antiguos de Vestroia.

## Detalle de Byse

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

**Muro para datacenter**: desde IP de centro de datos (GitHub Actions, 2026-12-26)
el WAF de Byse corta los `POST` de `captcha` y `playback` con 403 de nginx. El
protocolo está completo y los tests lo cubren con fixtures, pero **sin medios
verificados no se entrega nada**: la política del addon prohíbe devolver el embed
pelado. Por eso `vestroiakr` y `bajeczki24` dan `[]` cuando el addon corre en un
servidor; desde la IP doméstica del usuario final Byse sí responde. Es el mismo
muro medido en `iitv.info`.

## Activación

Tres vías, ninguna obligatoria:

1. **Pedir polaco**: con `?lang=pl` (o `pl` en la config del addon) los cuatro se
   suman solos a la resolución, aunque el usuario no haya elegido proveedores.
   Controla esto `STREAM_POLISH_ON_DEMAND` (`0` lo desactiva).
2. **Explícita**: `STREAM_PROVIDERS=…,vestroiakr,bajeczki24,archiveorg`,
   `?providers=…` en `/[config]/stream/…`, o el selector web (aparecen como
   «Condicional»).
3. **Por ID propio**: `vestroiakr:<slug>`, `bajeczki24:<slug>`, `archiveorg:<id>`
   se resuelven directamente, sin búsqueda.

`POLISH_CATALOGS = ['vestroiakr', 'bajeczki24', 'archiveorg', 'cdapl']` en
`src/index.js` es la lista que usa la vía 1; los cuatro están en
`CONDITIONAL_PROVIDERS` y `providerRegistryIssues()` no reporta nada.

## Plomería de idioma

- `src/languages.js`: `pl: ['pl', 'polish', 'polaco', 'polski', 'polsku', 'pol']`.
- `src/presentation.js`: etiquetas «polski»/«polaco» en el nombre del stream.
- `src/provider-common.js` y `src/fourmovie.js`: `polish → pl` en los mapas de
  idioma de metadatos.
- `public/app.js`: `pl` está entre los idiomas de la interfaz.
- `tests/hardening.test.js`: exige que los cuatro catálogos sigan siendo
  condicionales (nunca activos por defecto).

## Pruebas

| Archivo | Qué cubre | Tests |
| --- | --- | --- |
| `tests/polish-providers.test.js` | Vestroia (feed, tabla de episodios, casado) y Bajeczki24 (sitemap, slug, episodio) de punta a punta | 15 |
| `tests/byse.test.js` | protocolo Byse completo (details → settings → captcha PoW → playback AES-GCM) | 10 |
| `tests/archiveorg.test.js` | licencia, idioma, mediatype, título/año exactos, solo películas | 14 |
| `tests/cdapl.test.js` | CDA (player_data, ofuscación, JSON-RPC de calidades, ruta `.mp4/upstream`), Veev (diccionario, `/dl`), `cdapl` de punta a punta y casado del buscador | 16 |

## Lo que NO hay (y por qué)

- **fanfilm, ekino-tv, zalukaj, iitv**: no implementados. Los dos primeros son
  sobre todo *envoltorios* de CDA; ahora que existe `extractCda`, añadirlos es
  sobre todo descubrir su buscador y su ficha, y eso no se puede verificar desde
  este entorno (sin salida a los sitios). Se harán con sonda real.
- **polsatboxgo, vod.tvp.pl, player.pl**: DRM (Widevine/PlayReady). No hay medio
  directo que entregar; quedan fuera por diseño, no por falta de tiempo.
- **Veev**: implementado. Si su página cambia el nombre de la variable `fc`/`_vvto`,
  el extractor devuelve `null` en vez de un enlace inventado.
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
