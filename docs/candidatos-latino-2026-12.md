# Candidatos de proveedores castellano/latino (diciembre 2026)

Estado tras añadir **Hackstore** (`hackstore.mx`, id `hackstore`). Solo se marca como
«verificado» lo que se comprobó contra el sitio real en esta sesión.

## Integrado en esta entrega

| Proveedor | Dominio | Vía | Estado |
|---|---|---|---|
| MovieMaster | demo.moviemaster.lat | `/api/suggest` → ficha con `data-pass` → `/api/player-pass` → `{papi}/embed` (PM_UI) → `/servers` → `/video` | **Verificado el 2026-12-26**: Matrix (13 servidores, HLS 720p), Endgame (480p), Spider-Verse (720p), Loki S1E1 (1080p), Attack on Titan S1E1 (1080p) y Prison Break S1E2 (720p), todas `200 application/vnd.apple.mpegurl` sin cabeceras |
| PelisPlusHD | pelisplushd1.ws | `/?s=` → ficha con `data-server` (base64) → `/serie/<slug>/temporada/<n>/capitulo-equivalente` → `nupload` → `sjN.ibra.lat` | **Verificado el 2026-12-26 desde el runner**: Matrix (2 streams, 2,9 s) y Prison Break S01E02 (2 streams) con `200 application/vnd.apple.mpegurl` |
| RePelis24 | repelis24.pm | `/wp-json/wp/v2/search` → ficha con `postid` → `admin-ajax` `doo_player_ajax` → `nupload` | **Verificado el 2026-12-26**: Matrix y Prison Break S01E02 por el mismo CDN (`sjN.ibra.lat`) |
| ~~PlayLatinSRC~~ | playlatinsrc.co | `/custom/{movie\|serial}/<imdb>` + `POST /api/resolve` | **Retirado**: los CDN (dropcdn/supercdn/fastream) devuelven 403 con cualquier cabecera o cookie; el token va atado al reproductor, no al servidor |
| Hackstore | hackstore.mx | `wp-api/v1` (search + player), motor de LaMovie | Verificado: búsqueda devuelve posts, player devuelve embeds `latino - inglés` (vimeos, videoapp, voe) |

## Verificados como API compatible con el motor existente

| Proveedor | Resultado de la comprobación | Acción |
|---|---|---|
| Cinemitas | `cinemitas.com/wp-api/v1/search` → HTTP 500 | No integrado; reintentar más adelante |

## Candidatos pendientes (no integrados)

| Proveedor | Motivo | Próximo paso |
|---|---|---|
| ~~PlayLatinSRC~~ | Retirado (403 irresoluble en su CDN) | Hecho |
| SeriesMetro | Mismo ecosistema latino que Hackstore; trembed + admin-ajax (esencial-providers) | Localizar dominio vigente y comprobar `wp-api` |
| Magis VOD | Sesión anónima de dispositivo; URLs directas del CDN (esencial-providers) | Evaluar coste de sesión antes de integrar |
| Peliculify, Noveleria, Pelis4Du, SeriesLatino, DoDoPlay, MetaVidrios | Listados en repos públicos de add-ons latinos; sin verificar | Sondear dominio y API |
| Lat-Add, Nuve+, Peerflix, Duckstreams | Add-ons de Stremio (no scrapers web) | Fuera de alcance del motor HTTP actual |

## Sondeados en esta ronda (2026-12-26, desde el runner)

Vivos pero sin cadena aprovechable: `fuegocine.com` (sin reproductor en el
HTML), `pelisplus.lat` (página de incautación de ACE), `repelisplus.lat`/
`repelisplus.my` (`/ver/<slug>` sin reproductor accesible), `pelisxd.com`
(410), `magistv24.com` (`?trembed=` → `fastream.to`, que da 403 igual que
PlayLatinSRC), `homecine.to` y `cinecalidad.my` (Tema WordPress, sin
reproductor en el HTML servido al runner), `unlimplay.com` y `poseidonhd2.co`
(ya integrados como proveedor; este barrido confirma que responden 200).
Muertos o con WAF de datacenter: `cuevana3.ai`, `cuevana3i.tv`, `pelisgratis.tv`,
`gnula.nu`, `lamovie.co`, `pelispanda.tv`, `hackstore.tv`, `pelis182.com`,
`verpelis.plus`, `repeliscity.com`, `monopeliculas.com`, `pelisflixhd.com`,
`latino-series.com`, `cinehoy.online`, `repelishd.blog` (challenge de
Cloudflare), `jkanime.net` (challenge de Cloudflare), `serieslatino.tv`
(aparcado), `pelismart.tv` (redirige a `magistv24.com`), `megadede.xyz`
(aparcado).

## Sondeados en esta ronda y descartados (2026-12-26, desde el runner)

Se probaron once dominios con un sondeo real (`fetch` desde GitHub Actions):
ficha, buscador y cadena del reproductor. Resultado:

| Sitio | Idioma | Qué devolvió de verdad | Veredicto |
|---|---|---|---|
| LocoPelis (`locopelis.com`) | es | La cadena **funciona**: ficha → `/player/index.php?h=…` → loader → `POST api.php` → embed. Pero los dos reproductores acaban en **Byse** (`byseqekaho.com`) y en **my3cloud.com** (DoodStream sin `pass_md5`): el resolutor de Byse devuelve `[]` desde IP de centro de datos y el de Dood no encuentra el flujo nuevo | No entra: el catálogo es bueno, los hosts no |
| cue3.net | es | Buscador **falso**: `?s=matrix`, `?s=el padrino` y `?s=clayface` devuelven la misma lista de novedades. Las fichas sí traen embeds firmados (`/embed/video/<id>?expires=…&signature=…`) que abren voe/streamtape/luplaylu | No entra sin buscador (habría que casar por slug sobre el sitemap) |
| cuevan.net | es | Mismo motor y mismo buscador falso; embeds firmados a `luplaylu.com` y voe | Igual que cue3 |
| voe.sx (host) | — | La página `/e/<code>` **redirige por JS** a un espejo rotativo (`brittanytotalunder.com`) que sí trae la LUT moderna del player | Dato útil: `extractVoe` ya sigue ese salto |
| cuevana3u.lat | es | Ficha sin reproductores en el HTML: solo tráiler de YouTube y SDKs de push | No |
| cuevana3tv.org | es | Ficha de 8 s con el buscador funcionando pero sin embeds en el HTML | No |
| yetipelis.net / .com | es | HTTP 522 (Cloudflare sin origen) | No |
| cinemitas.com | es | No resuelve el dominio | No |
| pelispedia.tv | es | No resuelve el dominio | No |
| repelis.live | es | Portada 401, buscador sin fichas | No |
| devideosrc.co | de | Misma familia que PlayLatinSRC (mismo `/custom` + `/api/resolve`), pero su catálogo es alemán | Fuera de alcance |

## Notas

- El repo `esenciable/esencial-providers` (Nuvio) usa `hackstore2.com` con API nativa
  `/api/rest/...`. En esta sesión la ruta `hackstore.mx/wp-api/v1` fue la que respondió;
  se eligió por ser la que coincide con el motor ya probado del proyecto.
- Los embeds «latino - inglés» son audio dual; se etiquetan como Latino (idioma preferido).
- Configurable con `HACKSTORE_BASE` si el dominio cambia.
