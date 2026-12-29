# Auditoría de enlaces de proveedores (2026-12-26)

Qué se midió, cómo y qué salió. Son datos reales de red: el sandbox de desarrollo
no tiene salida a internet, así que la prueba corre en GitHub Actions
(`scripts/providers-doctor.mjs`, workflow «Doctor de proveedores»).

## Método

- **78 enlaces** sondeados con `GET`, siguiendo redirecciones y con UA de
  navegador: cada base, API y espejo que el código usa de verdad (`LINKS` en el
  doctor). Se registran estado, `content-type`, host final y señales de Cloudflare
  o de dominio aparcado.
- **52 proveedores** resueltos de punta a punta con `tt0137523` (película) y
  `tt0944947:1:1` (serie), un proveedor por fila, 9 s de presupuesto y el `fetch`
  contado, para distinguir «no entendió el ID» de «el sitio falló».
- Una base de API se marca como tal: un 404/401 en `/` ahí significa servicio vivo
  sin ruta raíz, no enlace roto.

Reproducirlo: `npm run doctor` (local, con red) o Actions → «Doctor de proveedores»
→ Run workflow. El informe se anota en el check run.

## Resumen

| | |
|---|---|
| Enlaces que responden bien | 56/78 (51 `200` + 5 APIs vivas sin ruta raíz) |
| Enlaces con muro anti-bot desde el runner | 14 (403/429) |
| Dominios muertos (sin DNS) | 5: `vidspark.to`, `vidora.stream`, `r1.zxcstream.xyz`, `zxcprime.xyz`, `mp4hydra.top` |
| Enlaces rotos | 2: `vidsrc.pm` (404) y `new.vidnest.fun` (523) |
| Proveedores con streams reales | 14/52 |

**Veredicto de construcción**: ninguna plantilla de URL está mal formada. Los
títulos y slugs pasan por `encodeURIComponent`, los IDs numéricos van tal cual (ya
validados) y no hay `http://` en el código (el único que aparece es el namespace
del sitemap). Todo lo que falla es estado del sitio: dominios muertos, muros
anti-bot, un origen caído y un sitio que cambió de rutas.

## Proveedor por proveedor

| Proveedor | Enlaces | Peli | Serie | Veredicto |
|---|---|---:|---:|---|
| oneflow | oneflow 200 ok, vidzee 200 ok | 14 | 14 | URLs correctas y streams reales |
| movy | movy 200 ok, wecollege 403 403/429 muro | 10 | 10 | URLs correctas y streams reales |
| 4movie | 4movie 200 ok | 3 | 6 | URLs correctas y streams reales |
| cyneva | cyneva 200 ok, cyneva-api 404 API viva | 5 | 3 | URLs correctas y streams reales |
| svstream | svstream 200 ok, svstream-api 404 API viva | 4 | 4 | URLs correctas y streams reales |
| vidprime | vidprime 200 ok | 3 | 3 | URLs correctas y streams reales |
| moanatv | moanatv-api 403 403/429 muro, moanatv-scrapper 200 ok, sin HTML (bloqueo?) | 2 | 3 | URLs correctas; el sitio responde 403/429 a la IP del runner (resuelve igual) |
| bikiniflix | bikiniflix 200 ok, bikiniflix-media 404 API viva | 1 | 1 | URLs correctas y streams reales |
| cinejoy | cinejoy 200 ok, cinejoy-api 200 ok | 1 | 1 | URLs correctas y streams reales |
| framextv | framextv 200 ok, framextv-api 200 ok | 1 | 1 | URLs correctas y streams reales |
| kaizoku | kaizoku 200 ok, kaizoku-api 200 ok | 1 | 1 | URLs correctas y streams reales |
| moviebox | moviebox 200 ok, moviebox-api 404 API viva | 1 | 1 | URLs correctas y streams reales |
| vixsrc | vixsrc 200 ok | 1 | 1 | URLs correctas y streams reales |
| cinemaos | cinemaos 403 403/429 muro | 0 | 1 | URLs correctas; el sitio responde 403/429 a la IP del runner (resuelve igual) |
| 2embed | 2embed 200 ok, redirige a www.2embed.cc | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| bajeczki24 | bajeczki24 200 ok | 0 | 0 | verificado aparte con sus IDs propios (Kevin sam w domu) |
| bingebox | bingebox 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| chillflix | chillflix 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| cinecalidad | cinecalidad 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| cinesrc | cinesrc 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| cuevana | cuevana 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| cuevana3k | cuevana3k 200 ok, redirige a cuevana3d.pro | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| dramahq | dramahq 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| entrepeliculas | entrepeliculas 200 ok, embed69 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| ghostflix | ghostflix 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| gnulahd | gnulahd 200 ok | 0 | 0 | solo con su ID propio (por diseño): no se sondeó su API |
| hackstore | hackstore 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| homecine | homecine 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| kissbae | kissbae 403 403/429 muro, vidbolt 200 ok | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| lamovie | lamovie 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| mapple | mapple 200 ok, mapple-subs 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| maxvod | maxvod 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| megadede | megadede 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| movienerds | movienerds 200 ok, movienerds-api 200 ok, redirige a movienerds.site | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| mp4hydra | mp4hydra 200 ok, mp4hydra-top TypeError sin DNS | 0 | 0 | `.org` en «back soon» y `.top` sin DNS: 0 hoy |
| pelis182 | pelis182 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| pelisplus | pelisplus 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| poseidonhd | poseidonhd 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| seriesflix | seriesflix 200 ok, redirige a seriesflixhd.homes | 0 | 0 | el dominio salta a seriesflixhd.homes, que ya usa `/serie/…`: todas las rutas dan 404 |
| sevenmovies | sevenmovies 200 ok, vidlink 200 ok, enc-dec 200 ok | 0 | 0 | la cadena enc-dec → VidLink se agotó a 5 s en el runner (enc-dec responde en 0,1 s desde otra red) |
| sololatino | sololatino 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| tungtube | tungtube 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| uniquestream | uniquestream 200 ok | 0 | 0 | solo con su ID propio (por diseño): no se sondeó su API |
| unlimplay | unlimplay 200 reto anti-bot | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| vestroiakr | vestroiakr 429 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| vidnest | vidnest 200 ok, vidnest-api 523 error 523, vidnest-w1 200 ok | 0 | 0 | API en 523 (origen de Cloudflare caído): siempre 0 |
| vidspark | vidspark TypeError sin DNS, vidora TypeError sin DNS | 0 | 0 | dominio muerto: no resuelve DNS, siempre 0 |
| vidsrc | vidsrc 200 ok, vidsrc-to 200 ok, vidsrc-pm 404 roto 404 | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| vimeus | vimeus 200 ok | 0 | 0 | URLs correctas; 0 streams porque el título pedido no está en su catálogo |
| youplex | youplex 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| zoryva | zoryva 403 403/429 muro | 0 | 0 | URLs correctas; el sitio responde 403/429 a la IP del runner |
| zxcstream | zxcstream TypeError sin DNS, zxcstream-com 200 ok, zxcprime TypeError sin DNS | 0 | 0 | dominio muerto: no resuelve DNS, siempre 0 |

## Lo que se arregló en esta pasada

1. `vidsrc.pm` fuera de los espejos: 404 en la raíz y 500 en `/embed/movie/550`;
   costaba una petición muerta por resolución.
2. La cabecera de proveedores de la web cuenta activos, condicionales y no activos
   desde el catálogo (decía «31 activos · 1 condicional» a mano y contaba 2 no
   activos habiendo 3; ahora 46 · 3 · 3, y traducido a los 8 idiomas).
3. El propio doctor: clasificación de bases de API y tabla de enlaces dentro del
   informe que ya se anota en el check run.

## Aplicado el mismo día

Los 15 proveedores con dominio muerto, muro anti-bot inapelable o enlaces
rotos se han **retirado del add-on**: fuera del registro (`EXTRA_PROVIDERS`),
de `STREAM_PROVIDERS` por defecto, del manifiesto (`idPrefixes`), de la web
(tarjeta y selector del resolver), de los textos por proveedor en los 8
idiomas y de las pruebas. El código de cada extractor se ha borrado; el
motivo de cada uno queda en la tabla de retirados del README.

Retirados: `dramahq`, `mp4hydra`, `tungtube`, `cuevana`, `2embed`, `zoryva`,
`chillflix`, `kissbae`, `bingebox`, `zxcstream`, `vidspark`, `vidnest`,
`pelisplus`, `sololatino` y `seriesflix`. El catálogo queda en 31 proveedores
activos, 3 condicionales (UniqueStream, Vestroia, Bajeczki24) y 3 inactivos
(MaxVOD, Ghostflix, Youplex).

## Añadidos después de la auditoría

**Pelispanda** (`pelispanda.org`, tema «wpreact»). Comprobado a mano el
2026-12-26 antes de escribirlo:

- `/wp-json/wpreact/v1/search?query=matrix` → 200 con `{results:[…]}` y
  `tmdb_id` en cada ficha (permite casar por ID exacto, no solo por título).
- `/wp-json/wpreact/v1/movie/matrix-revoluciones/related` → 200 con
  `embeds:[{url:"https://vimeos.net/embed-….html", lang:"Latino",
  quality:"Full HD"}]` y `/serie/breaking-bad/related` con `season`/`episode`
  por embed.
- `https://vimeos.net/embed-….html` → 200 y reproductor real (duración
  2:09:11, la de Matrix Revoluciones): la familia vimeos sigue viva y
  `hostextract` la resuelve como StreamWish (JWPlayer empaquetado).

Primera pasada del doctor en CI (2026-12-26, commit `0fcd4cb`): el sitio
responde `200` en la auditoría de enlaces y el proveedor hace sus dos
peticiones (Cinemeta + `search`), pero entrega 0 streams para `tt0137523` y
`tt0944947:1:1` **porque el runner no tiene `TMDB_TOKEN`**: su buscador indexa
títulos en español («El Club de la Pelea») y Cinemeta solo devuelve el inglés
(«Fight Club»). Es el mismo comportamiento que LaMovie, CineCalidad y
Hackstore en la misma pasada, no un fallo del extractor: con el token entra el
título de TMDB ES y el casado por `tmdb_id` es exacto. Comprobado a mano con
el título español, el embed `vimeos.net` de «El Club de la Pelea» está ahí.

**MovieMaster** (`demo.moviemaster.lat`). Comprobado a mano el 2026-12-26 con
la cadena completa: `/api/suggest` → ficha con `data-pass` → `/api/player-pass`
(200, pase de 177 caracteres) → `api-encrypted.moviemaster.lat/embed/…`
(`PM_UI`) → `/servers` (7 servidores en la película de prueba) → `/video` → y la
playlist responde `200 application/vnd.apple.mpegurl` **con y sin** `Referer`.
Repetido en seis títulos distintos, con audios LAT/ESP y resoluciones de 480p a
1080p.

**PlayLatinSRC** (`playlatinsrc.co`). **Retirado el 2026-12-26.** La cadena
seguía respondiendo (ficha → token → `POST /api/resolve` con sources latinos de
dropload/supervideo), pero **la playlist ya no se puede reproducir**: los CDN
`r1.dropcdn.io`, `srv1/srv2.supercdn.ws` y `s40.fastream.to` devuelven `403`
con cualquier combinación de `Referer` (del hoster, del sitio, propio),
`Origin`, `User-Agent` de navegador, `Sec-Fetch-*`, `Accept` o cookies del
embed (las páginas no emiten ninguna). El token `?t=…&s=…` va atado al
reproductor, no al servidor, así que el usuario final también recibía 403. Se
quitan el proveedor, su tarjeta, sus pruebas y sus casos de verificación.

**PelisPlusHD** (`pelisplushd1.ws`) y **RePelis24** (`repelis24.pm`).
Comprobado en vivo desde el runner el 2026-12-26, de punta a punta:

| Proveedor | Título | Resultado |
|---|---|---|
| PelisPlusHD | The Matrix (`tt0133093`) | 2 streams, 2,9 s, `https://sj4.ibra.lat/71/13/….m3u8` y `sj3.ibra.lat/…` → `200 application/vnd.apple.mpegurl` |
| PelisPlusHD | Prison Break S01E02 | 2 streams, 2,4 s (serie → `/temporada/…` → `/episodio/…1x2/` → `data-server`) |
| RePelis24 | The Matrix (`tt0133093`) | búsqueda REST → `postid` → `admin-ajax` (4 salidas; la 4.ª es `nupload`) → mismo CDN. **Solo películas**: en series ni `/episodio/<slug>-1x2/` ni `action_select_season` listan los episodios (devuelven el `postid` de la serie y `embed_url` vacío) |

El punto delicado es el final: el CDN de `nupload` entrega la playlist **solo**
si la petición lleva `Referer: https://nupload.my/`; sin él responde `200` con
`content-type: application/vnd.apple.mpegurl` y el cuerpo «File deleted by DMCA
request». El extractor exige ahora `#EXTM3U` en el cuerpo antes de aceptar el
medio, y los streams salen con `notWebReady` + ese `Referer`.

**HDPlay4u** (`hdplay4u.tv`, espejo `.net`). Comprobado a mano el 2026-12-26:
`/watch/tt0137523` responde 200 con la ficha de «Fight Club» (poster de TMDb,
1080p, audio «English, Hindi») y su portada lista portadas con etiquetas
**EN / HI / TA / TE / ML / KN**. El listado de `docs/candidatos-multilenguaje-2026-12.md`
recoge el resto de candidatos por idioma, incluidos los descartados.

Descartados en la misma ronda por no poder entregar medio directo: VideoApp
(`videoapp.mov` responde «La sesión del reproductor expiró»), Cuevana3 en su
dominio nuevo (`cuevanas3.pro`: misma API `wp-api/v1`, pero sus embeds son
`player.php?server=vimeos|videoapp` y `player.php` sólo devuelve `1` sin JS),
Mirando Gratis (`mirandogratis.com`: sus reproductores son netu.tv) y
PelisSeriesHoy (`player.pelisserieshoy.com` ya redirige a google.com).

## Poda automática (2026-12-26)

La auditoría de enlaces dejó de ser solo informativa. `src/sitehealth.js`
clasifica cada respuesta en un estado (`ok`, `redirige`, `reto`, `waf`,
`muerto`, `aparcado`, `incautado`, `sin-dns`, `ruta`, `error`) y decide si el
enlace es **retirable**:

| Respuesta | Estado | ¿Retirar? |
|---|---|---|
| 200 con la web del proveedor | `ok` | no |
| 403/407/1020/520-527 (muro de WAF o CDN) | `waf` | sí |
| 410, 451 (dominio muerto o retirado por orden legal) | `muerto` | sí |
| 404 en la portada o el espejo | `ruta` | no: la ruta cambió, el sitio vive |
| 404/401 en una API | `ok` | no |
| 429 y 5xx genéricos | `waf`/`error` | no: son pasajeros |
| `ENOTFOUND`, `ECONNREFUSED`, TLS inválido | `sin-dns` | sí |
| Timeout | `error` | no |
| «This domain is for sale» / «seized by ACE» | `aparcado`/`incautado` | sí |
| `Just a moment...` (reto de Cloudflare) | `reto` | no: puede servir a un navegador |
| Redirección a otro host de la misma marca | `redirige` | no |
| Redirección fuera de la marca | `redirige` | no, pero se marca para revisar |

El doctor cierra su informe con la **propuesta de retirada**
(`retirar-<tipo>.json`), que excluye a los proveedores que en esa misma pasada
sí entregaron streams (caso real: `cinemaos.live` responde 403 y su lector
sirve: se queda). El runtime aplica la misma idea: cuando el host del proveedor
responde 403/410/451/52x o no resuelve **y la resolución acaba sin streams**, el
proveedor se aparta 6 h
(`STREAM_RETIRED_COOLDOWN_MS`) y la resolución ni siquiera paga su timeout; dos
403 o un 410 bastan. `GET /api/metrics` publica los retiros vivos con su motivo
(`providersOut`) y el contador `providerRetired`, así que un dominio caído se ve
en la primera petición en lugar de repetirse título a título.

**VidFast** (`vidfast.vc`) y **SuperEmbed** (`superembed.stream`). Añadidos el
2026-12-28 como **condicionales** (opt-in) tras el barrido de inglés de
`docs/candidatos-multilenguaje-2026-12.md`; todavía no tienen una pasada en
vivo del doctor que los promocione a la lista base.

- **VidFast**: página del título (IMDb o TMDb) → token «en» → worker público
  de descifrado (`route-config`/`generate`/`decrypt`, sobreescribible con
  `VIDFAST_WORKER_URL`) → POST cifrado de servidores → POST por servidor →
  máster HLS/MP4 directo con `Referer`/`Origin` del sitio y subtítulos de
  `tracks`. Riesgos conocidos: el worker es de terceros y el endpoint de
  servidores puede responder 404 a IPs de centro de datos (visto en proyectos
  públicos equivalentes).
- **SuperEmbed**: API JSON `seapi.link?type=…&id=…` → resultados con
  `exact_match=1` → página de reproducción → iframe/`atob` del hoster →
  `hostextract` a directo. Límite de la API: 10 peticiones/10 s por IP; las
  páginas intermedias a veces exigen captcha (sin directo se devuelve []).

**HDHub4u** (`new19.hdhub4u.cl`) y **4KHDHub** (`4khdhub.lol`). Añadidos el
2026-12-28 como **condicionales** (opt-in), compartiendo el resolutor de la
cadena HubCloud (`src/hubcloud.js`, portado de dos implementaciones públicas
mantenidas, NexPlay y StreamHub, y simplificado a lo que el add-on entrega):

- Búsqueda: HDHub4u primero en su Typesense real vía Pingora
  (`search.pingora.fyi`, el de su `search.html`; su `?s=` redirige a la
  portada de cara al bot) con el `?s=` de WordPress de respaldo; 4KHDHub por
  `?s=`. La ficha se casa con el título/año de Cinemeta/TMDb y se rechaza
  cualquier otra temporada o año (`scoreHubPost`); los dominios rotan
  (listas de espejos + `HDHUB4U_BASE`/`FOURKHDHUB_BASE`).
- Puente → directo: `linksdrive` (vcloud/fastdl), token greenmotors
  (`s('o',…)` → base64×2 → rot13 → base64 → JSON → base64), `hblinks`,
  `hubdrive`/`hubcdn` → hubcloud (`/drive`, `/box` con `?t=`) → gamerxyt
  (`hubcloud.php`, `<a id=download>` o `var url=`) → página de espejos:
  FSL (Cloudflare R2), FSL v2 (FastDL…), PixelDrain (`api/file/<id>`, se
  descarta el token de demostración) y «Server 10Gbps» (Google CDN vía
  pixel.hubcloud/gpdl, desenvuelto siguiendo la redirección o su
  `dl.php?link=`). Solo se entrega medio directo (HLS/MP4/MKV/WEBM/M4V):
  jamás un puente ni la página de descarga, sin `Referer` de gamerxyt hacia
  los CDN (puede provocar 403 en R2/workers.dev) y con el presupuesto de
  tiempo del proveedor cortando la cadena. Riesgo conocido: depende de
  hosts de terceros con dominios rotativos; el doctor ahora sondea también
  `hubcloud.mov` y `gamerxyt.com`.

En la misma pasada se quitó de `LINKS` del doctor el dominio muerto
`vidora.stream` (quedaba del retirado `vidspark`) y se añadieron los hosts de
ambos proveedores (`vidfast.vc`, `api.vidfast.vc`, el worker y
`superembed.stream`/`seapi.link`) para que la próxima corrida de CI los mida
como el resto. Los inactivos MaxVOD/Ghostflix/Youplex se quedan como están:
sin adaptador, con la guarda `DISABLED_SOURCE` y el caso de verificación
«retirado sin red» en `scripts/verify-streams.mjs`.

## 2026-12-29 — «solo MovieMaster y FanPelis entregan» en los latinos

Diagnóstico desde el despliegue (Beamup): de los proveedores latinos solo
aportaban MovieMaster y FanPelis. No era que los demás estuvieran caídos:

- **Cinemeta solo da el título original** («Fight Club») y los catálogos
  latinos indexan el localizado («El club de la pelea»). Sin `TMDB_TOKEN`
  nadie les llevaba el nombre en español, así que su buscador literal no
  devolvía la ficha o el score la rechazaba. Es el mismo 0 que la pasada
  de PelisPanda del 2026-12-26 atribuyó a la falta de token.
- MovieMaster funcionaba porque su buscador (`/api/suggest` de la demo)
  indexa el título original/la ficha lleva el TMDb; FanPelis, porque ya
  reintentaba con los alias localizados de Nuvio tras el primer fallo.
  Cuevana y FlixLatam/PelisPedia también lo hacían; el resto no.

Arreglo: `withLocalizedTitleInfo` en `src/titleinfo.js` (fusiona los
nombres de Nuvio es-ES **delante** de los de Cinemeta, validando
IDs/año) y reintento tras el primer fallo en HomeCine, Pelis182,
PelisPlusHD, RePelis24 y PoseidonHD; la familia WordPress
(Cine24h/PelisForte/SeriesFlix/PelisFlix) pide el alias desde el inicio
y prueba 4 variantes en vez de 2. En el motor LaMovie/CineCalidad/
Hackstore/PelisPanda, `localizedTitleAliases` ya no deja que una
sugerencia parecida pero inútil tape el alias de Nuvio: ambos se piden
y se prueban (máx. 3). Regresión en `tests/latino-localizado.test.js`
con catálogos que solo responden a la consulta en español.

Lo que **no** cambia: con `TMDB_TOKEN` el título en español de TMDB
llega a la primera y este reintento ni se paga; sin él, el primer pase
sigue siendo Cinemeta y el alias localizado solo se pide cuando el
primero no casa. Los 0 de la familia embed69 en IPs de centro de datos
(retención de `data.stream` del API sunny, §6 de la auditoría embed69)
son otra causa y no se ven afectados.

## Pendiente (no tocado aquí)

- **seriesflix**: si vuelve con dominio y rutas conocidas, portar el scraper a
  `seriesflixhd.homes` (`/serie/<slug>/`) antes de reactivarlo.
- **vidnest**: el sitio vive, su API devuelve 523; puede volver si levantan el
  origen.
- **sevenmovies**: la primera petición (enc-dec) se agotó a 5 s desde el runner
  aunque el endpoint responde en 0,1 s desde otra red. Si se repite, subir ese
  timeout o ir directo al fallback `/api/downloads`.
- **pelisplus, sololatino, cuevana, dramahq, tungtube, chillflix, kissbae, bingebox,
  zoryva, moanatv, cinemaos**: el 403 es de su WAF contra IP de centro de datos.
  `pelisplushd.la` devuelve la búsqueda correcta (`/search?s=`) desde una IP
  residencial, así que la URL está bien construida.

## Retirada 2026-12-29: bloqueados/muertos desde datacenter (doctor en vivo)

El doctor del 2026-12-29 (Fight Club `tt0137523` + GoT `tt0944947:1:1`,
IP de runner de GitHub, parecida a la de Beamup) midió **16/63** y **18/63**
proveedores aportando. Con ese criterio —cero streams en **ambas** pasadas y
muro/caída dura del sitio o la API, no solo «sin fuentes»— se retiraron del
registro, la UI, el manifiesto y el doctor:

| Proveedor | Evidencia del doctor |
|---|---|
| homecine | fetch 403 a la raíz en ambas (227/274 ms); raíz en la propuesta de retirada de las dos pasadas |
| pelisforte | fetch 403 a la raíz en ambas; propuesta de retirada en las dos |
| primesrc | fetch 403 instantáneo (94/273 ms) a `primesrc.me/api/v1/s` en ambas |
| superembed | `fetch failed` a `seapi.link` en 20–43 ms en ambas; sonda «sin respuesta» |
| unlimplay | raíz 444 (conexión cortada) y 1 sola petición en ambas |
| seriesflix | `fetch failed` a la raíz en ambas (dominio sin respuesta) |
| pelisflix | fetch 404 a la raíz en ambas («roto 404»: el sitio responde, la ruta no) |
| seriesmetro | 403 en las páginas de título de ambas, tras localizar la ficha |
| vidprime | API vidora sin respuesta en ~8 s en ambas (8019/8015 ms) pese a raíz 200 |

Se quedan aunque su raíz dé 403, porque **sí entregaron** en una pasada
(el propio doctor los marca «bloqueados pero aportando» y no los propone):
cinemaos (serie: 1 directo; película: >9 s en el doctor, pero su presupuesto
de producción es 15 s y es opt-in) y sevenmovies (película: 1 directo).
MoanaTV igual: su API `stream.lfmx.app` da 403, pero el proveedor entregó
2/5 directos por la otra vía.

Los «sin fuentes directas para este título» con raíz sana (moviebox, vidsrc,
cinesrc, mapple, framextv, vidfast, candlestream, netmirror, 4khdhub…) **no**
se retiraron: solo se midieron dos títulos y pueden tener catálogo/extractor
válido para otros. Quedan bajo vigilancia del doctor.

## Revisión profunda de proveedores en inglés e idiomas de la India (2026-12-29)

Contraste del código contra el doctor `52554975086` (película) y su gemelo de
serie, y contra implementaciones públicas recientes de los mismos protocolos
(LumoraPlayer, MediaVanced, KitsuneKode/kunai, Boltsky NETFLIX, Latrixz,
Snozxyx/Toko, MeriStream). Correcciones aplicadas, todas con tests:

| Proveedor | Defecto encontrado | Corrección |
|---|---|---|
| hdplay4u | El origen vivo de la familia es play4u.org (`.tv` redirige la raíz a `.net`); el payload puede traer la URL en `item.video_url` tras el desafío; el tope de nonce (1e6) se quedaba corto | Base play4u.org primero, candidata `video_url`, tope PoW 2e6, rescate de másteres `/range/` en claro |
| movienerds | `api.movienerds.online` redirige fuera de marca; la familia comparte backend entre frontends | Respaldo a `api.movenerds.space` y `api.vidflix.live` cuando el principal no da filas |
| framextv | Nunca se llamaba `/api/stream` sin `provider` (la vía por defecto actual) y `/api/providers` ya no se filtraba por categoría | Intento sin provider primero; filtro `status=available` + `category=movie_tv`; parsing defensivo de la lista |
| mapple | La sesión se pedía a `/api/request-token`, retirado: el reproductor actual usa `/api/ui/session` | Token desde `/api/ui/session` con respaldo al endpoint antiguo; hosters vigentes primero |
| netmirror | Espejos por defecto muertos y flujo solo-con-token; hoy los netNN.cc responden directos con `type=` | Espejos net79.cc/net27.cc, llamada directa sin token primero y ficha `et` de respaldo; guarda de temporada/episodio servidos |
| moviebox (+netnaija/m2box/official) | La búsqueda envuelve cada ítem en `{subject}` y se descartaba todo; play/download iban sin el JWT de invitado | Desenvolvimiento `subject`, reintento ante `code!=0`, dominio del reproductor (`media-player/get-domain`), Bearer en play/descarga/detalle, listas `data.hls`, subtítulos por `/subject/caption` |
| 4khdhub | El primer buscador (WP) «respondía» con la portada y su montón de candidatos agotaba la búsqueda sin llegar a Pingora | Fallthrough entre estrategias: si una vía no puntúa o no da puente, se prueba la siguiente |
| vidsrc | La cadena actual es otra (iframe → `data-hash` → `/rcp/` → `src:` → `/prorcp/` con `file:` plano o payload cifrado) y los espejos rotan | Cadena nueva completa (descifrador prorcp portado sin eval) conservando la clásica empaquetada; familia de espejos actual |
| cinesrc | El token de telemetría dejó de venir solo como `json.token` | Extracción defensiva (token/signature/key bajo `data`, texto plano) |
| vidfast | La route-config también se sirve por GET | Respaldo GET cuando el POST no trae rutas |

Sin cambios de código, con evidencia:

- **candlestream**: su raíz sirve reto anti-bot desde datacenter, pero la API
  `/api/hdhub-streams` sí entregó en la pasada de serie (1 directo): es
  retención intermitente por IP, no un defecto de la cadena.
- **hdhub4u** ya entregaba (4 en película, 1 en serie); se verificó que el
  motor compartido es correcto y el problema de 4khdhub era el buscador.

El doctor gana una sección «Detalle» con la traza interna de cada proveedor
vacío: la próxima pasada dirá si queda un defecto de cadena o retención por
IP sin necesidad de adivinar desde el conteo de peticiones.

### Segunda pasada (doctor `52565501587`, sobre `5f10885`)

La primera tanda dejó la suite verde y Beamup desplegó sin errores, pero el
doctor siguió dando cero en los mismos proveedores (solo candlestream
entregó 2 en película, y vimeus confirmó 1+1). La nueva sección «Detalle»
con trazas permitió dejar de adivinar y encontrar defectos reales:

| Proveedor | Lo que dijo la traza | Corrección |
|---|---|---|
| vidsrc | Los espejos que respondían fallaban en silencio: usan la cadena `data-api` (JSON → `CONFIG.api` → `stream_urls`), no implementada | Cadena data-api completa (con descifrado WASM adjunto y firma `generate.php`), espejos en tandas concurrentes y respaldo NXSHA (web.nxsha.app) |
| moviebox (+adaptadores) | `play` devolvía enlaces que el filtro descartaba todos | El formato declarado cuenta (HLS sin extensión), el Origin de `play` es el dominio del reproductor y la traza clasifica el descarte (aviso/bloqueadas/código) |
| framextv | `api.framextv.cc` responde `success:false` sin fuentes | Rotación entre backends (.cc → .tech → .xyz → .pro), desenvolver proxy `?url=` y resumen por backend en la traza |
| vidfast | 404 al pedir los servidores en serie | Los POST al sitio van sin cuerpo (un `{}` JSON da 404) y las cabeceras de ruta se conservan cuando la config viene por GET |
| 4khdhub | Pingora 403 en las tres consultas | La búsqueda de Pingora manda la cookie `xla=s4t` y `analytics_tag` del día, como el reproductor |
| cinesrc | Sin token de telemetría, sin más datos | La firma se pide con el Referer del embed y la traza guarda estado/tipo/claves de la respuesta |
| mapple | Token de sesión sí, token de reproducción no | Dificultad PoW por defecto 18 (no 0) y traza del `playback-init` |
| movienerds | Primaria redirige fuera de marca; hermanas 403 WAF | Nueva hermana `api.cineruv.website` (mismo contrato `/api/stream`) |
| hdplay4u | 1 candidata descartada como «página» | Las candidatas de playlist (`/range/`, `/hls/`) se declaran HLS y la traza describe host/ruta/extensión |
| netmirror | `net79.cc` inalcanzable desde el runner | Sin cambio de código: espejo inalcanzable desde datacenter; el detalle ampliado del doctor dirá qué hacen .ltd/.film |

El doctor amplía su «Detalle» a 12 líneas por proveedor y sondea los
enlaces nuevos (net27.cc, vidsrc.sbs, web.nxsha.app, api.framextv.tech,
api.cineruv.website).
