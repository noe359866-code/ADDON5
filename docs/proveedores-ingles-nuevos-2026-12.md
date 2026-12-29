# Proveedores ingleses nuevos (wolftv / zxcstream / movigato / candlestream)

Reconocimiento 2026-12-29 (Doctor `52435911616`, `52436063533`, `52436232033`,
`52436384001`, `52436558346`, `52436707848`, `52436862829`, `52437016412`).
El run `52437217560` no arrancó: la cuenta de GitHub tiene un problema de
facturación («recent account payments have failed / spending limit»), así que
las comprobaciones pendientes quedan para cuando el Doctor vuelva.

## CandleStream (`candlestream.xyz`) — IMPLEMENTADO (`src/candlestream.js`)

- Por defecto, como el resto de agregadores por TMDB verificados en vivo.
- Vía utilizada: `GET /api/hdhub-streams?type=movie&id=<tmdb>&imdbId=<tt…>`
  (con `x-candlestream-client: web`), que devuelve ficheros directos
  (MKV/MP4/HLS, R2 presignados) mezclados con señuelos de donación/Discord
  que se descartan. Verificado en vivo: TMDB 550 entregó un MKV 1080p
  (dual Hindi+English; con varios idiomas no se declara `audioLanguage`).
- Su servidor propio «Candle» (`/api/candle-source?…&api=ophim|hollymoviehd|…`,
  lista `W_DEFAULT_CANDLE_PROVIDER_APIS` en el bundle) no respondió desde
  IPs de datacenter ni con la cabecera de cliente ni con 60 s de margen; la
  sonda con sesión (cookies de `player-source` + player v2, DIAG40) quedó
  sin ejecutar por la facturación de GitHub. Si se confirma que responde con
  cookies/sesión, se puede añadir como segunda vía.

## Movigato (`movigato.lol`) — recon avanzada, sin implementar

- Catálogo TMDB propio; metadatos por `GET /api/title/{type}/{id}` y
  episodios por `GET /api/season/{id}/{n}` (sin fuentes).
- El reproductor es un iframe a `https://1337embed.wtf/embed/{movie/{id}|series/{id}/{s}/{e}}`
  (`PLAYER` en su bundle; postMessage `anigato-embed`).
- Dentro de 1337embed hay endpoints `/api/watch/…?fast=1`, `/api/stream/…`
  y `/api/gate`; el CDN de segmentos es `totallynotsegments.site`. Falta
  sondear la respuesta de `/api/watch` (DIAG40 no llegó a correr) para
  cerrar la extracción; no se implementa a ciegas.

## Zxcstream (`zxcstream.com`) — servidores conocidos, reproductor opaco

- SPA que sirve los embeds de terceros. Lista en su bundle (plantillas):
  principal `https://vidstuck.cc/embed/movie/<tmdb>` (+ `/embed/tv/<id>/<s>/<e>`),
  copia I `https://zxcstream.cc/player/movie/<tmdb>`,
  copia II `https://vidbolt.st/movie/<tmdb>`.
- `vidstuck.cc/embed/movie/550` responde 200 pero es un shell Next.js con
  strings ofuscados (`_0x…`): en 6,4 MB de bundles no hay ni una ruta
  `/api/` en claro ni `.m3u8`; las llamadas van por un wrapper `fetch`
  con URLs construidas desde arrays decodificadores. Pendiente: decodificar
  el array del chunk del reproductor (intento en VM incluido en DIAG40, sin
  ejecutar) o aceptar que no es extraíble sin navegador.

## WolfTV (`wolftv.st`) — bloqueado desde datacenter

- Next.js por TMDB (`/watch/play/movie/<tmdb>`); su servidor es VidBolt.
- `wolftv.st` y `vidbolt.st` no responden al fetcher desde IPs de
  datacenter (ni con cabeceras de navegador): sin cadena verificable no se
  implementa. Si el addon corre en IP residencial, habría que rehacer el
  reconocimiento allí.

## Revisión de proveedores ingleses existentes (Doctor `52435196440`)

- **CinemaOS: corregido** (`ba90f49`). Ignoraba el deadline compartido del
  addon: su presupuesto propio de 15 s (directo ∥ Jina reader + reintento
  browser) siempre moría como «proveedor lento descartado (>9000 ms)».
  Ahora usa `providerDeadlineAt`/`leftMs` y el reintento solo corre si
  quedan ≥2,5 s. La vía Jina sigue siendo lenta: puede entregar en el
  Doctor (deadline ≥12 s) pero rara vez dentro del tope del addon (8,5 s).
- **SevenMovies**: timeouts al servicio externo `enc-dec.app` (lento desde
  datacenter). El proveedor ya acota por deadline; no hay cambio de código.
- **PoseidonHD**: 522 de StreamWish; misma retención ya documentada para la
  familia Sunny (no es un fallo de cadena nuevo).
- **MovieBox / OfficialMovieBox / VidSrc / CineSrc / Mapple / FrameXTV**:
  «sin fuentes directas» consistentes desde el Doctor, coherentes con el
  bloqueo por IP de datacenter de esos sitios; sin defecto de código
  evidenciado en la revisión, no se tocaron.
- **MovieNerds**: sin resultados sin `TMDB_TOKEN` (por diseño).
- Sin problemas: SvStream, 4Movie, Cyneva, VidPrime, VixSrc, MoanaTV,
  Kaizoku y CineJoy entregan directos en el Doctor.
