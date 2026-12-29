# Auditoría: proveedores que usan Embed69

Revisión de los cuatro proveedores del addon que dependen de Embed69, con lo que
estaba mal, lo que se corrigió y lo que queda pendiente. Todo verificado con
fixtures locales (`npm run verify`); **la disponibilidad real de los sitios no se
puede probar desde este entorno**.

## Quiénes son

| Proveedor | Estado | Cómo llega a Embed69 |
| --- | --- | --- |
| `entrepeliculas` | activo por defecto | `https://entrepeliculasyseries.nz/vidurl/<imdb>[-<S>x<EE>]/` |
| `megadede` | activo por defecto | `https://megadede.mobi/vidurl/<imdb>…` |
| `flixlatam` | activo por defecto | `/vidurl/` del sitio y `embed69.org/f/<suffix>/`; `embed.php?customid=<id>` se reescribe a `/f/<id>/` |
| `pelispedia` | activo por defecto | contenedores `embed69.(org\|moe\|com\|net)` y `xupalace.(org\|com)`, `/vidurl/`, `embed.php` |

Cadena común: HTML con `LINK_CHALLENGE`+`LINK_SALT` (o PoW acotado) → clave
AES-256-CBC → `let dataLink = [{video_language, sortedEmbeds:[{link,servername}]}]`
→ token base64 `iv16+ciphertext` (a veces JWT-like `{link}`) → extractor del host.

## Hallazgos y correcciones

### 1. EntrePeliculas y MegaDede no sobrevivían a Anubis (corregido)

`src/embed69.js` bajaba la página con `fetchText`. Cuando el CDN activa el reto
Anubis, ese HTML no es un reproductor y el proveedor devolvía `[]` sin traza,
mientras FlixLatam y PelisPedia ya usaban `fetchEmbed69Page` (cookies + PoW). Ahora
la familia entera usa el mismo transporte; con el reto resuelto, el flujo sigue
hasta el directo. Test: *«EntrePeliculas: reto Anubis resuelto (cookie +
pass-challenge) en vez de devolver []»*.

### 2. Referer fijo a un proveedor retirado (corregido)

`resolveEmbed69Page` mandaba `Referer: https://sololatino.net/` — un proveedor que
este repo ya retiró. Ahora el referer es el **origen de la propia página**
(`embed69RefererOf`), con `EMBED69_REFERER` como override.

### 3. Filtro de formato demasiado estrecho (corregido)

`embed69LooksMedia` solo aceptaba `.m3u8`, `.mp4` o `/hls`. Se perdían MKV/WebM y
HLS con token sin extensión. Ahora usa `formatOf`/`pathFormat` (misma evidencia que
la política de entrega) y acepta `?format=hls`, `/hls/`.
En la misma línea, FlixLatam y PelisPedia forzaban `allowedFormats: ['HLS','MP4']`
en `extractLatinoEmbeds`; pasan al conjunto compatible del repo
(`HLS, MP4, MKV, WEBM, M4V`).

### 4. `/d/` se tomaba como descarga (corregido, afecta a todos los latinos)

La regla de descarte incluía cualquier `/(d|get)/`. El reproductor de FileMoon es
`filemoon.sx/d/<id>`, así que **se descartaban servidores válidos** en toda la
familia latina. Ahora `isDownloadEmbed` (en `src/latino-common.js`) solo aplica la
regla genérica a hosts que no son de vídeo; sigue descartando MediaFire, Mega,
1fichier, Uptobox, Gofile, Pixeldrain y rutas `/download/`, `/descarga/`.
EntrePeliculas/MegaDede delegan en esa misma función.

### 5. Idioma: se perdían `CAST`, `SPA` y `Spanish` (corregido)

`embed69Language` solo conocía `LAT`/`ESP`/`latino`/`castellano`/`espanol`. Un
payload con `CAST`, `SPA`, `Spanish` o `Dual` se trataba como desconocido y no se
pedía. Ahora se normalizan esas etiquetas y se descartan explícitamente
subtitulado (`SUB`, `VOSE`, `Subtitulado`) y otros idiomas. `latinoLanguage`
(compartido por el resto de latinos) gana `spa`.

### 6. El castellano se quedaba sin probar (corregido)

Con `MAX_EXTRACTS = 6` y corte por orden, una ficha con muchos servidores latinos
agotaba el presupuesto antes de llegar al castellano. `balanceEmbed69Tasks`
reparte los extractos entre idiomas (Latino primero, máximo 4 por idioma, tope 8).

### 7. Espejos y `/f/` de Embed69 (nuevo)

Los dominios de la familia se caen/incautan a menudo. Ahora la resolución prueba,
en orden:

1. los espejos configurados (`<BASE>_HOSTS`, coma) y la base (`<BASE>_BASE`);
2. `EMBED69_BASE/f/<imdb>[-<S>x<EE>]/` como último recurso;
3. para series, `1x02` y `1x2` (los sitios no son consistentes con el padding).

También se acepta una **URL de reproductor pegada a mano**
(`megadede:https://megadede.mobi/vidurl/tt0137523/`), sin pasar por Cinemeta.

### 8. Duplicados entre proveedores (intencional, documentado)

`stream-pipeline.js` deduplica por URL: si EntrePeliculas, MegaDede y FlixLatam
publican el mismo directo, se entrega uno solo. Es deliberado (el usuario ve una
lista corta, sin repetir reproductor), pero implica trabajo duplicado. No hay
prioridad por proveedor; si algún día se quiere «quién gana», debe hacerse en el
pipeline y no en cada proveedor.

## Límites que se mantienen a propósito

- `MAX_EXTRACTS = 8`, `MAX_STREAMS = 12`, `EMBED69_MAX_POW_DIFFICULTY = 4`,
  `EMBED69_POW_BUDGET = 250000`: subir el presupuesto de PoW se come el deadline
  del proveedor y deja sin streams a los demás.
- El legado `dataLink` con dificultad > 4 devuelve `null` a propósito.
- Solo se entregan medios directos verificados: nunca iframes, embeds ni enlaces
  de descarga.

### 6. Los embeds pasaron a shells JS («sunny»): VidHigh y StreamWish nueva generación

Diagnóstico del Doctor (2026-12-28) sobre Fight Club y un estreno reciente: la
cadena `vidurl → payload → tasks` llega bien hasta los enlaces descifrados
(`vidhigh-player.com`, `voe.sx`, `hglink.to`), pero esos embeds ya no son
páginas con `links={hls4:…}`, `file:` ni P.A.C.K.E.R.: son shells JS mínimos
sin ningún marcador de medio, así que los extractores legados devolvían `[]`.

Del bundle del reproductor salió el contrato nuevo: la app pide
`GET /api/stream?s=<último segmento del path>[&pv=<pv>]` al origen que sirve
la página, y las fuentes vienen en `data.stream` (`hls`, `tiktok`,
`tiktok_alt`, `direct`, `prefer`) con el orden de preferencia de su función
`Cs` (`prefer === 'hls'` pone HLS primero; si no, `tiktok` va primero).

- **VidHigh** (`src/hostextract.js`): extractor nuevo que pide `/api/stream`
  a `vidhigh-player/stream/embed.com` con `s` = último segmento del embed.
- **StreamWish**: primero el extractor legado (sigue sirviendo shells
  clásicos) y, si no encuentra medio, la vía sunny siguiendo la redirección
  al host del shell (`vibuxer.com → filesunny-play.com/tphd`) y el salto JS
  de `hglink.to` a vibuxer.
- **VOE**: desde IPs de datacenter sirve un intersticial de captcha
  («Confirm you're human») tras un stub de `localStorage`; se mantiene el
  extractor legado como best-effort para contextos residenciales.

**Límite de red (importante):** desde IPs de datacenter (el Doctor de GitHub
Actions y el egress del sandbox) `/api/stream` devuelve la configuración del
player **sin** `data.stream` — respuesta por defecto de ~571 bytes, idéntica
para películas distintas, sin importar título, polling, `Referer`, cookies ni
`pv`. Es retención anti-bot del propio API: el Doctor seguirá reportando 0 en
esta familia aunque el código sea correcto, y la verificación real solo puede
hacerse desde una IP residencial (el player sí carga en navegador). La lógica
queda certificada con fixtures (`tests/sunny-embed.test.js`).

El 2026-12-29 se probó en vivo reintentar la API sunny a través del lector
web (r.jina.ai, el mismo de CinemaOS) cuando la directa retiene: el doctor
`52554975086` lo ejecutó (EntrePeliculas/MegaDede suben de 18 a 22
peticiones) y siguió en cero — el lector también sale retenido desde
datacenter —, así que el reintento quedó como **opt-in** (`sunnyReaderBase`
o `cinemaosReaderBase` no vacía; sin base no se reintenta) para no quemar
presupuesto por defecto. En la misma pasada, la sonda de enlaces confirmó
que `pelispedia.is` es un muro 403 de WAF (raíz incluida) mientras
`pelispedia.mov` responde 200: `.is` salió de las bases por defecto de
PelisPedia (sigue valiendo por `PELISPEDIA_BASES` o si se pega una URL
`.is` a mano), aunque su búsqueda tampoco llega a ficha desde datacenter.

### 7. PelisPedia `.mov` estrenó plantilla (corregido)

La base `.mov` cambió de tema: `/?s=` devuelve la home, las fichas llevan
sufijo aleatorio (`/pelicula/<slug>-<rand6>`) y la búsqueda vive en
`/search?s=<query>` con tarjetas `div.movie-card`. La ficha incrusta un único
iframe `/vidurl/<imdb>/` del propio origen, sin etiquetas de idioma cerca
(el idioma está dentro del payload `vidurl`: secciones LAT/SUB).

- `findDetail` prueba primero `/search?s=` y cae a `/?s=` (la `.is` clásica).
- `parsePelisPediaSearch` es ancla-céntrico (la plantilla no usa
  `<article>`/`<li>` envolventes): título del encabezado propio/`alt` del
  póster y año de la propia tarjeta, con el contexto acotado entre anclas
  vecinas para que el `<h1>` de la página ni el año del pie contaminen.
- `yearFrom` prueba cada fuente por separado (span, `<h1>`, `<title>`,
  enlace `/year/<n>`, texto «Año: <n>»): un titular sin año ya no tapa el
  año del `<title>` («Ver El club de la pelea (1999)…»).
- El marco `/vidurl/` del propio sitio se acepta como contenedor Embed69 aun
  sin idioma declarado; las etiquetas las ponen las tasks de su payload.
- Las fichas de serie se titulan en español («Juego de tronos») con slug en
  inglés (`/serie/game-of-thrones`): la identidad acepta slug exacto del
  título primario con el año exacto, y el filtro de tarjetas deja pasar las
  candidatas con año exacto aunque el título no puntúe. El reintento con
  nombres localizados (Nuvio) solo corre tras un fallo de búsqueda y
  `getTitleInfo` cachea la variante localizada aparte de la primaria.

### 8. Comparativa con implementaciones recientes (dic-2026) y huecos cerrados

Se compararon 9 repos activos entre oct y dic-2026 (`xuper-plugin/kino-plugin-embed69`,
`Kinoraaa/Kinora`, `epmyas2022/liss-tv`, `dariorea/drmovies`, `Anonimo-00/MiPlugin`,
`Kraptor123/Cs-Karma`, `ticolibre/NuvioLatam`, `HnDK0/external-sources`,
`nrahmouni/Naimpelis`). Consenso verificado en todos: mirrors `/vidurl/` o
`embed69.org/f/<imdb>[-SxEE]`, `dataLink` cifrado AES-256-CBC con clave
`SHA256(LINK_CHALLENGE+LINK_SALT)` (IV = primeros 16 bytes), respaldo PoW legacy
(`POW_CHALLENGE/DIFFICULTY/SALT`) y reto Anubis en el borde. Sobre esa base, huecos
que nosotros no cubríamos y ya están cerrados:

- **Formato plano sin cifrar (desde 2026-12-07):** `embed69.org/f/` sirve los
  servidores como `<li data-url data-lang="0|2">` en claro (HnDK0, Anonimo-00).
  `collectEmbed69PlainEmbeds` lo lee cuando no hay `dataLink`: `0`→Latino,
  `2`→Subtitulado (descartado, como en el payload cifrado), `data-download="1"`
  fuera, sin duplicados.
- **Referer socio para embed69.org:** solo contesta a peticiones de
  `sololatino.net` (xuper, Kinora). `embed69RefererOf` devuelve ese referer para
  hosts `embed69.*` y el origen propio para el resto de espejos.
- **Carrera de espejos StreamWish:** el mismo `/e/<id>` vive en ~20 dominios y
  varios siguen sirviendo el packer clásico mientras el principal ya migró al
  shell sunny (Kinora/liss-tv). `extractStreamWishLegacy` corre en paralelo
  sobre el host dado + espejos (`vibuxer`/`audinifer` primero) y devuelve el
  primer medio en orden de lista.
- **Espejos VidHide:** si el host dado cae, se prueba la familia
  (`vidhidepro`, `filelions.*`, `morencius`, …) en paralelo.
- **Extractores nuevos:** Vidara/oafsuwb (`POST /api/stream {filecode, device}`,
  liss-tv + Kinora) y Dropload/Supervideo (packer clásico, gemelos liss-tv).
  Además `mediaFromHtml` acepta `file:"…"` pelado, la forma habitual tras
  desempaquetar JWPlayer sin llaves.
- Lo que **no** se copió: resolución por TLS impersonado/proxy residencial
  (Kinora/Naimpelis) — fuera del modelo de despliegue; y el sondeo HLS de salud
  de liss-tv (su pipeline ya valida con `formatOf`/`publicUrl`).

## Variables de entorno

| Variable | Por defecto | Uso |
| --- | --- | --- |
| `ENTREPELICULAS_BASE` | `https://entrepeliculasyseries.nz` | primera base del proveedor |
| `ENTREPELICULAS_HOSTS` | — | espejos separados por coma (se prueban en orden) |
| `MEGADEDE_BASE` | `https://megadede.mobi` | primera base del proveedor |
| `MEGADEDE_HOSTS` | — | espejos separados por coma |
| `EMBED69_BASE` | `https://embed69.org` | rail `/f/<imdb>/` de último recurso |
| `EMBED69_REFERER` | socio (`sololatino.net`) en `embed69.*`, origen en el resto | override del `Referer` |

## Cómo verificarlo en vivo

No hay egress a los sitios desde el entorno de desarrollo. Para confirmarlo hace
falta, desde una red normal:

```bash
curl -s http://127.0.0.1:7002/stream/movie/tt0137523.json \
  | jq '[.streams[] | select(.name | test("EntrePeliculas|MegaDede"))]'
```

y repetir con `?providers=flixlatam,pelispedia` en `/[config]/stream/…`.
Ambos proveedores están activos por defecto desde que sus reproductores tienen
extractor propio (ver `docs/extractores-reproductores.md`).
