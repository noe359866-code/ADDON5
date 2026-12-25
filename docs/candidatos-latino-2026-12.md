# Candidatos de proveedores castellano/latino (diciembre 2026)

Estado tras añadir **Hackstore** (`hackstore.mx`, id `hackstore`). Solo se marca como
«verificado» lo que se comprobó contra el sitio real en esta sesión.

## Integrado en esta entrega

| Proveedor | Dominio | Vía | Estado |
|---|---|---|---|
| Hackstore | hackstore.mx | `wp-api/v1` (search + player), motor de LaMovie | Verificado: búsqueda devuelve posts, player devuelve embeds `latino - inglés` (vimeos, videoapp, voe) |

## Verificados como API compatible con el motor existente

| Proveedor | Resultado de la comprobación | Acción |
|---|---|---|
| Cinemitas | `cinemitas.com/wp-api/v1/search` → HTTP 500 | No integrado; reintentar más adelante |

## Candidatos pendientes (no integrados)

| Proveedor | Motivo | Próximo paso |
|---|---|---|
| PlayLatinSRC (`playlatinsrc.co`) | Embeds en español (Latino/Castellano/Subtitulado). Contrato ya documentado en el proyecto SAS5: `/custom/{movie\|serial}/{imdb}` con `data-resolve-token` y `POST /api/resolve`; token caduco | Portar el flujo de token a un módulo nuevo |
| SeriesMetro | Mismo ecosistema latino que Hackstore; trembed + admin-ajax (esencial-providers) | Localizar dominio vigente y comprobar `wp-api` |
| Magis VOD | Sesión anónima de dispositivo; URLs directas del CDN (esencial-providers) | Evaluar coste de sesión antes de integrar |
| Peliculify, Noveleria, Pelis4Du, SeriesLatino, DoDoPlay, MetaVidrios | Listados en repos públicos de add-ons latinos; sin verificar | Sondear dominio y API |
| Lat-Add, Nuve+, Peerflix, Duckstreams | Add-ons de Stremio (no scrapers web) | Fuera de alcance del motor HTTP actual |

## Notas

- El repo `esenciable/esencial-providers` (Nuvio) usa `hackstore2.com` con API nativa
  `/api/rest/...`. En esta sesión la ruta `hackstore.mx/wp-api/v1` fue la que respondió;
  se eligió por ser la que coincide con el motor ya probado del proyecto.
- Los embeds «latino - inglés» son audio dual; se etiquetan como Latino (idioma preferido).
- Configurable con `HACKSTORE_BASE` si el dominio cambia.
