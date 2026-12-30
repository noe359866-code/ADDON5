# Candidatos de proveedores de anime (diciembre 2026)

Investigación pedida el 2026-12-29: proveedores de anime en **polaco, español
latino, hindi, inglés y más idiomas**. Lo que dice cada tabla se midió con
`fetch` real **desde GitHub Actions** (el sandbox de desarrollo no tiene
salida a esos dominios: todo da `ECONNRESET`), con seis sondas temporales que
después se retiraron. «Responde» significa HTTP 200 sin reto de Cloudflare.
Lo que no se pudo cerrar se dice tal cual; no hay rutas inventadas.

Resumen de lo aprovechable hoy:

| Idioma | Candidato | Cadena | Estado |
|---|---|---|---|
| **Polaco** | **Docchi** (`docchi.pl` + `api.docchi.pl/v1`) | API pública por anime: `episodes/latest` → `anime_id` → `episodes/count` → `episodes/find/{anime_id}/{n}` → reproductores propios (Vidara, CDA, Voe, Dood, Uqload, Mp4upload, Vidmoly, Yourupload, Byse, VK, Mega, Rumble, DTube, content.st) | **Mejor candidato del idioma**. Medido: 16 reproductores para un episodio; **3/16 resolvieron con lo que ya tenemos** (Vidara HLS 1080p, Vidmoly, CDA `.mpd`). El resto exige añadir hosts que el add-on no tiene (mega, mp4upload, yourupload, rumble, vk, vidara clones, content.st) |
| **Español/latino** | **animeav1.com**, **monoschinos.st**, **tioanime.com** | `animeav1`: `/catalogo?search=` → ficha con `episodes: [..]` → `/media/<slug>/<n>` → `embeds: [{server, url}]`; `monoschinos.st`: `buscar?q=` → `/ver/<slug>-episodio-N` → iframes; `tioanime.com`: `/directorio?q=` → ficha con `var episodes` y `var anime_info` → `/ver/<episodio>-<n>` → `var videos = [[host, url], …]` | **Responsables y con cadena**. Les faltan hosts: **Voe / Byse / FileMoon fallan** desde IP de datacenter (Byse ya documentado: captcha/playback 403), y Mega, MP4Upload, YourUpload, OkRu, Netu, StreamSB, v.tioanime.com, hqq.tv no tienen extractor. `voe.sx` sí está en el add-on pero devolvió `null` en la prueba en vivo |
| **Hindi** | **SubDubAnime** (`subdubanime.site` + `blakiteapi.xyz`) | Catálogo JSON por TMDb (`getAllAnime.php`: 95 películas + 280 series + dramas), episodio con `get.php?tmdbId=&id=<temporada>-<ep>` → `dataId` + `qid` → CDN directo `hugh.cdn.rumble.cloud/video/<dataId>.<código>.mp4` (códigos 240/360/480/720/1080 → `oaa/baa/caa/gaa/haa`) | **Fiable para una API TMDB**: los tres primeros ficheros devolvieron **HTTP 206 `video/mp4`** desde el runner. Además trae `rid` de Rumble por temporada. Único pero: el buscador `?s=` del sitio devuelve 429 y el host decide por TMDb, no por título libre |
| | **Tooniboy** (`tooniboy.xyz`) | `/s?q=…&type=series` → `/series/<slug>` → temporadas (`a.season-btn[data-url]`) → `/episode/<slug>-1x1/` | Responde 200 y su buscador sirve fichas. Embeddings: `rubystm.com` (StreamRuby: POST `/dl` con `file_code`) y `abyssplayer.com`; **ninguno de los dos está en `hostextract.js`** |
| **Inglés** | **AnimeHeaven** (`animeheaven.me`) | `search.php?s=` → `anime.php?<id>` → clave de 32 hex (`gate(…)`) → `gate.php?key=&anime=` con cookie `key=` → **URLs `video.mp4?…` directas** | **Lo más limpio en inglés**: 7 URLs `video.mp4`, la primera respondió **HTTP 206** en la primera pasada (en la segunda el buscador no devolvió ficha: conviene reintentar antes de implementar) |
| | **AnimeGG** (`animegg.org`) | `search?q=` (clases `mse`/`first`) → `/series/<slug>` → episodio → `<iframe>` → reproductor con `var videoSources = [{file, label}]` | El reproductor es propio: **no depende de hosters externos**, sirve `file` directo. El buscador respondió 200, pero el marcado que busca la extensión (`.mse`) no apareció en las dos pasadas |
| | **Asiaflix, AnimeNoSub, AnimeTake, AniHQ, AniPM** | — | Con **reto de Cloudflare** desde el runner: no se pueden medir sin resolver el reto, y el add-on no lo hace |
| **Más idiomas** | ver tabla final | | |

---

## 1. Polaco

### Docchi — el único con cadena completa

- **Sitio**: `docchi.pl` (responde 200, 667 KB, «docchi - Twoja biblioteka anime»).
  **API pública**: `https://api.docchi.pl/v1` (responde 200 sin cabeceras raras).
- **Protocolo** (leído en el add-on Stremio `skoruppa/docchi-stremio-addon` y
  comprobado en vivo):
  1. `GET /episodes/latest?limit=N` → `[{anime_id, anime_episode_number, translator_title, title, title_en, cover}]`
     (36 elementos en la prueba).
  2. `GET /episodes/count/{anime_id}` → lista de episodios disponibles
     (`[{anime_id, anime_episode_number, isInverted, …}]`).
  3. `GET /episodes/find/{anime_id}/{n}` → **16 reproductores**:
     `{player, player_hosting, translator_title, isInverted}`.
  4. Cada `player` es un embed (o directo) que hay que resolver.
- **Reproductores medidos para `kyouran-reijou-nia-liston` ep. 6** (16 en total;
  con `extractHostStream` / `extractByse` del repo):

  | Host | URL (sin query) | Resultado con nuestros extractores |
  |---|---|---|
  | VIDARA | `vidara.so/e/…` | **sin medio**: `vidara.so` no está en `VIDARA_HOST_RE` (solo `vidara.to/com/net/org`, `oafsuwb.com`, `vjobaio.*`). El protocolo es el mismo (`POST /api/stream {filecode, device:"web"}` → `streaming_url` HLS 1080p); **añadir los clones arregla este host** |
  | CDA | `ebd.cda.pl/620x368/…` | **OK** → `.mpd/upstream` (DASH; el add-on mantiene DASH salvo `STREAM_DROP_DASH=1`) |
  | VIDARA | `vidara.to/e/…` | **OK** → `s7-s501690.s1q2105.com/hls/…/index_1920x1080.m3u8` |
  | VIDMOLY | `vidmoly.org/embed-….html` | **OK** → `prx-r-f-1.vmpx.online/hls2/…/master.m3u8` |
  | MEGA, RUMBLE, VK, DTUBE, CONTENTST, MP4UPLOAD, YOURUPLOAD | `mega.nz/embed`, `rumble.com/embed`, `vk.com/video_ext.php`, `play.d.tube`, `content.st`, `mp4upload.com/embed`, `yourupload.com/embed` | sin extractor en el add-on |
  | VOESX | `voe.sx/e/…` | `null` (existe extractor; hoy devuelve vacío) |
  | DOOD, UQLOAD | `playmogo.com/e/…`, `uqload.vc/e/…` | `null` (Dood/Uqload tienen extractor; fallaron en la prueba) |
  | FILEMOON / Byse | `bysesukior.com/e/…` | `null` (Byse da 403 de captcha desde datacenter, ya documentado) |
  | VIDARA | `ykfrtza.com/e/…` | sin extractor (otro clon de Vidara) |

- **Veredicto**: buena fuente **polaca** con API estable y reproductores
  propios. Cobertura actual 3/16; con los clones de Vidara sube a ~5/16. Para
  que sirva de verdad hay que sumar un extractor de Vidara con los dominios
  reales y decidir si se aceptan hosts sin extractor (no: el add-on no devuelve
  embeds crudos).
- **Nota**: la API se indexa por `anime_id` (slug), no por MAL. El add-on
  Stremio traduce MAL → slug con `GET /series/related/{q|mal_id}`; aquí habría
  que hacer lo mismo con el título o un id externo.

### Otros polacos

| Sitio | Respuesta | Nota |
|---|---|---|
| `wbijam.pl` | 200 (122 KB) | catálogo; sin API pública probada |
| `animeni.pl` | 200 (176 KB) | catálogo; sin API pública probada |
| `animezone.pl` | 200 (1,7 MB) | catálogo; sin API pública probada |
| `desu-online.pl` | 200 (10 KB) | «widzimy sie na Discordzie»; sitio mínimo |
| `shinden.pl` | HTTP 467 | bloqueo de datacenter |
| `ogladajanime.pl` | **reto CF** | su buscador (`POST manager.php?action=get_search`) no responde desde el runner |
| `naszeanime`, `fumetsu`, `anime-odcinki` | **reto CF** | — |
| iitv.info, fili.cc, vizjer.pl | ya descartados en la investigación anterior (`candidatos-multilenguaje-2026-12.md`) | — |

## 2. Español / latino

### animeav1.com — cadena limpia, hosts con huecos

- `/catalogo?search=` → ficha `/media/one-piece` (200; 1180 episodios en
  `episodes: [ {id, number} ]`) → episodio `/media/one-piece/1` → bloque
  `embeds: […], downloads: […]` con pares `{server, url}`.
- **Embeds medidos** (episodio 1): `HLS` (`player.zilla-networks.com/play/…`),
  `UPNShare` (`animeav1.uns.bio`), `Voe` (`voe.sx/e/…`), `Byse`
  (`byselapuix.com/e/…`), `MP4Upload` (`mp4upload.com/embed-….html`).
- Ninguno resolvió con nuestros extractores: Voe devolvió `null`, Byse es
  captcha/403, y zilla/uns/mp4upload no tienen extractor. La extensión de
  Aniyomi resuelve `player.zilla` por HLS y `uns.bio` con un AES-CBC propio.
- La cadena **sí es aprovechable** si se añaden esos extractores; hoy no.

### monoschinos.st — buscador y ficha vivos, hosts difíciles

- `buscar?q=` → `/anime/one-piece` → `/ver/one-piece-episodio-1` (200).
- Episodio con 4 hosts: `mega.nz`, `filemoon.sx/d/…`, `voe.sx/e/…`,
  `mp4upload.com/…`. Con nuestros extractores: **FileMoon `null`, Voe `null`**,
  y mega/mp4upload sin extractor. `buscar?q=` responde 200 con coincidencias.

### tioanime.com — `var videos` con 7 hosts, todos fuera de cobertura

- `/directorio?q=` respondió 200 y devolvió ficha (`/anime/one-piece…`); la
  primera coincidencia fue un especial de 1 episodio, pero la ficha trae
  `var episodes = [..]` y `var anime_info = ["…", "<slug>", …]`; el episodio es
  `/ver/<slug>-<n>`.
- En el episodio: `var videos = [[host, url], …]` con 7 hosts: Mega,
  YourUpload, Amus (`v.tioanime.com/embed.php`), StreamSB (`embedsb.com`),
  Okru (`ok.ru/videoembed/…`), Maru (`my.mail.ru/video/embed/…`), Netu
  (`hqq.tv/player/embed_player.php`). Solo Okru tiene extractor en el add-on y
  aquí devolvió `null`; el resto no está.

### Resto en español (sondas 1–2)

| Sitio | Respuesta | Nota |
|---|---|---|
| `latanime.org` | 200 (118 KB) | ficha `/anime/…` y episodios en `data-player` (base64); el buscador `?q=` con Cloudflare respondió 200 en la sonda 1 pero en la 3 no se encontró ficha. Queda como candidato secundario |
| `serieskao.top` | 200 | ficha `/serie/one-piece` dio 403 en la sonda 2 (probable WAF por ruta) |
| `animeflv.one` | 200 | clon de AnimeFLV (el original `animeflv.net` está muerto: pantalla negra, hosters caídos) |
| `mundodonghua.com` | 200 | donghua en español; ficha y buscador sin probar a fondo |
| `animefenix.com` | `ECONNREFUSED` | caído |
| `animeid.sx` | `ENOTFOUND` | dominio inexistente |
| `jkanime.net`, `animelatinohd.com`, `katanime.net`, `verani.me`, `anime-jl.net`, `somosanime.com` | **reto CF** (o HTTP 200 sin ficha) | no medibles desde el runner |

## 3. Hindi

### SubDubAnime — la cadena más limpia que se encontró

- Catálogo JSON: `GET https://blakiteapi.xyz/api/getAllAnime.php` → 200,
  **95 películas + 280 series** (+ dramas), cada uno con `tmdbId`,
  `originalTmdbId`, `title`, `language`, `TMDB_DATA`, `rid` y, en series,
  `seasons[n].rid` (mapa episodio → id de Rumble).
- Episodio: `GET https://blakiteapi.xyz/api/get.php?tmdbId=<id>` (película) o
  `?tmdbId=<id>&id=<temporada>-<ep>` (serie) → `{dataId, qid, format, quality}`.
- Entrega: `https://hugh.cdn.rumble.cloud/video/<dataId>.<código>.mp4`, con
  códigos 240→`oaa`, 360→`baa`, 480→`caa`, 720→`gaa`, 1080→`haa`.
  **Medido**: los tres primeros devolvieron `HTTP 206 video/mp4` de 1024 bytes
  con `Range`. Es **MP4 directo, sin extractor**.
- El `?s=` del sitio (`subdubanime.site`) responde **429** y el www da 429; no
  hace falta: el catálogo y los episodios salen de la API JSON.
- Pago: es una fuente **por TMDb** (como MovieMaster), así que encaja con el
  flujo por id externo; para búsqueda libre hay que recorrer `getAllAnime.php`.

### Tooniboy

- `/s?q=&type=series` → 200, 16 fichas (`/series/lego-one-piece`) →
  `a.season-btn[data-url]` → `/episode/lego-one-piece-1x1/` → embeds
  `rubystm.com/e/…` (StreamRuby, POST `/dl` con `file_code`) y
  `abyssplayer.com/e…`. Ambos fuera de `hostextract.js`. Tooniboy también tiene
  sección de películas (`/movies/`).

### Otros hindi

| Sitio | Respuesta | Nota |
|---|---|---|
| `watchanimeworld.ro` | 200 (150 KB) | usa Abyss (sin extractor) y `/wp-json/zpp/` |
| `desidubanime.me` | **reto CF** | — |
| `yomovies.academy` | **reto CF** | — |
| `animesalt.cx` | **reto CF** | — (su variante .me en inglés responde 200) |
| `watchanimeworld.top` | **reto CF** | — |

## 4. Inglés

### AnimeHeaven — el candidato más simple

- `search.php?s=` → 200; ficha `anime.php?<id>` → clave gate de 32 hex
  (`gate('…')` o `id="…"`) → `gate.php?key=<k>&anime=<id>` con **cookie
  `key=<k>`** → el HTML trae **7 URLs `https://…/video.mp4?…` directas**.
- **Medido**: la primera respondió `HTTP 206` con `Range`. En la segunda pasada
  (sonda 6) el buscador no devolvió ficha: puede ser intermitente o un cambio de
  marcado; conviene repetir el sondeo antes de implementarlo.
- No usa hosters externos ni ofuscación: el reto es solo la cookie de la gate.

### AnimeGG — reproductor propio

- `search?q=` → 200, 63 KB; los resultados son `/series/<slug>` (clases `mse`,
  `first`, `media-body`). La extensión de Aniyomi lee `.mse` y `h1`; en la
  sonda 5 el patrón `.mse` no apareció en el HTML servido al runner (sí en la
  6 la clase `mse` estaba presente en el listado de clases).
- Reproductor: `<iframe>` → página con `var videoSources = [{file, label}]`;
  la extensión corrige las claves sin comillas y usa `file` directo (con
  `Referer: https://<host>/`). No hay hosters de terceros.
- Es el **mejor patrón en inglés** si el marcado del buscador se confirma.

### Otros ingleses que responden

| Sitio | Respuesta | Nota |
|---|---|---|
| `animesuge.cz` | 200 (141 KB) | busca por `#ani-seasons`, `/ajax/episode/list/<id>?vrf=` (RC4+base64), servidores con `data-link-id`; más complejo (VRF propio) |
| `animesalt.me` | 200 (185 KB) | usa Abyss/Universal/VidMoly; Animesalt sin extractor de Abyss |
| `9anime.org.lv` | 200 (259 KB) | catálogo vivo |
| `animetoki.com` | 200 (163 KB) | usa CloudExtractor |
| `blzone.net` | 200 (137 KB) | FileMoon, MixDrop, MP4Upload, StreamTape, VidGuard, Voe (mitad cubiertos) |
| `mkissa.to` | 200 (21 KB) | su API `api.mkissa.net` da reto CF; servidores propios con XOR (`allanimenews` …) |
| `animesogo.to`, `aniwave.to`, `animeparadise.moe`, `hianime.to` | 200 o timeout | pendientes de cadena |
| `animepahe.pw`, `kickassanime`, `animenosub.to`, `animetake.tv`, `asiaflix.net`, `anihq.cc`, `anipm.pk`, `ani.pm` | **reto CF** | no medibles sin resolver el reto |
| `animeheaven.me` (2ª pasada) | buscador sin ficha | ver arriba |

## 5. Más idiomas

| Idioma | Sitio | Respuesta | Candidato |
|---|---|---|---|
| **pt** | `animesdigital.org` | 200 | único portugués sin reto CF; los demás (animefire, betteranime, animesonlinecc, anitube, goyabu, sushianimes) dan **reto CF** |
| **de** | `aniworld.to`, `serienstream.to`, `anime-base.net` | 200 | catálogo alemán; `anime-loads.org` da DDoS-Guard 403; `anime-stream.to` CF |
| **fr** | `voiranime.cx` | 200 (213 KB) | único francés vivo sin reto; otakufr timeout, resto CF |
| **it** | `animeworld.ac`, `animemars.org` (AnimeSaturn) | 200 | animeunity CF, aniplay timeout |
| **ar** | — | okanime 525, resto CF/timeout | ningún candidato |
| **id** | `samehadaku` (`v2.samehadaku.how`), `oploverz` (`aku.oploverz.diy` → redirige a `oploverz.plus`) | 200 | otakudesu y kuramanime CF; nimegami timeout |
| **ru** | `animelib.org`, `animego.studio`, `animevost.org`, `yummyanime` | 200 | todos responden |
| **tr** | `asyaanimeleri.top` | 200 | anizm, tranimaci, animeler CF |

## 6. Qué hacer con esto

1. **Docchi (pl)** es la mejor incorporación para el idioma polaco: API
   pública, 16 reproductores por episodio y 3 que ya resuelven. Antes hay que
   añadir los clones de Vidara a `VIDARA_HOST_RE` y decidir qué hacer con los
   hosts sin extractor (Mega, Rumble, VK, MP4Upload, YourUpload, content.st).
2. **SubDubAnime (hi)** es la más barata de implementar: todo JSON por TMDb y
   `.mp4` directo, sin extractores. Puede servir como proveedor condicional por
   TMDb.
3. **AnimeHeaven (en)** y **AnimeGG (en)** son las dos siguientes si se
   confirma su marcado: ambas entregan fichero directo sin hosters externos.
4. **animeav1 / monoschinos / tioanime (es)** tienen cadena pero dependen de
   hosts que hoy no resuelven (Voe, Byse, FileMoon) o que no existen en
   `hostextract.js` (Mega, MP4Upload, YourUpload, zilla, uns, okru, netu, etc.).
   Sin añadir esos extractores no aportarían streams.
5. Los dominios con **reto de Cloudflare** no son incorporables sin un
   resolvedor del reto, que el add-on no implementa (y no se va a simular).

## Notas de método

- Sondas: 6 ejecuciones en Actions (runs `52637468521`, `52637742530`,
  `52638139354`, `52638340314`, `52638542631`, `52638796681`). Los scripts y
  workflows eran temporales y se retiraron tras la investigación.
- El `sanitizeTrace` del repo corta la línea en el primer `?` y redacta claves;
  por eso algunas URL de los informes aparecen sin query.
- Las extensiones de Aniyomi (`yuzono/anime-extensions`) y el add-on Stremio de
  Docchi se usaron solo como **fuente de protocolo**; los resultados marcados
  como «medido» son respuestas reales del runner.
