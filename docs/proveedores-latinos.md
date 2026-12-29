# Proveedores latinos y castellanos — búsqueda de 10 (diciembre 2026)

Objetivo: ampliar la oferta **latina y castellana** del add-on con sitios que
sean scrapeables de forma estable (buscador propio, ficha con servidores y
embeds convertibles a HLS/MP4), sin repetir lo que ya está implementado.

Cómo se hizo la búsqueda (no hay egress a los sitios desde este entorno, así que
la evidencia es código de terceros mantenido + documentación pública):

- Canales del add-on Kodi **Alfa** (`alfa-addon/addon`, `plugin.video.alfa/channels/`,
  último commit 2026-11-13): 256 canales; de ahí salen los nombres, dominios y
  la estructura HTML de cada sitio (buscador, ficha, servidores, idioma).
- Repos de add-ons latinos (`TMaldonado460/latam_scrapper`,
  `mandinoidai/addon-latino`, `Seusara/streamflix-stremio-addon`,
  `xteventexgm/stremio-pelispedia`) para confirmar familias de CMS y espejos.
- El propio registro del repo, para no duplicar ni revivir IDs retirados.

## Ya implementados en este repo (no se repiten)

`cuevana`, `homecine`, `cinejoy`, `poseidonhd`, `lamovie`, `entrepeliculas`,
`megadede`, `cinecalidad`, `pelis182`, `hackstore`, `vimeus`, `pelispanda`,
`hdplay4u`, `moviemaster`, `pelisplushd`, `repelis24`, `cinesrc`, `bikiniflix`,
`moanatv`, `vixsrc`, `vidprime`, `unlimplay`, `seriesmetro`, `fanpelis`,
`pelisjuanita`, `primesrc` (`flixlatam` y `pelispedia` ya van en la lista por defecto).

## Los 10 seleccionados

| # | ID | Sitio / espejos | Catálogo | Ruta verificada | Idioma | Estado |
|---|----|-----------------|----------|-----------------|--------|--------|
| 1 | `cine24h` | cine24h.online, cine24h.net (esp./sub.) | Películas + series | `/?s=` → ficha → `<div class="drpdn">` por audio → `li[data-src]` en **base64** → hostextract | Latino / Castellano / SUB | **Implementado** (opt-in) |
| 2 | `pelisforte` | www1/www2.pelisforte.se, pelisforte.co | Películas + series | `/?s=` → ficha → `<section class="player">` con `iframe[data-src]` (`?h=` → `r.php?h=`) + `span.server` "Servidor - LAT" | Latino / Castellano | **Implementado** (opt-in) |
| 3 | `seriesflix` | seriesflix.buzz/.fit/.space/.pics/.lat/.video | Series (tema TPost) | `/?s=` → ficha → `li > div[data-url]` base64 por episodio; servidores femax20/embed/dood/waaw | Latino / Castellano | **Implementado** (opt-in; el ID estaba retirado y vuelve) |
| 4 | `peliculasflix` | peliculasflix.co (API `fluxcedene.net`) | Películas + series | GraphQL `detailFilm(slug)` / `detailSerie` con `languages[]`; embeds por idioma | Latino / Castellano | Candidato (API, patrón `lamovie`) |
| 5 | `dospelis` | dospelis.online | Películas + series | dooplay con **AJAX**: `ul#playeroptionsul > li[data-post|nume|type]` → `wp-admin/admin-ajax.php` (`doo_player_ajax`) → iframe; audio por bandera (`flags/mx.png`) | Latino / Castellano / VOSE | Candidato (requiere POST) |
| 6 | `pelismaraton` | pelismaraton.me/.nu/.in/.com | Películas + series | Ficha → `div.Video iframe` → segunda ficha → **embed69.org** (ya resuelto en este repo) | Latino / Castellano | Candidato (encadena con `embed69.js`) |
| 7 | `cuevana2` | cuevana2.run, cuevana2.biz, cuevana2.io | Películas + series | Next.js: `__NEXT_DATA__` con `{cyberlocker, result}` agrupados por audio; buscador `/search?q=` | Latino / Castellano / SUB | **Retirado** (2026-12: sin dominio vivo confirmado; sustituido por el `cuevana` unificado) |
| 8 | `pelisflix` | pelisflix.biz/.casa/.codes/.art (28) | Películas + series | mismo tema TPost que SeriesFlix (`div[data-url]` base64); espejos rotativos | Latino / Castellano | **Implementado** (opt-in) |
| 9 | `divxtotal` | divxtotal.foo/.io/.ac/.cat/.dev | Películas (castellano, España) | `/?s=` → ficha → enlaces de hosts (generictools) + torrents | **Castellano** | Candidato (castellano puro; mucho enlace de descarga) |
| 10 | `latanime` | latanime.org | Anime en castellano/latino | catálogo propio por slug; 8 hosts por episodio | Castellano / Latino | Candidato (anime; el repo ya tiene `kaizoku`) |

### Descartados con motivo

| Sitio | Motivo |
|-------|--------|
| `pelisplus` (pelisplus.lat/.mov/.ninja) | ID **retirado** en este repo (dominio incautado en su día). Alfa lo sigue usando, pero revivir el ID reactivaría configuraciones antiguas: si se quiere, entra con ID nuevo |
| `pelismaraton` | su reproductor **es embed69** con el IMDb del título, que este repo ya resuelve (`entrepeliculas`, `megadede`): añadirlo duplicaría los mismos streams |
| `peliculasflix` | su API GraphQL (`fluxcedene.net/api/gql`) exige la cabecera `x-access-platform` que genera `alfaresolver.rayo()`: sin ese token el POST no se puede reproducir de forma fiable |
| `sololatino.net` | `/buscar` responde 403 y Cloudflare Turnstile a IPs de datacenter (ya documentado como retirado) |
| `hdfull` | requiere **login** y mantiene sesión/JS propio: 1.760 líneas en Alfa, mantenimiento caro |
| `cuevana3` (www3.cuevana3.is) | la lista de players queda detrás de Cloudflare según IP |
| `repelishd` | redirige al ecosistema **CineHDPlus**, ya cubierto vía `unlimplay` |
| `veoh.com` | no es catálogo latino, es un host de vídeo |
| `pelisplushd` | ya implementado |

## Qué se añadió

- `src/latinowp.js`: motor único de la familia «WordPress latino + servidores»
  con un perfil por sitio (`LATINOWP_SITES`), extractores `cine24h` y
  `pelisforte` y respaldo **DooPlay** + iframes de hosts conocidos.
- `cine24h`, `pelisforte`, `seriesflix` y `pelisflix` registrados (Cuevana2 se retiró en 2026-12, sin dominio vivo)
  como **condicionales** (opt-in): su estructura está portada y cubierta por
  pruebas con fixtures, pero no hay verificación en vivo desde este entorno.
  SeriesFlix recupera un ID que este repo tenía retirado: el canal de Alfa
  (2026-11) lo mantiene con dominios nuevos (`.buzz/.lat/.space/.fit/.pics/.video`).
- Prefijos `cine24h:`, `pelisforte:`, `seriesflix:` y `pelisflix:`
  en el manifiesto, tarjetas en la web,
  `providerIdHints`, enlaces en el doctor y variables `<SITIO>_BASE` para
  cambiar espejos sin tocar código.
- `tests/latinowp.test.js` (21 pruebas): parseo de todas las estructuras,
  idioma a tres estados (audio / desconocido / subtitulado), episodios
  (`T1E2`, `1x02`, `S01E02`), espejos y punta a punta película y serie.

## Cómo activarlos

```
# elegirlos en el enlace personal (?providers=cine24h,pelisforte) o:
STREAM_PROVIDERS=...,cine24h,pelisforte
# espejo propio cuando el dominio rote:
CINE24H_BASE=https://cine24h.net
PELISFORTE_BASE=https://pelisforte.co
```

## Siguiente paso sugerido (en orden de coste/valor)

1. `dospelis`: dooplay con AJAX (`doo_player_ajax`); hace falta soporte de POST
   en la capa HTTP del repo.
2. `divxtotal`: castellano puro, pero publica sobre todo enlaces de descarga y
   torrents; solo valdría la parte de hosts directos.
3. `latanime`: anime en castellano/latino con catálogo por slug; el repo ya
   tiene `kaizoku` como referencia de anime.
4. `peliculasflix`: si algún día el token `x-access-platform` es estable.
