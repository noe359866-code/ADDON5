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
| HDHub4u (`new19.hdhub4u.cl`) | hi, ta, te, en | Sitio vivo desde IP de centro de datos. La cadena de descarga **funciona**: ficha → `hubdrive.blog/file/<id>` → `hubcloud.mov/box/<id>` → `?t=` → URL firmada de R2 con el `.mkv` (354 MB de «Ghost Soldier» 480p). | Su buscador está apagado de cara al bot (`?s=` redirige a la portada, `wp-json` y el typesense interno dan 500) y el sitemap tiene 15 ficheros: habría que casar por slug en todos. Queda documentado como siguiente candidato: el resolutor de hubcloud es lo único que falta |
| 4khdhub (`4khdhub.lol`) | en, hi | Enlazado desde cada ficha de HDHub4u (versiones 4K) | Mismo motor hubcloud; se puede añadir en cuanto exista el resolutor |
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
