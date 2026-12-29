# Candidatos por idioma — investigación 2026-12-26

Objetivo: ampliar la cobertura más allá del español latino que domina el
catálogo. Cada fila es lo que se comprobó **a mano** ese día (fetch real), no
lo que promete el sitio en su portada.

## Adoptado

| Proveedor | Dominio | Por qué entra | Idiomas | Estado del extractor |
|---|---|---|---|---|
| **HDPlay4u** | `hdplay4u.tv` / `hdplay4u.net` | Catálogo **por IMDb**, sin buscador: `/watch/<tt…>` y `/series/<tt…>/s-XX/ep-YY`. La ficha de `tt0137523` sirvió «Fight Club» con audio **English, Hindi**, 1080p; las portadas del sitio listan además **Tamil, Telugu, Malayalam, Kannada**. | en, hi, ta, te, ml, kn | `src/hdplay4u.js`: payload `window.__PA_PLAY__` / `__PA_SERIES__`, URLs selladas «pa!~» (base64url + XOR con `__PA_SEAL_KEY__`), desafío v2 (PoW SHA-256 + parches JSON) y entrega HLS con `Referer` del sitio |

## Verificados y descartados

| Sitio | Idioma | Qué se vio | Por qué no entra |
|---|---|---|---|
| HDHub4u (`new19.hdhub4u.cl`) | hi, ta, te, en | Sitio vivo desde IP de centro de datos. La cadena de descarga **funciona**: ficha → `hubdrive.blog/file/<id>` → `hubcloud.mov/box/<id>` → `?t=` → URL firmada de R2 con el `.mkv` (354 MB de «Ghost Soldier» 480p). | **Implementado el 2026-12-28 como condicional (opt-in)** (`src/hdhub4u.js` + `src/hubcloud.js`): el `?s=` sigue sin responder al bot, pero su buscador real es Typesense vía Pingora (`search.pingora.fyi`, el de su `search.html`), que se usa primero con el `?s=` de respaldo; la ficha se casa por título/año/temporada y el puente greenmotors/hubdrive se resuelve hasta el fichero directo. Pendiente solo la medición en vivo del doctor |
| 4khdhub (`4khdhub.lol`) | en, hi | Enlazado desde cada ficha de HDHub4u (versiones 4K); su `?s=` sí responde y las fichas traen calidades 2160p/1080p declaradas con botones «Download HubCloud» (greenmotors) | **Implementado el 2026-12-28 como condicional (opt-in)** con el mismo motor hubcloud que HDHub4u; pendiente la medición en vivo del doctor |
| Mirando Gratis (`mirandogratis.com`) | es | Búsqueda por título viva | Sus reproductores son netu.tv (los propios comentarios del sitio dicen que no funcionan) |
| PelisSeriesHoy (`player.pelisserieshoy.com`) | es | — | El dominio ya redirige a google.com |
| iitv.info | pl | Vivo y actualizado (Chicago Med s12e02 hace 65 días), fichas `/serial,<id>,<slug>.html` y `/epizod,<slug>,s12e02.html` | Su reproductor es Byse: `captcha`/`playback` responden 403 desde IP de centro de datos (ya medido en la investigación de los catálogos polacos) |
| fili.cc | pl | — | Dominio en venta (GoDaddy) |
| vizjer.pl | pl | — | HTTP 500 |

## Notas de idioma

- **Inglés**: el add-on ya lo cubre con MovieBox, 7Movies, 1Flow, VidSrc,
  VixSrc, Cinejoy, Kaizoku, FrameXTV, Mapple, CineSrc, VidPrime, MovieNerds,
  Bikiniflix, MoanaTV, Unlimplay, UniqueStream y ahora HDPlay4u (audio original
  de su catálogo).
- **Hindi / Tamil / Telugu / Malayalam**: HDPlay4u los declara por stream y el
  resolver los etiqueta (`audioLanguage`), así que `STREAM_LANGUAGES=hi,ta,te`
  ordena primero esos audios y `STREAM_ONLY_LANGUAGES=hi` deja solo hindi.
- **Polaco**: sigue cubierto por los catálogos de Blogspot (`vestroiakr`,
  `bajeczki24`), que van apagados por defecto porque Byse exige captcha. No se
  encontró ninguna fuente polaca con HLS directo abierta desde centro de datos.
- **Español**: LaMovie, CineCalidad, Hackstore, Pelispanda, PoseidonHD,
  EntrePeliculas, MegaDede, Pelis182, Cuevana3K, HomeCine y Unlimplay.

## Segunda pasada en inglés — 2026-12-28

Barrido de agregadores en inglés (listas públicas de embed APIs verificadas
uno a uno, docs oficiales y extractores abiertos). Resultado:

### Adoptados (condicionales, opt-in)

| Proveedor | Dominio/API | Cadena verificada en fuentes públicas | Estado |
|---|---|---|---|
| **VidFast** | `vidfast.vc` (+ worker público de descifrado) | Docs oficiales (`docs.vidfast.vc`, OpenAPI con catálogo y disponibilidad por TMDb) y flujo reproducido por dos extractores abiertos: página → token «en» → `route-config`/`generate` del worker → POST de servidores cifrado → `decrypt` → POST por servidor → máster `/vd/…/master.m3u8`. Acepta IMDb y TMDb (`player.vidfast.vc/movie/{id}`). | `src/vidfast.js`, condicional: depende del worker de terceros (`VIDFAST_WORKER_URL`) y el POST de servidores puede dar 404 a IPs de centro de datos; el doctor de CI decide si pasa a la lista base |
| **SuperEmbed** | `superembed.stream` / API `seapi.link` | Apiary oficial: `GET ?type={imdb\|tmdb}&id=&season=&episode=&max_results=` → `{results:[{server,quality,exact_match,url}]}`; la URL es una página de reproducción (a veces con captcha) cuyo iframe/`atob` apunta al hoster. | `src/superembed.js`, condicional: solo `exact_match=1`, hoster resuelto a directo con `hostextract`; límite de la API 10 peticiones/10 s |

### Revisados y no adoptados (todavía)

| Sitio | Qué se vio | Por qué no entra aún |
|---|---|---|
| VidCore (`vidcore.org` / `vidcore.net`) | Embeds por TMDb vivos según las listas; el reproductor usa un catálogo cifrado (AES-256-GCM) con «unlock» por servidor | Los repositorios públicos que lo resolvían (`advmtaxi/vidcore`, `sharoon7171/vidcore-hls-scraper-resolver`) ya no existen (404/moved) y no hay una cadena mantenida que portar sin ingeniería inversa propia; queda como candidato si el doctor muestra que la página expone máster directo |
| BingeAPI (`bingeapi.st`) / ezvidapi (`ezvidapi.com`) | Prometen endpoint JSON con HLS directo y failover multiproveedor sin clave | Su documentación/API no fue alcanzable desde el entorno de investigación (fetch fallido) y no hay contrato público concreto que implementar sin inventar rutas; pendientes de verificación con red (doctor) |
| MoviesAPI (`moviesapi.to`) / VidSpark | Mismo equipo y codebase; ruta `/movie/{tmdb}` (ya no `/embed/…`) | La tier-list pública anuncia su discontinuación el 2026-11-30; no compensa portarlo |
| `embed.su` | Embed por IMDb/TMDb | Solo funciona con `www.` (el apex dejó de resolver); sin extractor público mantenido que lo respalde |
| 2Embed (`2embed.cc`) | El más fiable de su familia según las listas | Ya estuvo en el add-on y se retiró en la auditoría del 2026-12-26 (0 streams: el título de prueba no estaba en su catálogo); no se reañade sin evidencia en vivo nueva |
| HDHub4u / 4khdhub | Cadena hubcloud documentada arriba; hay resolutores recientes en GitHub (StreamHub, Providers-Nexplay) | **Resuelto el 2026-12-28**: resolutor propio portado de esas dos implementaciones públicas (`src/hubcloud.js`: token greenmotors → hubcloud → gamerxyt → R2/FastDL/Pixel/Google vía gpdl) y búsqueda Pingora+WP con casado estricto (`src/hdhub4u.js`); quedan condicionales (opt-in) hasta que el doctor de CI los mida en vivo. El `?s=` de HDHub4u sigue sin responder al bot, pero ya no hace falta |

Nota de mantenimiento: el enlace `vidora.stream` (del retirado `vidspark`)
seguía en la lista `LINKS` del doctor y se ha quitado; el doctor ahora sondea
también `vidfast.vc`, su API/worker, `superembed.stream`/`seapi.link` y los
hosts de la cadena HubCloud (`new19.hdhub4u.cl`, `4khdhub.lol`, `hubcloud.mov`,
`gamerxyt.com`).

## Familia Cuevana: dominios comparados (2026-12-28)

Barrido de dominios de la familia para sustituir/reforzar a Cuevana2,
Cuevana3K y CuevanaS3, cruzando la lista de una orden judicial (ENACOM,
septiembre 2026), los canales de Alfa (`cuevana2`, `cuevana2espanol`,

> **Cierre (2026-12-29):** con estos datos se unificó la familia en un único
> proveedor `cuevana` (`src/cuevana.js`, familia `cuevana3[a-z].pro`); CuevanaS3
> se retiró (cadena `player.php`→VideoApp nunca verificada) y Cuevana2 también
> (sin dominio vivo). El alias `cuevana3k:` se conserva para configs guardadas.

`cuevana3video`) y la lista rotativa del plugin público `c_plus`:

| Dominio(s) | Estado verificado | Plantilla | Qué se hace |
|---|---|---|---|
| `cuevana3[a-z].pro` (serie completa) | Vivos por redirección: comprobados a→m y n→m; vigente `cuevana3m.pro` | Clon actual: `/explorar?s=`, `.tabs-video`, token Hyper | **Ya cubierto**: `cuevana3k` acepta la serie entera en URLs propias y en el token Hyper; basta que uno redirija |
| `cuevana3.eu` (`wv3.cuevana3.eu`) | Vivo (catálogo 2026), sin WAF agresivo desde fuera | Next.js del Cuevana 3 clásico: `/ver-pelicula/<slug>`, buscador `/search?q=` | Candidato comparado: sin proveedor todavía (la ficha carga el reproductor por JS); el doctor ya lo sondea en `LINKS` |
| `cuevana2` (`.run`, `.biz`, `.io`, `.com`) | `.run` expirado y aparcado; el resto en la blacklist del propio Alfa o sin respuesta | Next.js (JSON embebido) | Sin dominio vivo confirmado; queda condicional con `cuevana2.biz` y seguirá medido por el doctor |
| `cuevana3.ch` (Alfa: `cuevana3video`) | En venta en GoDaddy | — | Muerto; Alfa está desfasado ahí |
| `cuevana2espanol.net` | Sin respuesta (WAF o caído) | WordPress | No verificado; no se añade |
| `cuevana8.com`, `cuevana3.li`, `cuevana3.nu`, `cuevana.pro`, `cuevana3.online` | Sin respuesta concluyente desde el sandbox (posible WAF, como en las fichas de `.m.pro`) | Desconocida | Pendientes de medición del doctor si se quieren sondear |
| Red histórica de ACE (`cuevana.biz`, `.is`, `.mobi`, `cuevana3.vip`…) | Cerrada/aparcada tras la operación de 2023 | Clásica | Solo referencia histórica |
