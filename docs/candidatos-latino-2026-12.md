# Candidatos de proveedores castellano/latino (diciembre 2026)

Estado tras añadir **Hackstore** (`hackstore.mx`, id `hackstore`). Solo se marca como
«verificado» lo que se comprobó contra el sitio real en esta sesión.

## Integrado en esta entrega

| Proveedor | Dominio | Vía | Estado |
|---|---|---|---|
| MovieMaster | demo.moviemaster.lat | `/api/suggest` → ficha con `data-pass` → `/api/player-pass` → `{papi}/embed` (PM_UI) → `/servers` → `/video` | **Verificado el 2026-12-26**: Matrix (13 servidores, HLS 720p), Endgame (480p), Spider-Verse (720p), Loki S1E1 (1080p), Attack on Titan S1E1 (1080p) y Prison Break S1E2 (720p), todas `200 application/vnd.apple.mpegurl` sin cabeceras |
| PlayLatinSRC | playlatinsrc.co | `/custom/{movie\|serial}/<imdb>` + `POST /api/resolve` | **Verificado el 2026-12-26 desde el runner**: película (`tt0137523`) y episodios (`tt0944947:1:1`, `tt0108778:2:3`, `tt0903747:1:1`) devuelven sources latino de dropload/supervideo y el `master.m3u8` responde 200 `application/vnd.apple.mpegurl` con su `RESOLUTION=` |
| Hackstore | hackstore.mx | `wp-api/v1` (search + player), motor de LaMovie | Verificado: búsqueda devuelve posts, player devuelve embeds `latino - inglés` (vimeos, videoapp, voe) |

## Verificados como API compatible con el motor existente

| Proveedor | Resultado de la comprobación | Acción |
|---|---|---|
| Cinemitas | `cinemitas.com/wp-api/v1/search` → HTTP 500 | No integrado; reintentar más adelante |

## Candidatos pendientes (no integrados)

| Proveedor | Motivo | Próximo paso |
|---|---|---|
| ~~PlayLatinSRC~~ | Integrado en `src/playlatinsrc.js` (ver arriba) | Hecho |
| SeriesMetro | Mismo ecosistema latino que Hackstore; trembed + admin-ajax (esencial-providers) | Localizar dominio vigente y comprobar `wp-api` |
| Magis VOD | Sesión anónima de dispositivo; URLs directas del CDN (esencial-providers) | Evaluar coste de sesión antes de integrar |
| Peliculify, Noveleria, Pelis4Du, SeriesLatino, DoDoPlay, MetaVidrios | Listados en repos públicos de add-ons latinos; sin verificar | Sondear dominio y API |
| Lat-Add, Nuve+, Peerflix, Duckstreams | Add-ons de Stremio (no scrapers web) | Fuera de alcance del motor HTTP actual |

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
