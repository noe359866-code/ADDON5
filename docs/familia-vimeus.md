# Familia Vimeus (inventario, diciembre 2026)

Vimeus (`vimeus.net`) es un reproductor de embeds por TMDB/IMDb que exige `view_key`.
Sus embeds suelen enlazar a **vimeos.net** (hoster JWPlayer empaquetado).
Este documento lista los proyectos públicos de GitHub que lo usan. Solo se marca como
«verificado» lo que se comprobó en esta sesión.

## Dominios y formatos

| Elemento | Valor | Notas |
|---|---|---|
| Embed película | `https://vimeus.net/e/movie?tmdb=<id>&view_key=<key>` | `view_key` obligatorio por documentación |
| Embed serie | `https://vimeus.net/e/serie?tmdb=<id>&se=<n>&ep=<n>&view_key=<key>` | |
| Listados | `https://vimeus.net/api/listing/{movies,series,animes,episodes}` | Requieren `X-API-Key` |
| Hoster de los embeds | `vimeos.net/embed-<id>.html` | JWPlayer empaquetado (P.A.C.K.E.R.) |
| Dominio inválido | `vimeus.com` | Aparece en muchos repos; el propio README de Vumies lo marca como no válido para embeds |

**Verificado hoy:** `vimeus.net/e/movie?tmdb=550` responde con la página del título
(«El club de la pelea»). El texto extraído no muestra los enlaces del reproductor, así que
no se confirmó extracción HLS de punta a punta.

## Proyectos de la familia

### Del propio usuario (`noe359866-code`)

| Repo | Qué es | Estado |
|---|---|---|
| `vimeus-streamer` | Backend de Stremio y Kodi para Vimeus (Cloudflare Worker `worker.js`) y addon Stremio en `stremio/` (Render) con VidCore, Chillflix y NekoWatch | `main` sin archivos visibles; el contenido está en `arena/199aa108-vimeus-streamer`. Tiene una `VIEW_KEY` por defecto en el código |

### Addons y plugins que consumen Vimeus

| Repo | Tipo | Qué aporta |
|---|---|---|
| `loladdons/vimeus` | Plugin Nuvio (`latinuvio-vimeus` v1.0.1, autor latinokodi) | `index.js` empaquetado con resolvers de Vimeus, Vimeos, Filemoon, StreamWish, VOE y ok.ru |
| `latinokodi/stremio-http-latino-free` | Addon Stremio HTTP latino | `providers/vimeus.js` generado (2026-05-15) |
| `camilog117/vimeus_stremio_addon` | Addon Stremio | Descripción: consume la API de Vimeus. Sin código visible (solo LICENSE) |
| `Fgarrido98/nuvio-official-plugins` | Colección de plugins Nuvio | `providers/vimeus.js` |
| `pirs02/Nuvio-Repack-Latam` | Colección Nuvio latino | `providers/vimeus.js` (usa crypto-js) |
| `juampi20/providers` | Colección Nuvio («Chester Providers» v1.3.0) | `src/vimeus/SPEC.md`: TMDB → `vimeus.com/e/...&view_key=`. Incluye además hackstore, lamovie, cinecalidad, cinemitas, seriesmetro, embed69, megadede, entrepeliculas |
| `mis-aplicaciones/webloshel` | Adapter JSON (`vimeus_http`) | `json/vimeus.json` con base `vimeus.com` y resolutor `vimeus_embed_resolver` |
| `Litdemonick/prism-plus` | Extensión InkaPelis | `servidores/vimeus.ts` lee `embeds[{url,lang,quality,server}]` de la página; los enlaces son de vimeos.net |

### Apps web y reproductores

| Repo | Qué aporta |
|---|---|
| `stevndrz/Canal` | App Next.js; `src/lib/catalog/vimeus.ts` (listados latinos con clave de servidor); `docs/VIMEUS-JUNTOS.md` |
| `d1sco666/Entertainment-Room-666` | App Vite; selector Vimeus / CineSrc / Vidstuck / Zxcstream; `src/utils/vimeus.ts` |
| `Ulises-Perez/vumies` | App Deno; reproductor Vimeus en iframe; proxy de listados con `VIMEUS_API_KEY` en servidor |
| `dariorea/drmovies` | Frontend con `VimeusPlayer.tsx` |
| `piposeimandi/CineJuanita` | App Android; `NavigationPolicy.kt` permite vimeus.net; `docs/allowed-domains.md` |
| `andrespar2/ParMovies` | Descargador Windows (Python) para enlaces de Vimeus; base `vimeus.com` |

### Catálogos y menciones secundarias

| Repo | Motivo |
|---|---|
| `tvboxram27-star/vod-json` | Catálogo JSON «Vod Vimeus» (`catalog.json`, ~339 KB); subtítulos de `vimeos.net`, algunas fuentes externas |
| `viptv-org/vsources` | Auditoría de reparaciones que menciona vimeus.com |
| `lightningstudiosx/lightningstudiosx.github.io` | Ficheros `webling` que mencionan vimeus.com |
| `Kinoraaa/Kinora`, `TecTroncoso/Scrap-Peliculas`, `F1oxyz/movieApp`, `voidt24/IFX`, `sebasBetancourt/streaming`, `lebubbles/Nkaplayer`, `iumansam/Lol-nova`, `jostinsantos/lolapp`, `Kokuuuuuun/kokuuuuuun`, `Near2k23/Mira` | Mencionan vimeus en código o docs; no revisados a fondo |

Se descartaron resultados de búsqueda ajenos (texto OCR, tipografías y el liceo «Vimeu»).

## Relación con Raptor

- Raptor ya tiene `vimeos` y `videoapp` en `DISABLED_SOURCE` (`src/resolve.js`). Motivo
  documentado en el README: los reproductores públicos mostraron «La sesión del reproductor expiró».
- `src/hostextract.js` sí incluye un extractor de Vimeos (JWPlayer empaquetado).
- Hackstore devuelve embeds de **vimeos.net** y **videoapp.zip** (verificado en su player).
  Esos embeds dependen de la misma cadena retirada. La extracción en vivo no se verificó.
- Para integrar Vimeus habría que: (1) decidir la `view_key` (la pública del proyecto
  `vimeus-streamer` o una propia), (2) comprobar el HLS final con un embed real y
  (3) quitar `vimeos`/`videoapp` de `DISABLED_SOURCE` solo si la prueba pasa.

## Riesgos

- Las claves de vista y de API aparecen en código público de varios repos. Vimeus indica
  que `view_key` es un parámetro público de embed, pero las claves de listado (`X-API-Key`)
  no deben publicarse.
- Varios proyectos son réplicas del mismo código. El estado real de cada uno no se probó.

## Integración en Raptor (proveedor `vimeus`)

- Módulo: `src/vimeus.js`, id `vimeus:` (`vimeus:tt…` o `vimeus:tmdb…`), registrado en `EXTRA_PROVIDERS` y en `STREAM_PROVIDERS` por defecto.
- Flujo: `/e/movie|serie` → bloque `text/json id=data` → `embeds` Latino/Castellano → `extractHostStream` (vimeos/StreamWish, VOE, FileMoon…).
- **Solo entrega medios compatibles con Stremio:** HLS, MP4, MKV, WEBM y M4V. Se descartan DASH (`.mpd`), TS, páginas y enlaces sin extensión. El filtro se aplica al URL final del extractor.
- Variables: `VIMEUS_VIEW_KEY` (por defecto, la clave de embed de vimeus-streamer) y `VIMEUS_BASE`.
- Excluido: `vod-json` (47 enlaces, todos rumble.com, no reproducibles como HLS/MP4/MKV).
- Verificado con tests simulados (7 casos, incluido el rechazo de DASH). No probado en vivo: el sandbox no tiene salida a vimeus.net.
- **Extractor Vimeos reforzado (dic-2026)** tras comparar Kinora, liss-tv, drmovies,
  Anonimo-00/MiPlugin, latinuvio-V2 y Pelicuals: el guard acepta las dos formas de
  grant (`XVSPlaybackGuard.create` y `CONFIG.pgRuntimeGrant`) y el payload
  `VIDAPI_CF_STREAM_RESPONSE.data.stream_urls`; el POST lleva las cookies del GET
  (sesión), hay hasta 3 rondas si la respuesta trae otro formulario, se sigue un
  embed anidado en páginas intermedias y el GET del gate no lleva Referer
  `vimeos.*` (el POST respondería vacío). El proveedor `vimeus`, `pelispanda` y el
  motor wp-api (`lamovie`/`cinecalidad`/`hackstore`) activan el guard
  (`allowVimeosGuard`) y propagan la cabecera `X-XVS-Playback` al stream vía
  `proxyHeaders`. PelisPedia ya lo activaba en su ruta `/vidurl/`; ahora también
  en la directa.
