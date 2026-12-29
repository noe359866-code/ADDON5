# Extractores por reproductor

Qué hace el repo con cada player que publican Embed69, FlixLatam y PelisPedia.
Todos los extractores viven en `src/hostextract.js`, no ejecutan JavaScript,
respetan `fetchImpl`/`signal`/`trace` y devuelven `{ url, label, height?, referer }`
o `null`. La verificación se hace con fixtures locales (`npm test`), nunca contra
los sitios.

## Cobertura

| Reproductor | Hosts reconocidos (resumen) | Cómo se saca el medio |
| --- | --- | --- |
| StreamWish | `streamwish`, `hlswish`, `embedwish`, `wishfast`, `awish`, `vibuxer`, `hglink`… | `links = {"hls4": …}` / `file:` en el HTML o en el bloque P.A.C.K.E.R.; respaldo `/dl?op=view…` |
| FileMoon | `filemoon.*` + clones `.lol`, espejos de la lista | `/d/<id>`, `/e/<id>` o `/<id>/stream`; `file:` y `"hlsN"` |
| VidHide | `vidhide.*`, `minochinos`, `dintezuvio`, `dramiyos`, `callistanise`, `morencius`… | `/e/`, `/v/`, `/d/`, `/f/` → `sources`/`file`/`hlsN` |
| FileLions | `filelions.*` | `/v/`, `/e/`, `/d/` → `sources[0].file` |
| LuluStream | `lulustream.*`, `luluvid`, `luluvdo` | `/v/`, `/d/`, `/e/` → `sources:[{src}]` |
| MixDrop | `mixdrop.*`, `m1xdrop.*` | `/f/` → `/e/`; `MDCore.<var> = "//…mp4"` (empaquetado o plano) |
| Vidmoly | `vidmoly.*`, `vmoly.*` | `/embed-<id>.html`, `/w/<id>`, `/e/<id>` → `{file:"…"}` |
| Vidoza | `vidoza.*` | `/embed-<id>.html` → `<source src>` / `sourcesCode` |
| StreamHub | `streamhub.*`, `streamhls.*` | `/e/`, `/v/` → `file:` del player |
| Wolfstream | `wolfstream.*` | `/e/`, `/v/`, `/d/` → `{file:"…"}` |
| GoodStream, StreamHide, EarnVids, Lacloud, StreamVid, VidHidePro | `goodstream.one`, `gs.one`, `streamhide.*`, `earnvids.*`, `lacloud.*`, `streamvid.*` | mismo motor JWPlayer |
| OkRu | `ok.ru`, `odnoklassniki.ru`, `okru.link` | metadatos escapados (`\u0026`), ranking por etiqueta (`full`/`hd`/`sd`/`mobile`) |
| StreamLare | `streamlare.*`, `slmaxed.*` | POST a `/api/video/stream/get` con `id`; si falla, se lee la página |
| CDA | `cda.pl`, `ebd.cda.pl` | `/video/<id>/vfilm` → `player_data` (ofuscado/rot13) + calidades por JSON-RPC `videoGetLink` |
| Veev | `veev.to`, `veev.pro`, `poophq.com`, `doods.to` | diccionario de sufijos + `/dl?op=player_api&cmd=gi` → hex de la fuente |
| DoodStream | `dood.*`, `ds2play`, `dsvplay`, `playmogo`, `myvidplay`… | `/d/<id>` + `/e/<id>` → `pass_md5` + token |
| Streamtape | `streamtape.*`, `strcloud`, `tapewithadblock`, … | concatenación `ById(...)` + `&stream=1` |
| VOE | `voe.*` + espejos rotativos | `window.location.href` ofuscado con LUT |
| Uqload | `uqload.*` | `/embed-<id>.html` → `sources:[{file}]` |
| Fastream | `fastream.*` | `/embed-<id>` → packed `file:` |
| Nupload | `nupload.*` | lista de números ofuscados → URL + `?s=<sesz>` |
| Vimeos | `vimeos.*` | guard `#playback` (POST con cookies de sesión, hasta 3 rondas) → grant `XVSPlaybackGuard.create` o `CONFIG.pgRuntimeGrant`/`VIDAPI_CF_STREAM_RESPONSE` → `X-XVS-Playback`; embed anidado y packer legado de respaldo (guard solo si el proveedor lo permite) |

## Cómo se resuelve un host nuevo

1. `mediaFromHtml(html, base)` busca la primera evidencia de medio
   (`sources:[{file}]`, `file:`, `"hlsN":`, `<source src>`, `og:video:secure_url`),
   incluida dentro de bloques `eval(function(p,a,c,k,e,d)…)`.
2. Los literales se normalizan con `cleanMediaUrl` (`\/`, `\u0026`, `&amp;`, `//cdn`).
3. Si el resultado es un master HLS, `resolveHlsMaster` entrega la mejor variante;
   si es MP4/MKV/WebM se sirve tal cual.
4. Cada host declara su lista de rutas (`/e/{id}`, `/v/{id}`, `/embed-{id}.html`…)
   y su etiqueta; el despachador prueba **todas** las familias que encajan con el
   host, así que un dedicado que falla no impide el respaldo de StreamWish.

## Límites conocidos

- **Netu (hqq/watch_video)**: requiere una cadena de tokens (`ip.php`,
  `get_md5.php`, JS ofuscado con `unescape`) y el propio proyecto de referencia lo
  tiene deshabilitado. No se implementa: se documenta como pendiente.
- **DASH (`.mpd`)**: se descarta en la entrega, aunque el host lo publique.
- **Cloudflare/captcha**: los extractores no resuelven captchas interactivos; si
  el host los exige, el host queda sin streams (no se entrega el embed).

## Pruebas

- `tests/hostextract.test.js`: StreamWish, FileMoon, DoodStream, Streamtape, VOE,
  Nupload, Vimeos, `unpackEval`, `resolveHlsMaster`.
- `tests/hostextract-players.test.js`: MixDrop, VidHide, FileLions, LuluStream,
  Vidmoly, Vidoza, StreamHub, Wolfstream, OkRu, StreamLare, respaldo entre
  familias y utilidades (`mediaFromHtml`, `cleanMediaUrl`, `hostLabelOf`).
- `tests/cdapl.test.js`: CDA (id, `player_data`, `decryptCdaFile`, JSON-RPC de
  calidades, premium/geo) y Veev (diccionario, cortes, `/dl`), más el proveedor
  `cdapl` de punta a punta.
