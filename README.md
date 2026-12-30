# Raptor · Add-on de Stremio (solo streams)

Add-on de **Stremio** que resuelve streams desde:

- **4movie.in** (HLS y archivos de video directos)
- **cinemaos.live** (MP4 de películas y episodios)
- **svstream.cc** (HLS de películas y episodios)
- **cyneva.space** (HLS y archivos de video de películas y episodios)
- **gnulahd.nu** (incluido `ww3.gnulahd.nu`; Vidara y archivos directos)
- **7movies.mn** (calidades MP4, HLS y subtítulos vía VidLink; respaldo de descargas directas)
- **movy.sc** (HLS Auto y calidades de sus servidores, payload cifrado MVM1)
- **cinesrc.st** (extractor directo de su reproductor: telemetría + server action de Next.js; HLS/MP4/MKV)
- **1flow.st** (ciudades de wecollege + servidores peak/dcloud de vidzee, HLS)
- **movieboxonline.net** (MovieBox: búsqueda por título con JWT anónimo y
  MP4360P–1080P vía `subject/play` con respaldo `subject/download`; el CDN
  exige Referer del sitio)
- **Netnaija, M2Box y OfficialMovieBox** (adaptadores condicionales del mismo
  motor H5, con parser, JWT, etiquetas y Referer independientes; opt-in)
- **NetMirror** (`netmirror.ltd` y su espejo `netmirror.film`; condicional:
  puente TMDb del reproductor, MP4/HLS directos con Referer del sitio)
- **Cine24h, PelisForte, SeriesFlix y PelisFlix** (condicionales:
  familia «WordPress latino + servidores»; buscador propio, servidores
  etiquetados por audio y embeds convertidos a HLS/MP4 directo. Ver
  `docs/proveedores-latinos.md`)
- **Archive.org** (condicional: películas polacas con licencia declarada en los
  metadatos; IDs propios o título/año exacto, solo MP4/MKV directos)

Las fuentes entregan solo HLS, MP4 u otros archivos compatibles con
Stremio: está prohibido entregar embeds o enlaces externos (`externalUrl`),
así que un proveedor sin medio directo no entrega nada. No incluye catálogo. 4movie
acepta los IDs IMDb habituales de Stremio y también sus enlaces y aliases;
CinemaOS, SvStream y Cyneva se indexan por TMDb, pero aceptan tanto su
prefijo (`cinemaos:550`) como los IDs IMDb/TMDb genéricos de Stremio, que se
convierten con Cinemeta; los proveedores nuevos también entienden los IDs
IMDb (Cinemeta los convierte a TMDb o a título).
GnulaHD y UniqueStream usan los identificadores indicados abajo (su ID propio
o su enlace: no tienen búsqueda pública verificada por IMDb).

## Instalación

### Beamup

El proyecto usa el buildpack de Node de Beamup: `Procfile` ejecuta `npm start`,
Node está fijado a `22.x` y el servidor escucha `PORT` y `0.0.0.0`. No necesita
Docker ni un servicio adicional.

Para desplegar desde tu equipo:

```bash
npm install -g beamup-cli
beamup config a.baby-beamup.club <tu-usuario-github>
beamup
# En el primer despliegue, usa addon5 como nombre del proyecto.
# Para actualizaciones posteriores: beamup deploy
```

Beamup requiere que la clave pública SSH de ese equipo esté añadida a tu cuenta
de GitHub. El CLI imprime la URL del proyecto; con el host oficial, el
manifiesto tiene esta forma:
`https://<hash>-addon5.baby-beamup.club/manifest.json`. Instala esa URL en
Stremio. `beamup.json` se genera localmente y está ignorado por Git.

También está incluido el workflow **Desplegar en Beamup** en GitHub Actions.
Se ejecuta automáticamente con pushes a `main` y a las ramas de preview
`arena/**`, y también puede dispararse manualmente. No usa claves estáticas:
en cada ejecución genera una clave SSH
efímera, la registra en tu cuenta (Beamup la autoriza leyendo
`https://github.com/<usuario>.keys`), empuja el commit y revoca la clave al
terminar, aunque el despliegue falle.

Configúralo una sola vez: crea un PAT — fine-grained con permiso de cuenta
**Git SSH keys → Read and write** y _Resource owner_ tu usuario, o clásico con
el scope `admin:public_key` — y guárdalo como secreto `BEAMUP_GH_TOKEN` en
Settings → Secrets and variables → Actions; después, los pushes a `main` o
`arena/**` lo ejecutarán (el `workflow_dispatch` sirve para reintentos).
**Sin variables que configurar**: el host
(`a.baby-beamup.club`), el propietario del repo y el proyecto (`addon5`) van
fijos en el workflow, y el logo y el fondo del manifiesto tampoco necesitan
ninguna variable —la app reconstruye sola el dominio público de Beamup
(`<hash>-addon5.baby-beamup.club`) desde el Host interno con el que le llega
la petición (ver `requestOrigin` en `src/index.js`). El workflow ejecuta las
pruebas, despliega y comprueba `/manifest.json`; los pushes a `main` y
`arena/**` lo disparan automáticamente.

**Variables en Beamup: no hay que tocar ningún panel.** El panel de Beamup no
tiene sección de variables de entorno, así que el add-on **no depende de que
fijes nada**: sin configuración arranca con los valores por defecto (los
proveedores que necesitan un dato opcional —`TMDB_TOKEN`,
`MOANATV_PASS`…— simplemente se saltan y el resto sigue aportando; el `/debug`
usa un token temporal del log de arranque). Si algún día quieres fijar alguna,
la app corre sobre Dokku y el workflow **Desplegar en Beamup** ya lo hace solo:

```text
Settings → Secrets and variables → Actions
  · un secreto por variable (TMDB_TOKEN, MOANATV_PASS,
    DEBUG_TOKEN, METRICS_TOKEN, VIMEUS_VIEW_KEY…), o
  · un único secreto ADDON_ENV con líneas CLAVE=valor (acepta comentarios con #)
```

En cada despliegue el paso «Fijar variables del add-on» reúne esos secretos con
`node scripts/beamup-env.js` y los aplica con
`dokku config:set --no-restart <app> …` **antes** del push, así que entran en
esa misma versión. Los valores se enmascaran en el log (`::add-mask::`) y solo
se imprimen los nombres; en el primer despliegue la app todavía no existe y el
paso deja un aviso —re-ejecuta el workflow y quedan fijadas—. El nombre `<app>`
es el primer segmento del subdominio (`abc123-addon5` en
`https://abc123-addon5.baby-beamup.club`).

Para verlas o fijarlas a mano (por ejemplo desde tu máquina, con tu clave SSH de
Beamup ya registrada):

```bash
npm run beamup:env -- --file .env.beamup      # resumen: qué se fijaría (sin valores)
BEAMUP_URL=https://<tu-host> BEAMUP_SSH_KEY=~/.ssh/id_ed25519 \
  npm run beamup:env -- --apply               # aplica por SSH con dokku config:set
ssh dokku@a.baby-beamup.club config:set <app> TMDB_TOKEN=<valor>
# config:set reinicia la app salvo --no-restart; el token aplica al instante
```

Y si prefieres no configurar `DEBUG_TOKEN`, sigue disponible el token temporal:
al arrancar, el servidor genera uno efímero y lo imprime una sola vez en su log
(`[addon] token temporal de /debug…`). Cópialo del log de la app
(`ssh dokku@a.baby-beamup.club logs <app>`) y úsalo al momento:

```bash
curl -H "Authorization: Bearer <token-del-log>" \
  https://<tu-host>/debug/movie/tt0111161
```

Rota en cada reinicio/despliegue: no compartas el log con el token.

### Local o Render

```bash
npm install
npm start          # http://localhost:7000
```

En Stremio, instala `https://<tu-dominio>/manifest.json`. `render.yaml` sigue
preparado para Render con health check en `/health`.

El despliegue es automático tras cada push a `main` con las pruebas en verde:
Beamup se publica desde su workflow y el job **Desplegar en Render** de CI
dispara el deploy hook del servicio. Para activarlo una sola vez: en Render,
servicio → **Settings → Deploy Hook**, copia la URL y guárdala como secreto
`RENDER_DEPLOY_HOOK` en Settings → Secrets and variables → Actions. Sin ese
secreto el job no toca nada (queda el auto-deploy del panel de Render si lo
tienes activado). Ojo: si GitHub no arranca los workflows (p. ej. por un
problema de facturación de la cuenta), no se despliega nada hasta resolverlo;
al recuperarse, re-ejecuta **Desplegar en Beamup** desde la pestaña Actions
para publicar lo que falte. Los enlaces de reproducción
se resuelven al consultar el add-on; no se almacenan videos en este repositorio.

Con Docker (Fly.io, Railway, Cloud Run…): `docker build -f Dockerfile.example -t raptor .`
y `docker run --rm -p 7000:7000 -e PORT=7000 raptor`. La imagen es
`node:22-alpine`, corre como usuario `node` y trae healthcheck contra
`/ready` (`node scripts/healthcheck.js`).

**No subas un `Dockerfile` a la raíz** (por eso el de este repositorio es
`Dockerfile.example`): Beamup/Dokku lo detecta y lo prioriza sobre el buildpack
automático de Node, y el contenedor arranca con `Cannot find module '/start'`,
que en el borde se ve como **504 sostenido**. Beamup usa el `Procfile`
(`web: npm start`); Render sigue el `runtime: node` del `render.yaml`.

### Interfaz web

Abre la raíz del servidor (`/`) o `/configure` en el navegador. Incluye búsqueda,
filtros de películas y series, favoritos, ejemplos, proveedores, resolver de
IDs y enlaces, historial local, tema claro/oscuro y un diálogo de instalación de
Stremio. Cada stream directo (HLS/MP4/WebM) se puede reproducir en la propia
página con el botón de play (hls.js servido en `/vendor/hls.min.js`); los que
piden cabeceras de proveedor (Referer/Origin) avisan de que pueden dar 403 en
el navegador aunque en Stremio funcionan. Los favoritos y el historial se
guardan únicamente en el navegador. Las
fichas de ejemplo no son un catálogo: el manifiesto sigue exponiendo solo
`stream`. La interfaz y sus imágenes se sirven desde el propio servidor; no
requiere claves ni una compilación adicional.

El diseño es corporativo (paleta azul marino/azul, tema claro por defecto con
alternativa oscura) y la interfaz está disponible en **8 idiomas**: español,
English, português, français, Deutsch, italiano, हिन्दी y **polski** (para los
catálogos polacos: Vestroia, Bajeczki24, Archive.org y CDA.pl). El selector está en
la barra superior; la elección se guarda en el navegador y, si no hay una
guardada, se detecta del idioma del sistema. Los textos viven en
`public/i18n.js` (diccionario `RAPTOR_I18N` con paridad de claves entre
locales y descripciones de proveedores `RAPTOR_PROVIDER_TEXT` en es/en/pl) y se
aplican con atributos `data-i18n` en el HTML y la función `t()` en `app.js`.
Las páginas legales se sirven en español.

La web pública no enlaza ni nombra el repositorio de GitHub: el contacto está
en el Discord comunitario (`DISCORD_INVITE_URL`) y en las páginas legales. El
diálogo de instalación ofrece **Idioma de proveedores** (Automático, Latino,
Inglés, Polaco, Cine indio) en lugar del selector de proveedores uno a uno; la
lista de cada idioma se ve en la sección Proveedores, que resalta las tarjetas
del idioma elegido.

### Políticas y páginas legales

La web enlaza sus políticas desde la barra lateral y el pie, y el servidor las
sirve con URL limpia (también valen con `.html`):

| Ruta | Página |
|---|---|
| `/politicas` | Índice de todas las políticas |
| `/privacidad` | Política de privacidad (sin cuentas; IP solo en memoria para el límite; historial solo local) |
| `/terminos` | Términos de uso (no hospeda vídeo; disponibilidad «tal cual»; uso personal) |
| `/cookies` | Cookies (no se usan cookies propias; solo `localStorage` del navegador) |
| `/dmca` | Derechos de autor y retiradas (sin contenido hospedado; retiradas por el Discord comunitario) |

Además: `robots.txt` desaconseja rastrear `/debug` y `/api/`, `/sitemap.xml`
se genera por petición con el origen público, y las rutas inexistentes
devuelven una página 404 amable en HTML (JSON para clientes API).

Endpoints de apoyo de la web (solo JSON, sin secretos):

| Ruta | Qué hace |
|---|---|
| `POST /api/config-token` | Sella la configuración del diálogo de instalación y devuelve `{ token }` (segmento cifrado del enlace personal) |
| `POST /api/config-open` | Abre un `{ token }` del enlace personal (`{ config }`) para rellenar `/{token}/configure` |
| `GET /api/provider-languages` | Mapa idioma de proveedores → IDs de proveedores que activa (solo lectura, para la web) |

Las tres rutas cuentan contra el límite de la categoría `web`
(`RATE_LIMIT_WEB_PER_MIN`).

## Identificadores admitidos

| Fuente | Ejemplo |
|---|---|
| Película 4movie | `https://4movie.in/movie/278` |
| Embed 4movie | `https://4movie.in/embed/movie/278` |
| Serie 4movie | `https://4movie.in/tv/1399?s=1&e=2` |
| Episodio embed 4movie | `https://4movie.in/embed/tv/1399/1/2` |
| Alias de película 4movie | `4movie:278` o `4movie:movie:278` |
| Alias de episodio 4movie | `4movie:tv:1399:1:2` |
| IMDb de película (Stremio) | `tt0111161` |
| IMDb de episodio (Stremio) | `tt0944947:1:2` |
| TMDb explícito (4movie) | `tmdb:278` o `tmdb:1399:1:2` |
| Reproductor CinemaOS | `https://cinemaos.live/player/278` |
| Episodio CinemaOS | `https://cinemaos.live/player/1399/1/2` |
| Alias de película CinemaOS | `cinemaos:278` o `cinemaos:movie:278` |
| Alias de episodio CinemaOS | `cinemaos:tv:1399:1:2` |
| Película SvStream | `https://svstream.cc/movie/550` |
| Episodio SvStream | `https://svstream.cc/watch/tv/1399/1/2` |
| Alias SvStream | `svstream:550` o `svstream:tv:1399:1:2` |
| Película Cyneva | `https://cyneva.space/watch/movie/550` |
| Episodio Cyneva | `https://cyneva.space/watch/tv/1399/1/2` |
| Alias Cyneva | `cyneva:550` o `cyneva:tv:1399:1:2` |
| Ficha de película GnulaHD | `https://ww3.gnulahd.nu/ver/pacifico/` |
| Episodio GnulaHD | `https://ww3.gnulahd.nu/the-crown-6x10/` |
| Alias de película GnulaHD | `gnulahd:pacifico` |
| Alias de episodio GnulaHD | `gnulahd:the-crown-6x10` |
| Película 7movies | `tmdb:693134` o `https://7movies.mn/movie/693134` |
| Episodio 7movies | `4movie:tv:1399:1:2` (cualquier alias TMDb) |
| Película Movy | `movy:278` o `https://www.movy.sc/movie/278` |
| Episodio Movy | `movy:1399:1:2` o `tmdb:1399:1:2` |
| Película 1Flow | `1flow:278` o `https://www.1flow.st/play?id=278&type=movie` |
| Episodio 1Flow | `1flow:1399:1:2` o `tmdb:1399:1:2` |
| Película MovieBox | `tt0133093` (título vía Cinemeta) o `https://movieboxonline.net/movies/{slug-id}` |
| Episodio MovieBox | `tt0944947:1:2` |
| Película/serie Netnaija (opcional) | `netnaija:tt0133093` / `netnaija:tt0903747:1:1`; ficha `https://netnaija.film/movieDetail/{slug-id}` o `/detail/{slug-id}` |
| Película/serie M2Box (opcional) | `m2box:tt0133093` / `m2box:tt0903747:1:1`; ficha `https://m2box.org/detail/{slug-id}` o reproductor `/movies/{slug-id}` |
| Película/serie OfficialMovieBox (opcional) | `officialmoviebox:tt0133093` / `officialmoviebox:tt0903747:1:1`; ficha `/moviesDetail/{slug-id}` o `/movies/{slug-id}` |
| Película Cuevana | `tt0137523` o `cuevana:tt0137523` (busca por título en la familia `cuevana3[a-z].pro`; FileMoon/Dood extraídos a directo; el alias legado `cuevana3k:` también vale) |
| Episodio Cuevana | `cuevana:tt0944947:1:1` o su URL `https://cuevana3k.pro/…` |
| Episodio HomeCine | `tt0944947:1:1` |
| Película VidSrc | `tmdb:550`, `vidsrc:550` o `tt0137523` (cadena RCP; embed externo de respaldo) |
| Episodio VidSrc | `tmdb:1399:1:1` |
| Película Cinejoy | `tmdb:278`, `cinejoy:278` o `https://cinejoy.pk/movie/278-...` (HLS directo vía su puerta `api.wing.st`) |
| Episodio Cinejoy | `tmdb:1399:1:1` o `https://cinejoy.pk/watch/tv/1399/1/1` |
| Cyneva en fan-out | `tt0111161` o `tmdb:278` (también se consulta como proveedor extra; con `cyneva:` manda el primario) |
| Película Kaizoku | `tmdb:278`, `kaizoku:278` o `https://kaizoku.site/movie/278` (HLS/MP4 directos de su API) |
| Episodio Kaizoku | `tmdb:1399:1:1` o `https://kaizoku.site/show/1399` (ficha con selector de episodios) |
| Película Kimera | `kimera:550`, `kimera:9008642` o la URL de la ficha; HLS por su proxy firmado `/media/kimera` (segmentos IGCF) |
| Episodio Kimera | `kimera:1913:1:1`, `kimera:harry-potter-1913:1:1` o la URL del watch |
| Película FrameXTV | `tmdb:278`, `framextv:278` o `https://framextv.app/movie/278` (HLS/MP4 directos de su API) |
| Episodio FrameXTV | `tmdb:1399:1:1` o `https://framextv.app/watch/1399/1/1` |
| Película Mapple | `tmdb:278`, `mapple:278` o `https://mapple.fun/watch/movie/278` (HLS/MP4 directos de sus hosters) |
| Episodio Mapple | `tmdb:1399:1:1`, `mapple:1399:1:1` o `https://mapple.fun/watch/tv/1399-1-1` |
| Película CineSrc | `tmdb:278`, `cinesrc:278` o `https://cinesrc.st/embed/movie/278` (HLS/MP4/MKV directos vía server action) |
| Episodio CineSrc | `tmdb:1399:1:1` o `https://cinesrc.st/embed/tv/1399?s=1&e=1` |
| Película MoanaTV | `moanatv:278` o `https://moanatv.live/movie/278` (directos de su API; sin pase anti-bot solo Levi) |
| Episodio MoanaTV | `moanatv:tv:1396:1:1` |
| Película Bikiniflix | `bikiniflix:tt15239678` o `tt15239678` (HLS de su API de media por título/año/IMDb; con TMDb pelado hace falta TMDB_TOKEN) |
| Episodio Bikiniflix | `bikiniflix:tt15398776:1:1` |
| Película MovieNerds | `movienerds:tt15239678` o `tt15239678` (fuentes de su API pública api.movienerds.online por ID TMDb) |
| Episodio MovieNerds | `movienerds:tt0903747:1:2` |
| Película VixSrc | `vixsrc:tt0137523` o `tt0137523` (API por TMDB: embed firmado y máster HLS directo) |
| Episodio VixSrc | `vixsrc:tt0944947:1:2` |
| Película CandleStream | `candlestream:tt0137523` o `tt0137523` (vía HDHub del sitio: ficheros directos por TMDB) |
| Episodio CandleStream | `candlestream:tt0944947:1:2` |
| Película PoseidonHD | `poseidonhd:tt0137523` o `tt0137523` (TMDB en la URL; Latino/Castellano vía player.php) |
| Episodio PoseidonHD | `poseidonhd:tt0944947:1:2` |
| Película LaMovie | `lamovie:tt0137523` o `tt0137523` (API `wp-api/v1` por título TMDB) |
| Película Pelispanda | `pelispanda:tt0137523` o `pelispanda:matrix` (API `wpreact/v1`) |
| Película HDPlay4u | `hdplay4u:tt38686316` (catálogo por IMDb, audio en/hi/ta/te/ml) |
| Episodio HDPlay4u | `hdplay4u:tt0944947:1:2` |
| Película VidFast (opcional) | `vidfast:tt0137523` o `tt0137523` (inglés; token → worker de descifrado → servidores vFast con HLS directo) |
| Episodio VidFast (opcional) | `vidfast:tt0944947:1:2` |
| Película HDHub4u (opcional) | `hdhub4u:tt0137523` o `tt0137523` (inglés/hindi; ficha → hubdrive/greenmotors → hubcloud → R2/FastDL/Pixel/Google directo) |
| Episodio HDHub4u (opcional) | `hdhub4u:tt0944947:1:2` |
| Película 4KHDHub (opcional) | `4khdhub:tt0137523` o `tt0137523` (inglés; calidades 2160p/1080p declaradas en la ficha) |
| Episodio 4KHDHub (opcional) | `4khdhub:tt0944947:1:2` |
| Película PelisPlusHD | `pelisplushd:tt0133093` (HLS del CDN de nupload) |
| Episodio PelisPlusHD | `pelisplushd:tt0455275:1:2` |
| Película RePelis24 | `repelis24:tt0133093` |
| Episodio RePelis24 | `repelis24:tt0455275:1:2` |
| Película MovieMaster | `moviemaster:tt0133093` (CMS español por TMDB) |
| Episodio MovieMaster | `moviemaster:tt0455275:1:2` |
| Episodio LaMovie | `lamovie:tt0944947:1:2` |
| Película/serie EntrePeliculas, MegaDede | `entrepeliculas:tt0137523` / `megadede:tt0944947:1:2` (embed69 por IMDb) |
| Película CineCalidad | `cinecalidad:tt0137523` (API `wp-api/v1` por título TMDB) |
| Película/serie Pelis182 | `pelis182:tt0137523` / `pelis182:tt0944947:1:1` (búsqueda por título) |
| Película/serie Hackstore | `hackstore:tt0137523` / `hackstore:tt0944947:1:1` (API `wp-api/v1` por título TMDB) |
| Película/serie Vimeus | `vimeus:tt0137523` / `vimeus:tt0944947:1:1` (página `/e/movie|serie` con `view_key`) |
| Película/serie FanPelis | `fanpelis:tt0133093` / `fanpelis:tt0903747:1:1`; slug o URL de `fanpelis.to` |
| Película/serie FlixLatam | `flixlatam:tt0137523` / `flixlatam:tt0903747:1:1`; slug o URL de `flixlatam.com` |
| Película/serie PelisJuanita (opcional) | `pelisjuanita:tt0137523` / `pelisjuanita:tt0903747:1:1`; slug o URL de `pelisjuanita.org` |
| Película CDA.pl (polaco) | `cdapl:5749950c` o URL de `cda.pl/video/…`; con IMDb/TMDb de película busca por título |
| Película/serie PelisPedia | `pelispedia:tt0133093` / `pelispedia:tt0903747:1:1`; slug o URL de `pelispedia.is` y `pelispedia.mov` |
| Película/serie Vestroia | `vestroiakr:tt0099785` / `vestroiakr:harry-potter-2026:1:2`, slug o URL del post |
| Película/serie Bajeczki24 | `bajeczki24:tt0099785` / `bajeczki24:peppa-pig:1:3`, slug o URL de la ficha |
| Película Archive.org (opcional) | `archiveorg:polski-film-pan-tadeusz-1928` o `https://archive.org/details/polski-film-pan-tadeusz-1928`; también IMDb/TMDb con coincidencia exacta de título y año |

Los IDs IMDb se convierten a TMDb mediante la API pública de **4movie**, no de
CinemaOS ni GnulaHD. Las URLs completas se deben codificar al usarlas
en la ruta `/stream`: por ejemplo, `http://localhost:7000/stream/movie/cinemaos%3A278.json`.
Los episodios de 4movie, CinemaOS, SvStream y Cyneva usan temporada y episodio;
para un alias de serie sin episodio se usa `1:1`. La temporada `0` se admite
para especiales. `svstream:` es explícito: no se agrega a los IDs IMDb de
Stremio. Cyneva, en cambio, además de su primario propio se consulta en el
fan-out para IDs genéricos (tt…/tmdb:…); con prefijo `cyneva:` responde solo
el primario, sin pagar la misma consulta dos veces.

## Resolución

La lista de `/stream` **no lleva anuncios**: los streams son fuentes reales.
Encima de ellas se antepone el enlace de **soporte** —la invitación al Discord
de la comunidad, `https://discord.gg/4kaAgKnCku`— para que aparezca como una
fila más en Stremio; se añade al responder (no entra en caché ni la pisa la
validación), **solo cuando hay streams** que entregar: si el resolver no
encontró nada, la respuesta sigue vacía. Se apaga con `DISCORD_PROMO=0` (o
`discordPromo: false` en `createApp`) y el enlace se cambia con
`DISCORD_INVITE_URL`.

**4movie**: consulta en paralelo solo Castle (`castle` / EARTH), STAR (`cb`) y
Mars (`mars`, solo películas). Castle y Mars devolvieron HLS; STAR devolvió
MP4 y MKV identificados por la fuente. Acepta HLS (`.m3u8`), MP4/M4V, MKV,
WebM, MOV y otros archivos compatibles, además de URLs sin extensión cuando la
fuente identifica el video. Conserva variantes de audio, calidad, subtítulos y
cabeceras cuando están disponibles; evita iframes y páginas de descarga. La
calidad y disponibilidad dependen de lo que publique 4movie para cada título.

**CinemaOS**: consulta el reproductor público `/player/<TMDb>` y, si la página
no expone el medio en el HTML inicial, usa el renderizado público de Jina Reader.
Extrae los MP4 publicados por el reproductor (Prism/MovieBoxMP4), conserva la
firma vigente y rechaza `blob:`, iframes y tráileres. Reintenta una vez sin caché
si el primer render no contiene video; los enlaces no se guardan en el repo.
El lector puede limitar peticiones sin clave; si eso ocurre devuelve una lista
vacía en lugar de un enlace de reproducción no verificable. El endpoint de relay
de CinemaOS no se usa directamente: sin sesión del navegador devolvió `403`.

**SvStream**: consulta una única API (`streamstart.cfd/Zelos`) para películas y
episodios. Acepta HLS sin extensión cuando la API lo identifica y conserva las
cabeceras de `svstream.cc`. Descarta iframes, páginas y anuncios; no anuncia 4K
por el nombre del proveedor o un booleano. La variante 2160 se omite salvo que
la propia respuesta incluya un master con resolución 4K.

**Cyneva**: consulta su API JSON de streams, sin esperar un SSE ni abrir la
página del reproductor. Resuelve las rutas de proxy HLS con su token vigente y
acepta también archivos directos. Conserva subtítulos y la calidad publicada
por la fuente; el nombre «CineJoy Ultra 4K» no se convierte en una etiqueta 4K.
También se consulta como proveedor extra del fan-out para IDs genéricos,
reutilizando esta misma API (`resolveCynevaExtra`).

**GnulaHD**: lee las credenciales del reproductor desde la ficha, consulta su
endpoint y descifra el payload XOR. Solo consulta Vidara (API `streaming_url`)
y acepta archivos directos de video publicados en el payload; no abre portales
de descarga, hosters desconocidos ni páginas de reproducción. Los hosters se
resuelven en paralelo dentro de un presupuesto compartido.

**7movies**: la página de reproducción es100 % JavaScript, así que se usa la
cadena de APIs del propio sitio: `enc-dec.app` cifra el ID TMDb, VidLink
devuelve JSON con calidades MP4 directas, playlist HLS («Auto») y subtítulos;
el fallback son las descargas directas del sitio (`/api/downloads`, hasta tres
calidades). Los IDs IMDb pasan antes por Cinemeta para obtener el TMDb. Las
reproducciones usan el UA `okhttp` que VidLink exige.


**Movy**: front end indexado por TMDb sobre la API de wecollege. Pide un
`seed` por título, consulta los parámetros del sitio en `db.wecollege.net` y
descifra el payload MVM1 de cada servidor (PRNG propio, `src/mvm1.js`).
Empieza por Miami y Boise («puede tener 4K») y, si no hay nada, recorre el
resto en ventanas de3. Entrega playlist Auto (HLS hasta4K) y calidades con
las cabeceras `okhttp` + Referer/Origin que el CDN exige, más subtítulos del
payload o de `subtitles.vidy.st`.

**CineSrc**: extractor directo de su reproductor. Pide el token de
telemetría a `/api/signature`, cifra el blob `v1.1~…` (AES-256-GCM tras XOR
con su clave RSA-OAEP-SHA256) con el fingerprint del reproductor y llama al
embed como server action de Next.js —el `Next-Action` se descubre en los
chunks del sitio porque rota en cada despliegue—, probando los servidores
nebula, storm, frost, breeze, rain y mist. La respuesta viene cifrada en
AES-GCM con la clave fija del reproductor (`version.iv.ciphertext`) y trae
las URLs directas (HLS/MP4/MKV/WebM…) con calidad. Si nada sale no entrega
nada (embeds prohibidos). Los IDs IMDb pasan por Cinemeta.

**Cinejoy**: extractor directo HLS. Su reproductor habla con la puerta
`api.wing.st`, que sella cada petición con `crush.wasm` (clave efímera ECIES,
cabecera de 98 bytes) y responde cifrado en AES-GCM (AAD `lumen-gate-v2`):
el extractor reproduce ese protocolo en Node (el WASM se descarga en runtime
y se cachea, sin vendorizar), recorre los servidores activos —los 4K primero,
luego Nebula, luego el resto— y entrega la playlist `.m3u8` con sus
subtítulos `vtt`, descartando másteres 404/410. Si la puerta no responde
no entrega nada (embeds prohibidos). Acepta también las fichas del catálogo
(`/movie|series/{tmdb}-{slug}-{año}`). Los IDs IMDb pasan por Cinemeta.


**Kaizoku**: extractor directo HLS/MP4. Su API JSON pública
(`api.kaizoku.site`) entrega por rondas de servidores (polaris; luego
neptune/spica; rigel/hermes; asteria/enceladus) las fuentes de
`/api/streams/movies/sources/{tmdb}?type=movie|tv[&season=&episode=]`
(`type: "mp4"` = MP4 directo, el resto HLS) con subtítulos; un 429 de
enfriamiento salta el servidor sin reintentar. Si la API no da fuentes no
entrega nada (embeds prohibidos). Su reproductor es `/watch/movie/{tmdb}`
para películas y la ficha `/show/{tmdb}` para series (sin deep-link de
episodio en sus páginas: las rutas de watch de series devuelven 404). Su sección de anime usa slugs de AniList, no derivables desde
TMDb/IMDb: no se sirve. Los IDs IMDb pasan por Cinemeta.

En Neptune se exige una pista inglesa declarada: el master servo la marca
`DEFAULT=YES` y `AUTOSELECT=YES`, la coloca primero y desactiva las demás
pistas de audio. Las fuentes envueltas por `oppai.raildock.dev` se
desenvuelven al origen; el add-on sirve HLS y segmentos por su propio proxy
firmado `/media/kaizoku`, conservando User-Agent, Referer, Origin y las
cabeceras de reproducción, resolviendo las URIs contra cada playlist y
rechazando imágenes, HTML/JSON y otros recursos no audiovisual.

**Kimera**: sitio latino con reproductor propio reconstruido desde su app
Android. Por título (`kimera:<tmdb|imdb>` o `kimera:<slug>`) busca en
`/catalog?q=` y casa tipo, año y nombre; por id (`kimera:<id>`) o URL de la
ficha va directo a `<ficha>/watch` (películas) o a
`/api/titles/<id>/content` por temporadas (series, `:S:E` o la URL del
watch). Lee las `playback_options` activas del `<script id="content-data">`.
Las opciones `hls_storage` piden su clave a `/api/content/video/<id>/key`
(`{s,t}`: Base64(t) XOR SHA-256(`kmr_sec_stream_v2_<id>`)) y salen por el
proxy firmado `/media/kimera`: master sintético con las pistas de audio del
sitio (`master.m3u8`), playlists reescritas sin `#EXT-X-IGCF*` (`index.m3u8`)
y segmentos IGCF1/IGCF2 descifrados (AES-128-CTR, IV `FF×12 + contador`) en
claro; sin `PUBLIC_BASE_URL` no se entrega HLS de Kimera. Las opciones
`url`/`iframe` directas (.m3u8/.mp4) se entregan tal cual y los embeds pasan
por `hostextract`. Es condicional (opt-in): el doctor lo mide.

**FrameXTV**: extractor directo HLS/MP4. Su API JSON (`api.framextv.cc`)
lista los servidores disponibles en `/api/providers` (con lista de reserva si
el listado falla) y entrega por servidor en
`/api/stream?type=movie|tv&id={tmdb}[&season=&episode=]` las fuentes con
calidad, servidor y subtítulos. Si la API no da fuentes no entrega nada
(embeds prohibidos). Su reproductor propio es `/watch/{tmdb}` en películas y
`/watch/{tmdb}/{s}/{e}` en episodios (fichas en `/movie/{tmdb}` y
`/tv/{tmdb}`). Los IDs IMDb pasan por Cinemeta.

**Mapple**: extractor directo HLS/MP4 de sus hosters propios. Reproduce la
sesión de su reproductor sin navegador: cookie de la portada,
`POST /api/request-token` y `POST /api/playback-init` (con reto PoW
SHA-256 si el servidor lo pide: `sha256(challenge+nonce)` con la dificultad
en ceros a la cabeza); por hoster (Zeus, Poseidon, Athena…) firma la ruta en
`/api/encrypt` y recoge `data.stream_url` en `stream-encrypted`, con los
subtítulos de la API pública de Wyzie. Las tandas de seis hosters paran en
cuanto hay seis fuentes. Si la sesión no sale no entrega nada (embeds
prohibidos). Su página de reproducción es `/watch/movie/{tmdb}` o
`/watch/tv/{tmdb}-{s}-{e}` (URL canónica de episodio). Los IDs IMDb pasan
por Cinemeta.

**1Flow**: dos ramas en paralelo. (1) Las once «ciudades» de
`api.wecollege.net` —la misma API de Movy pero con el descifrado «vidy»
propio de este sitio (`src/vidy-decrypt.js`) y sus parámetros (title, mediaType,
year, seasonId/episodeId, seed)— con cabeceras `vidy.st`. (2) Los servidores
peak/dcloud de `core.vidzee.wtf`, cuyo payload `{c}` se descifra con el WASM
embebido (`src/vidzee.js`) o se lee en claro si viene `{url}`. Subtítulos del
payload vidy o de `core.vidzee.wtf/subs`.


### Arquitectura del resolvedor

La resolución está dividida en capas con contratos pequeños y compatibles:

- **`src/provider-registry.js`**: registro central de adaptadores extras,
  primarios, condicionales y la lista base de activación automática. Exporta
  también `providerRegistryIssues()` para detectar registros incompletos o
  condicionales activados por error en los defaults.
- **`src/resolve.js`**: normaliza IDs, selecciona el primario y orquesta el
  fan-out con deadlines, abort signals, circuit breakers y salud de sitios.
  Reexporta el registro para no romper a `index.js`, el doctor ni las pruebas.
- **`src/stream-pipeline.js`**: etapa final única: deduplicación → política de
  entrega → idiomas → validación. Recibe el estado del deadline y marca las
  respuestas parciales sin serializar esa marca al cliente.
- **`src/delivery.js`, `src/validate.js` y `src/languages.js`**: políticas
  especializadas que consumen el pipeline; los adaptadores no duplican estas
  reglas.

El flujo es: **ID → primario/extra → registro → pipeline → Stremio**. Añadir un
proveedor exige registrarlo una vez y declarar sus prefijos en el manifiesto;
`tests/architecture.test.js` comprueba que esos contratos no se desconecten.

### Política de entrega (la misma para todos los proveedores)

Todo lo que devuelve un proveedor —primario incluido— pasa por una única
aduana antes de llegar a Stremio (`src/delivery.js`), para que la lista no
mezcle criterios:

- **Sin embeds**: cualquier `externalUrl` (página o reproductor de terceros)
  se descarta; un proveedor que solo sabe dar un enlace no entrega nada.
- **Sin anuncios**: se descartan los enlaces a redes de publicidad
  (doubleclick, popads, propellerads, adsterra, exoclick…), las rutas de
  anuncio (`/ads/`, `/preroll/`, `/promo/`…) y los streams cuyo nombre, título
  o `filename` dicen «advertisement/commercial/pre-roll/sponsor/promo». Los
  avances y muestras (`.trailer.`, `.sample.`…) tampoco se entregan, y una URL
  que es una página (`/embed/`, `/watch/`, `.html`, `.json`…) se cae salvo que
  tenga extensión de medio.
- **Sin enlaces no entregables**: solo `http(s)`, sin credenciales y nunca a
  la red interna (la misma guarda SSRF del `fetch`).
- **`behaviorHints.notWebReady` se recalcula** con un criterio único: `true`
  solo con DASH o con cabeceras que el navegador no puede enviar
  (`Referer`, `Origin`, un `User-Agent` que no es de navegador…). Así Stremio
  Web deja de ocultar HLS directos que sí puede reproducir.
- **DASH al final** y anunciado en el nombre (`… · DASH`): el reproductor del
  navegador no lo abre, así que nunca va delante de un HLS/MP4 equivalente.
  `STREAM_DROP_DASH=1` los elimina del todo.
- Las cabeceras de reproducción se sanean (fuera `Host`/`Range`/CRLF) y los
  subtítulos solo se publican si su URL es pública, con `lang` siempre
  presente.

### Validación previa a la entrega

Antes de entregar, cada URL directa se sondea con un presupuesto corto
(`STREAM_VALIDATE_MS`, 3 s, 12 sondas en paralelo) y sin seguir
redirecciones. Solo se entregan archivos compatibles servidos
directamente: HLS, MKV, MP4 y demás contenedores son verificados por la
sonda (magia de contenedor, playlist con segmento vivo o manifiesto
DASH, siempre con respuesta directa 2xx). Se descartan los muertos
objetivos (404/410, cuerpo vacío, HTML o JSON de error disfrazado,
playlist sin segmentos o segmento caído), los que redirigen (cualquier
3xx, aunque el destino sirva un medio válido) y los dudosos de verdad
(200 con formato no confirmado desde el servidor). Con
`STREAM_KEEP_UNVERIFIED=1` los dudosos se conservan detrás de los
verificados y con `STREAM_ALLOW_REDIRECTS=1` se aceptan las redirecciones.

**Bloqueados por IP ≠ enlace roto** (defecto): un 401/403/407/429 —o un
timeout/DNS caído— al sondear significa que el CDN nos cerró la puerta *a
nosotros*, no que el archivo no exista; es el estado normal de casi todo CDN
latino y de los blogs polacos cuando el add-on corre en un datacenter. Esos
streams se marcan `blocked` y se entregan **hasta 2 por proveedor**
(`STREAM_BLOCKED_PER_PROVIDER`), siempre detrás de los verificados y con el
aviso visible: la pastilla `⚠️ sin verificar` del halo (o la línea
`⚠️ el servidor no pudo comprobarlo (bloqueo por IP)…` si el halo está
apagado). El stream viaja además con `unverified: true` (campo que Stremio
ignora, como `provider`/`audioLanguage`) para que el aviso sobreviva a la
caché. Los proveedores que
no aportaron nada verificado tienen prioridad en ese cupo, así que un catálogo
bloqueado no desaparece de la lista. Un 404/410/5xx sigue siendo un fallo real
y nunca se rescata. `STREAM_BLOCKED_PER_PROVIDER=0` restaura el criterio
antiguo.

**Último recurso** (defecto): si el modo estricto dejaría la lista *vacía*
porque todos los candidatos son dudosos, se entregan esos dudosos en vez de
nada —el muerto objetivo nunca entra por ahí—. Es lo que evita el «este
título no da streams» cuando el CDN responde 403 a la IP del servidor pero
sirve bien al dispositivo. `STREAM_STRICT_FALLBACK=0` lo desactiva.

Los archivos directos como MP4 o MKV se entregan sin un proxy del add-on
cuando la fuente los publica directamente. El conjunto de
proveedores adicionales se controla con `STREAM_PROVIDERS` (vacío los
desactiva); todos comparten el corte por proveedor de 8,5 s
(`STREAM_PROVIDER_MAX_MS`).

Los contadores `streamBlocked` y `streamRescued` de `/api/metrics` dicen
cuántos candidatos cayeron en un muro contra esta IP y cuántos se entregaron
igualmente: es la cifra que explica por qué un catálogo latino o polaco
«aparece» ahora y antes no.

**Retiro por sitio caído**: además del breaker de tiempo, cada proveedor
vigila su propio host. Si el dominio del proveedor responde 403 (muro de
WAF), 410/451 (dominio muerto o retirado por orden legal), 52x de CDN, o
no resuelve por DNS **y además la pasada acaba sin streams**, el proveedor se
**retira en caliente** durante 6 h
(`STREAM_RETIRED_COOLDOWN_MS`) y deja de gastar una petición por título; al
vencer el enfriamiento se le vuelve a sondear. Los toques que hacen falta
dependen del estado (`retireStrikesFor` en `src/sitehealth.js`): **tres** para
un rechazo por IP (403/407/429/1020, lo más frágil de interpretar), dos para un
52x de CDN caído y uno para 410/451. Un proveedor cuyo portal da 403 pero cuya
API sí entrega no se toca (entregar borra los toques).
`STREAM_RETIRE_REFUSALS=0` saca los rechazos por IP de la ecuación: el
proveedor nunca se retira por 403. Los 404 de ruta, los timeouts y los 5xx
genéricos tampoco retiran: eso es `src/sitehealth.js`, la misma clasificación
que usa el doctor. Los retiros
vivos se publican en `/api/metrics` (`retiredProviders` y `providersOut`)
con su motivo, y el contador `providerRetired` los suma.

### Presentación: nombre, calidad y peso (halo)

La última etapa del pipeline (`src/presentation.js`) recompone cada stream
con los tres datos que hacen falta para elegir de un vistazo, y los adorna
con un halo ligero:

```text
name   ✦ 4movie · 1080p · 1.4 GB
title  🎬 Interstellar · 📺 S01E02 · 🎞️ 1080p · 💾 1.4 GB · 🌐 Latino · 📼 HLS
```

- **Calidad**: la altura real del vídeo. Manda la que mide la sonda en el
  master HLS (`RESOLUTION`), después la que declara el proveedor y, si no
  hay evidencia, no se imprime nada: un año o un número suelto nunca se
  convierten en «2024p».
- **Peso**: el tamaño exacto del archivo cuando se conoce —la sonda lee
  `Content-Range`/`Content-Length` al validar y lo publica en
  `behaviorHints.videoSize`, la clave oficial de Stremio— o, en HLS, el
  peso aproximado por hora deducido del `BANDWIDTH` del master
  (`≈2.4 GB/h`). Si el proveedor ya lo etiqueta en el nombre, se reutiliza.
- **Nombre**: el título del contenido y el episodio (`S01E02`) en la
  primera línea; proveedor, calidad, peso, idioma y formato en la segunda.
- **Halo**: `✦` delante del nombre y un emoji por dato en la descripción.
  La web aplica además un resplandor cálido a las tarjetas de stream y una
  pastilla con el peso.

Tres modos, por usuario (`halo` del manifiesto, visible en el diálogo de
instalación), por servidor (`STREAM_HALO`) o por consulta (`?halo=`):

| Modo | Nombre | Descripción |
|---|---|---|
| `full` (defecto del servidor) | `✦ 4movie · 1080p · 1.4 GB` | con `✦` y emojis por dato |
| `compact` | `4movie · 1080p · 1.4 GB` | misma información, sin adornos |
| `off` | el del proveedor | no se toca nada |

Ejemplo de enlace personal: `{"halo":"compact"}` →
`https://<tu-host>/%7B%22halo%22%3A%22compact%22%7D/manifest.json`. La
presentación es idempotente y se aplica antes de la caché, así que el
resultado guardado ya sale listo para Stremio. Los metadatos de la sonda
viajan en una propiedad `Symbol`, nunca en el JSON del add-on.

**NetMirror** (opt-in): no tiene catálogo por IMDb; su reproductor resuelve
por TMDb. El adaptador repite su protocolo sin navegador:
`GET /watch-tmdb/{tmdb}?type=movie|tv` para la ficha (de ahí sale el token
efímero `data-et`) y `GET /api/embed-tmdb/{tmdb}` (con `type=tv&se=&ep=`
para series) para el JSON `{ ok, streams: [{ url, resolution }], captions }`.
Se entregan solo los MP4/HLS directos con formato evidenciado —una página
`/watch-tmdb/…` o un embed nunca salen—, con `proxyHeaders`: el propio sitio
como Referer para sus rutas `/api/proxy/…` y el del reproductor público
(`https://videodownloader.site/`, configurable con `NETMIRROR_STREAM_REFERER`)
para los enlaces firmados del CDN. Los dos dominios son espejos: si uno no
contesta se prueba el otro, y `NETMIRROR_HOSTS` acepta espejos nuevos sin
tocar el código (los `net*.cc` de esta familia rotan). Un IMDb se traduce con
Cinemeta; sin equivalencia TMDb no entrega nada. Activación explícita:
`providers=netmirror` o `?provider_language=en` (el idioma inglés incluye los condicionales ingleses); `NETMIRROR_DISABLED=1` lo apaga.

**Unlimplay**: extractor directo latino. Descarga el embed
(`/f/embed/movie|tv/{imdb}`), lee el token de sesión que publica
(`ULP_SESSION_TOKEN`, HMAC de unos 5 minutos) y el mapa de proveedores
(`finalizePlayer`), y pide a cada uno sus streams con
`POST /f.php?_hlsextract=1` (`X-ULP-Token`) a su API de extracción, que
devuelve HLS/MP4 directos. Sin token o sin fuentes no entrega nada (embeds
prohibidos). El host bloquea el tráfico de datacenters (403 en CI): en ese
caso simplemente no aporta streams.

**MoanaTV**: extractor directo de su API de reproducción
(`stream.lfmx.app/api/v`): lista los servidores del título con un token de
un solo uso por servidor (Mikasa, Hange 4K, Armin…) y pide las fuentes de
cada uno (HLS/MP4 directos, varias con Origin/Referer del sitio). El
servidor «Armin» entrega una página con la playlist firmada, que se extrae.
Además consulta Levi vía `scrapper.rivestream.app` (el mismo que usa el
sitio), con sus doblajes Hindi/Tamil etiquetados para el filtro de idiomas.
La API exige un pase anti-bot de unas 2 h (`MOANATV_PASS`): sin pase válido,
los tokens propios resuelven al clip señuelo `watch-on-moanatv.mp4`, que se
descarta siempre — sin fuentes reales no entrega nada.




**Bikiniflix**: una llamada JSON a `media.bikiniflix.xyz/source1/<movie|tv>/<tmdb>[/<s>/<e>]`
con título, año e IMDb (cabeceras Referer/Origin del sitio) devuelve el HLS adaptativo y
los subtítulos. Se pide primero como el reproductor (`format=png`); si el vídeo viene
codificado dentro de imágenes se reintenta en forma llana una vez. Sin IMDb no se pregunta
(con ID TMDb pelado se resuelve vía TMDB con `TMDB_TOKEN`/`TMDB_API_KEY`). Protocolo portado
del extractor público de Cinemana.

**MovieNerds**: su API pública `api.movienerds.online/api/stream?tmdbId=…&type=…&title=…&year=…`
(misma familia de backend que Cineruv/Vidflix, sin login) devuelve `primarySources` y
`allProviders` con fuentes aguas arriba (VidZee, CineJoy, VidRock) servidas por su proxy
`/api/proxy/master.m3u8`, más `subtitles[]`. Se registra como proveedor extra; la base se
puede fijar con `MOVIENerds_API_BASE` si el API rota de dominio.

**VixSrc**: `GET vixsrc.to/api/<movie|tv>/<tmdb>[/<s>/<e>]` devuelve la ruta firmada del
embed; su página trae `token`/`expires` y la URL del máster HLS (con `?h=1` si hay FHD).
Sin la página o sin máster no entrega nada. Los IMDb se convierten a TMDB vía Cinemeta.

**CandleStream** (`candlestream.xyz`, inglés): la API del sitio
(`/api/hdhub-streams?type=…&id=<tmdb>&imdbId=<tt…>` con `x-candlestream-client: web`)
entrega ficheros directos (MKV/MP4/HLS) mezclados con señuelos de donación/Discord, que se
descartan; solo se entrega medio directo verificable. Su vía propia «Candle»
(`/api/candle-source`) no responde a tiempo desde IPs de datacenter, así que no se usa.
Los ficheros suelen ser duales (p. ej. Hindi+English): con varios idiomas no se declara
`audioLanguage`.

**PoseidonHD**: port de Master-HLS (PR #18) adaptado al repo. Sitio Next.js cuyas fichas
(`/pelicula/{tmdb}/{slug}`, `/serie/{tmdb}/{slug}`) llevan el TMDB en la URL: la búsqueda
(`/search?q=…`) casa primero por ese ID exacto y solo después por título+año. Los videos
salen de `__NEXT_DATA__` (`thisMovie.videos` / `episode.videos`) agrupados por idioma;
cada `result` apunta a `player.php`, que expone el embed real en `var url` (un token
relativo se canjea con POST a `/r.php`). Solo Latino y Castellano (`latino`/`spanish`);
el inglés se descarta sin llegar a pedirlo. Base sobreescribible con `POSEIDONHD_BASE`.


**LaMovie**: API JSON pública `/wp-api/v1` —`search` (con el score título+año del
proveedor original, umbral 45: sin coincidencia clara no entrega nada),
`single/episodes/list` para el `_id` del episodio y `player?postId=…&demo=0` para los
embeds—. Solo se resuelven los embeds Latino/Castellano. Base con `LAMOVIE_BASE`.

**EntrePeliculas y MegaDede** (familia embed69): port de esencial-providers.
Ambos resuelven por IMDb en su `/vidurl/<imdb>[-<s>x<ee>]/`; el medio sale de
`embed69.org`. La página se baja con el transporte de `embed69-page.js` (cookies y
reto Anubis resuelto sin navegador), el mismo que usan FlixLatam y PelisPedia.
El payload `dataLink` trae los enlaces cifrados con AES-256-CBC (clave derivada del
HTML: `SHA-256(LINK_CHALLENGE+LINK_SALT)` en el layout actual o PoW SHA-256 acotado en
el legado; algunos enlaces llegan como JWT-like con `{link}`). Se aceptan las
etiquetas Latino/Castellano (`LAT`, `LATAM`, `CAST`, `ESP`, `SPA`, `Dual`), se
descartan subtitulado y descargas, y el directo sale de los extractores de hosts con
formato compatible (HLS, MP4, MKV, WEBM, M4V). Si los dominios fallan se prueban los
espejos de `ENTREPELICULAS_HOSTS`/`MEGADEDE_HOSTS` y, al final,
`EMBED69_BASE/f/<imdb>/`. Bases con `ENTREPELICULAS_BASE`, `MEGADEDE_BASE` y
`EMBED69_BASE`; `EMBED69_REFERER` sobreescribe el Referer (por defecto, el origen de
la propia página). Detalle de la revisión en `docs/auditoria-embed69.md`.

**CineCalidad**: la misma API `/wp-api/v1` que LaMovie sobre `cinecalidad.org`
(blueprint de Master-HLS), con el mismo motor (score con umbral, episodios por
`single/episodes/list`, embeds Latino/Castellano a directo). Base con `CINECALIDAD_BASE`.

**Hackstore** (`hackstore.mx`): WordPress con la misma API `/wp-api/v1` (verificada: `search?postType=any&q=` y `player?postId=&demo=0`). Los embeds de idioma «latino» (incluido «latino - inglés» dual) se resuelven a directo con el motor compartido; los servidores vimeos/voe/videoapp los extrae hostextract. Base con `HACKSTORE_BASE`.

**Pelispanda** (`pelispanda.org`, tema «wpreact»): API REST pública
`/wp-json/wpreact/v1`. `search?query=…` devuelve `{slug,title,year,type,tmdb_id}`
(casa primero por `tmdb_id` exacto y, si no, con el score título+año de LaMovie)
y `/movie|serie/{slug}/related` trae `embeds[{url,lang,quality,season,episode}]`
—en series, el embed de cada episodio en el mismo listado—. Los embeds son
vimeos/VOE, que hostextract lleva a HLS/MP4 directo; solo se entregan en
Latino o Castellano. Base con `PELISPANDA_BASE`.

**MovieMaster** (`demo.moviemaster.lat`, cualquier instalación con
`MOVIEMASTER_BASE`): CMS español con reproductor propio (`money-player`) y una
API aparte. Cadena: `/api/suggest?q=<título>` (sin credenciales) → ficha
`/movie/<slug>` o `/series/<slug>/season/<s>/episode/<e>` → `data-pass`
(`/api/player-pass?t=<tipo>:<tmdb>:<nonce>`, el nonce solo existe en la ficha)
→ `pass` firmado → `{papi}/embed/<tipo>/<tmdb>?pass=…` que entrega `PM_UI` →
`{papi}/servers?tmdb=…&ui=…` (con `pendiente` se vuelve a pedir) →
`{papi}/video?…&noembed&r=1` → playlist HLS real, en el propio API
(`api-encrypted…/s/…`, `mode:"directo"`) o en su proxy
(`px1|px2.moviemaster.lat/n/…`). Esas playlists responden **sin cabeceras ni
cookies**, así que los streams salen limpios. Declara audio LAT/ESP/ENG/SUB y
varios servidores por título (Matrix: 13; Loki: 5); los que devuelven 502 o no
contestan se descartan y solo se entrega lo que devuelve `#EXTM3U`.

**PelisPlusHD** (`pelisplushd1.ws`) y **RePelis24** (`repelis24.pm`): dos
catálogos latinos que acaban en el mismo envoltorio, `nupload`. Los dos buscan
por su cuenta (PelisPlusHD con `/?s=`, RePelis24 con la API REST
`/wp-json/wp/v2/search?subtype=movies|tvshows`) y se casan por título y año.

- PelisPlusHD: la ficha `/pelicula/<slug>/` (o
  `/serie/<slug>/` → `/temporada/<slug>-<n>/` → `/episodio/<slug>-<n>x<m>/`)
  trae cada reproductor en un `data-server` en **base64**; al decodificarlo sale
  `https://nupload.my/watch/<token>`.
- RePelis24: WordPress con el tema **DooPlay**; la ficha no lleva reproductor,
  solo su número de entrada (`postid-…`). Se pide por AJAX a
  `/wp-admin/admin-ajax.php` con `action=doo_player_ajax&post=…&nume=<1..4>` y
  cada respuesta es `{"embed_url": …}`; algunos de esos embeds son el mismo
  `nupload`. Solo **películas**: los episodios se cargan por JS dentro de la
  ficha de la serie (no hay ruta ni acción AJAX que los liste al servidor: las
  dos devuelven el `postid` de la serie y un `embed_url` vacío), así que
  `repelis24:<imdb>:<t>:<e>` devuelve lista vacía.

El paso final lo hace `hostextract` (`extractNupload`): la página de nupload
arma su playlist con una lista de números ofuscados
(`atob(v).replace(/\D/g,'') - <desplazamiento>`, con el desplazamiento dentro
del propio script) más una sesión `sesz`. El resultado
(`https://sjN.ibra.lat/?s=…`) es una playlist real… **solo si se pide con
`Referer: https://nupload.my/`**: sin él el CDN responde `200` con el mismo
`content-type` pero el cuerpo es «File deleted by DMCA request». Por eso los
streams de los dos proveedores salen con `notWebReady` y ese `Referer`, y solo
se entrega lo que trae `#EXTM3U` de verdad.

La antigua **PlayLatinSRC** (`playlatinsrc.co`) **se retiró**: sus hosters
(fastream, dropcdn, supercdn) devuelven 403 a las playlists desde cualquier
IP que no sea la del reproductor, con o sin `Referer`, `Origin`, cookies o
contexto de navegador completo (probado el 2026-12-26 desde el runner), así
que el usuario solo veía 403 al reproducir.

**HDPlay4u** (`hdplay4u.tv`, espejo `hdplay4u.net`): catálogo **por IMDb**, sin
buscador —`/watch/<imdb>` para películas y `/series/<imdb>/s-XX/ep-YY` para
series—. La página trae los streams en `window.__PA_PLAY__` (`__PA_SERIES__`
en series) con la URL **sellada**: «pa!~» + base64url XOR con
`window.__PA_SEAL_KEY__`; algunos payloads llegan con un desafío
`k: {v:2,s,c,m,b}` que se abre con PoW SHA-256 y parches JSON. Los CDN exigen
`Referer` del sitio, así que los streams salen con esa cabecera. Es la fuente
que cubre **inglés, hindi, tamil, telugu, malayalam y kannada**: el audio de
cada stream se etiqueta en `audioLanguage` y respeta `STREAM_LANGUAGES` /
`STREAM_ONLY_LANGUAGES`. Base con `HDPLAY4U_BASE`.

**VidFast** (`vidfast.vc`, inglés) es un proveedor **condicional** (opt-in, fuera de `DEFAULT_PROVIDERS`): se activa con `STREAM_PROVIDERS=…,vidfast`, `?providers=…` o el idioma de proveedores del enlace personal. Acepta IMDb/TMDb: la página del título trae el token «en», el worker público de descifrado (sobreescribible con `VIDFAST_WORKER_URL`) genera el payload y descifra la lista de servidores y cada fuente; solo se entrega el máster HLS/MP4 directo con `Referer` del sitio. No entrega el embed: sin directo verificable, la respuesta es vacía. Base configurable con `VIDFAST_BASE`. La verificación en vivo queda para el doctor de CI (`npm run doctor`). SuperEmbed se retiró el 2026-12-29 (su API `seapi.link` no responde desde IPs de datacenter).

**HDHub4u** (`new19.hdhub4u.cl` y espejos) y **4KHDHub** (`4khdhub.lol` y espejos) comparten motor (`src/hdhub4u.js` + `src/hubcloud.js`) y son **condicionales** (opt-in): ficha WordPress localizada por Cinemeta/TMDb con casado estricto de título/año/temporada (en HDHub4u vía su buscador Typesense/Pingora; en 4KHDHub vía `?s=`), puentes `hubdrive.blog/file/<id>` o `greenmotors.club/?id=<token>` por calidad/episodio, y la cadena HubCloud completa (token greenmotors descifrado → hubcloud `/drive|box` → gamerxyt → R2/FSL, FastDL, PixelDrain o Google 10Gbps desenvuelto vía gpdl) hasta el fichero directo. Bases configurables con `HDHUB4U_BASE` y `FOURKHDHUB_BASE` (los dominios rotan). La disponibilidad real la mide el doctor de CI, que ahora también sondea `hubcloud.mov` y `gamerxyt.com`.

**Vimeus** (`vimeus.net`): familia de embeds por IMDb/TMDB. La página `/e/movie|serie` trae en `<script type="text/json" id="data">` la lista `embeds[{url,lang,server}]`; los Latino/Castellano pasan por `hostextract` (vimeos/StreamWish, VOE, FileMoon…). **Solo se entregan medios compatibles con Stremio: HLS, MP4, MKV, WEBM y M4V**; DASH (`.mpd`), TS y enlaces sin extensión se descartan. Variables: `VIMEUS_VIEW_KEY` (sobrescribe la clave de embed por defecto), `VIMEUS_BASE`.


**FanPelis** y **FlixLatam** están activos por defecto en `DEFAULT_PROVIDERS` (FanPelis se promocionó tras entregar directos en el doctor en vivo del 2026-12-28). Aceptan IMDb/TMDb, slugs y URLs propias, incluidos episodios (`fanpelis:tt0903747:1:1` y `flixlatam:tt0903747:1:1`). FanPelis sigue su API de fichas/episodios; FlixLatam sigue sus fichas y Embed69. Solo se entrega un medio directo verificado y de formato compatible (HLS, MP4, MKV, WEBM, M4V) tras extraerlo: no se devuelven otros formatos, metadatos, iframes, embeds ni enlaces de descarga. En FanPelis se permite explícitamente el guard de Vimeos (`#playback` → credencial `X-XVS-Playback`, conservando el host del grant); VideoApp y las descargas permanecen fuera. Las bases son configurables con `FANPELIS_BASE`, `FLIXLATAM_BASE` y `EMBED69_BASE`. La resolución en vivo debe confirmarse con una película y un episodio antes de dar por completa la integración.

**PelisJuanita** es proveedor condicional y opt-in, no parte de `DEFAULT_PROVIDERS`; se activa con `STREAM_PROVIDERS=…,pelisjuanita`, `?providers=…` o el idioma de proveedores del enlace personal. PelisJuanita (`src/pelisjuanita.js`) acepta IDs, slugs y URLs y lee la ficha/`episodes?item_id=…`, seleccionando exactamente temporada y episodio (el `episodes:[]` de la ficha no se interpreta como catálogo vacío). PelisPedia (`src/pelispedia.js`) está activo por defecto y conserva los alias `pelispedia:` y los dominios `.is` y `.mov`, con fallback de slug y episodios `#s2-e9`.

PelisJuanita y PelisPedia sólo entregan HLS/MP4 extraídos y validados. No devuelven `player.php`, iframes, VideoApp, Vimeos, descargas, magnets ni `externalUrl`: si el API sólo publica wrappers, la respuesta es vacía, no un enlace inventado. PelisPedia conserva su cadena anterior `.is` → Trembed → wrapper → HLS y añade `.mov` → Embed69/host → HLS. Las bases configurables son `PELISJUANITA_BASE` (sitio, por defecto `https://pelisjuanita.org`; API completa opcional con `PELISJUANITA_API_BASE`) y `PELISPEDIA_BASES` (lista `.is` y `.mov` separadas por comas). Las respuestas en vivo inspeccionadas confirman fichas y wrappers de estos contratos, pero todavía no una cadena completa ficha → player → host → HLS/MP4 en ambos sitios. Por eso permanecen apagados hasta probar una película y un episodio reales; los mocks sólo demuestran routing y filtración, no disponibilidad actual del sitio.

**Netnaija, M2Box y OfficialMovieBox** son adaptadores independientes y condicionales, no parte de `DEFAULT_PROVIDERS`. Comparten el motor H5 de `src/moviebox.js`, pero cada uno tiene su propio módulo (`src/netnaija.js`, `src/m2box.js` y `src/officialmoviebox.js`), parser, estado JWT, etiqueta `bingeGroup` y cabeceras. Aceptan IMDb mediante Cinemeta, un slug con su prefijo o una URL de su dominio; en series se admite `season`/`episode` en la URL y `:temporada:episodio` en los aliases. La búsqueda firma su JWT por separado y el CDN recibe el Referer del sitio correspondiente. Se activan con `STREAM_PROVIDERS=…,netnaija,m2box,officialmoviebox`, `?providers=…` o el idioma de proveedores del enlace personal.

Sólo se entregan HLS/MP4 directos después del pipeline de validación; el clip de aviso de `macdn.aoneroom.com/other/` y las entradas `vipLocked` se filtran. Si `subject/play` no ofrece un medio real, se prueba `subject/download` por el proxy del sitio. Las bases y APIs se configuran con `NETNAIJA_BASE`/`NETNAIJA_API`, `M2BOX_BASE`/`M2BOX_API` y `OFFICIALMOVIEBOX_BASE`/`OFFICIALMOVIEBOX_API`; cada `*_DISABLED=1` apaga su adaptador sin desactivar MovieBox.

Las fichas JSON de Titanic, Modern Family y Matchbox se comprobaron en el backend, pero las llamadas `subject/play` probadas devolvieron únicamente un aviso MP4 de 23 segundos, sin HLS/DASH ni un stream real verificado. Por eso estos adaptadores quedan opt-in: los mocks demuestran routing, cabeceras y filtrado, no disponibilidad actual de reproducción en vivo.

**NetMirror** (`src/netmirror.js`) es también condicional y opt-in. A diferencia
de sus hermanos H5 no comparte motor: su reproductor resuelve por TMDb
(`/watch-tmdb/{tmdb}` + `/api/embed-tmdb/{tmdb}`), así que el adaptador pide
el token `data-et` de la ficha y la API del título por los dos espejos
(`netmirror.ltd`, `netmirror.film`), y entrega solo MP4/HLS con formato
evidenciado y su Referer. Acepta `netmirror:550`, `netmirror:tv:1399:1:2`,
`netmirror:tt0133093`, los IDs genéricos y las URLs `/watch-tmdb/…` del sitio.
Se activa con `STREAM_PROVIDERS=…,netmirror`, `?providers=netmirror` o su
`?providers=netmirror`; `NETMIRROR_DISABLED=1` lo apaga. La familia rota de
dominio (`net11.cc`, `net27.cc`…): `NETMIRROR_HOSTS` añade espejos sin tocar
el código.

**Cine24h, PelisForte, SeriesFlix y PelisFlix** (`src/latinowp.js`)
son la familia «WordPress latino + servidores», también condicionales y
opt-in. SeriesFlix y PelisFlix comparten el tema TPost (`ul.MovieList` con
`article.TPost` y servidores en `div[data-url]` base64 dentro de `li`).
(Cuevana2 se retiró en 2026-12: sin dominio vivo confirmado —`.run` expirado
y el resto en la blacklist del propio Alfa—; el recorrido de JSON tipo Next.js
`nextJsonEmbeds` queda como respaldo genérico del motor.) Comparten cadena —buscador
`/?s=`, ficha con los reproductores agrupados por audio— así que el módulo
tiene un motor y un perfil por sitio; añadir un sitio nuevo es una entrada en
`LATINOWP_SITES` (más su extractor si estrena tema). Rutas portadas de los
canales homónimos del add-on Kodi Alfa: Cine24h publica los embeds en
`<li data-src>` codificados en base64 dentro de bloques `div.drpdn` (uno por
audio). El respaldo común entiende
además el reproductor **DooPlay** (`div.player` con `li[data-url]`) y, si no
hay nada, cualquier iframe de un host conocido. Solo entran audio
**Latino/Castellano**: la etiqueta `SUB`/`VOSE` descarta el embed, y cuando el
sitio no declara audio manda el idioma del perfil. Aceptan `cine24h:tt…`,
`cine24h:550`, `cine24h:<slug>`/URL de ficha y el sufijo `:temporada:episodio`
(en series baja de la ficha de la serie al enlace del episodio). Los espejos se
cambian sin tocar código con `CINE24H_BASE`. Se activa con
`STREAM_PROVIDERS=…,cine24h` o `?providers=`. (PelisForte, SeriesFlix y
PelisFlix se retiraron el 2026-12-29: 403/sin respuesta/404 desde datacenter.)


> **Los dos proveedores Byse van apagados por defecto** (`STREAM_PROVIDERS` sin ellos): su
> reproducción depende de Byse y el sitio bloquea los POST del reproductor
> (`captcha`, `playback`) desde IPs de centro de datos —verificado desde GitHub
> Actions el 2026-12-26: `settings` responde 200 con `captcha_required: true` y
> `captcha`/`playback` devuelven `403` de nginx—. El protocolo está implementado
> y probado sin red; se activan con
> `STREAM_PROVIDERS=…,vestroiakr,bajeczki24` (o con el idioma polaco del enlace personal).
> El blog de Vestroia además responde `429` a la página del post desde esas IPs:
> por eso las fuentes se leen del feed JSON, que sí contesta.

**Byse** (`src/byse.js`, compartido): reproductor SPA de hosts rotativos
(`bysewihe.com`, `bysesayeveum.com`, `bysekoze.com`, `gn1r5n.org`…) que usan
varios catálogos polacos. La página `/e/<code>` no lleva el vídeo: hay que pedir
las fuentes a su API y descifrarlas. Cadena implementada, verificada con capturas
reales del reproductor: detalles de embed (`embed_frame_url`, el host del frame
rota) → ajustes (`captcha_required`) → reto de captcha → solución
proof-of-work → token → `playback` con `X-Captcha-Token` y cuerpo
`{"fingerprint":{}}` → payload **AES-256-GCM**. La clave son **dos** trozos de
`key_parts` elegidos por `version` (`parts[version-1]` + `parts[31-version-1]`,
en base64url sin relleno); concatenar todos los trozos no descifra nada. El reto
se anuncia como `sha256-leading-zero-bits` y el bundle del reproductor trae
además un hash propio: se prueban los dos (SHA-256 resuelve 16 bits en ~50 ms;
el propio tarda ~4 s) y decide el servidor. Sin `X-Embed-Origin`,
`X-Embed-Referer` y `X-Embed-Parent` la API responde 403 «embedding from this
domain»; la solución del PoW cede el hilo cada 2 048 intentos para no bloquear el
event loop. Los enlaces `/d/<code>` de los blogs son el mismo vídeo que
`/e/<code>` y se reescriben. **Solo se entregan HLS/MP4/MKV públicos**: sin
medios verificados no se devuelve nada (nunca el embed).

**Vestroia Kreskówki** (`vestroiakr.js`, `vestroiakr.blogspot.com`): blog de
Blogspot con series, películas y dibujos doblados al polaco. Índice = feed JSON
de Blogger (`/feeds/posts/default?q=<título>&alt=json&max-results=15`), que busca
en el texto de los posts y devuelve el enlace **y el HTML completo del post** (la
página del post responde 429 desde IPs de centro de datos; el feed, no). Ese HTML
se parsea a enlaces
de reproductor con su marca «ODCINEK n» / «SEZON k» más cercana por encima y cada
embed se lleva a directo: Byse con `extractByse`, FileMoon y clones con
`hostextract`. **Veev ya se resuelve** (`extractVeev`, portado de ResolveURL: diccionario de sufijos + `/dl?op=player_api&cmd=gi`): en los posts antiguos es el respaldo de Byse.
Los títulos del blog están en polaco, así que con un IMDb/TMDb el casado por
título solo se acepta si el **texto del post** nombra el título pedido y el año
no se contradice (el `q` del feed ya encontró ese post por su texto); si no hay
prueba se devuelve `[]` antes que otra película. Como Cinemeta solo da el título
internacional, los cuatro proveedores polacos reintentan con el título en polaco
(TMDB `language=pl-PL` con token, o Nuvio pl-PL sin él) cuando el primer pase no
casa —ver `docs/proveedores-polacos.md`—. Con `vestroiakr:<slug>` o la URL
del post no hace falta esa prueba. Base con `VESTROIAKR_BASE`.

**Bajeczki24** (`bajeczki24.js`, `bajeczki24.pl`): catálogo polaco estático, sin
buscador en el servidor (`/szukaj/?q=` no existe y `/?s=` ignora la consulta), así
que el índice es su `sitemap-index.xml` → `sitemap-0.xml` (4 970 rutas medidas el
2026-12-26: `/filmy/<género>/<slug>/`, `/seriale|bajki/<slug>/<temporada>/<episodio>/`), en
memoria con TTL de 6 h y sin abortarse si el proveedor agota su presupuesto (si
no, el índice no se llenaría nunca). El título se casa con los slugs posibles
(sin acentos, con año y sin artículo inicial); en series se exige la ruta del
episodio pedido. La ficha se lleva a directo por Byse. Con `bajeczki24:<slug>` o
la URL de la ficha no se usa el índice para casar el título. Base con
`BAJECZKI24_BASE`.

**Archive.org** (`src/archiveorg.js`) es un proveedor condicional y opt-in para
películas polacas. Acepta `archiveorg:<identifier>` y
`https://archive.org/details/<identifier>`; con IMDb/TMDb consulta
`advancedsearch.php` y vuelve a leer `/metadata/<identifier>`. Solo acepta
`mediatype=movies`, idioma polaco y una licencia Creative Commons o Public
Domain explícita en `licenseurl`. En búsqueda exige título normalizado exacto
(y año exacto cuando el título pedido lo tiene); no adivina equivalencias ni
entrega series/episodios. Los archivos se limitan a MP4/MKV, excluyendo audio,
otros contenedores, thumbnails, muestras y descargas.

Las URLs usan el host y directorio de almacenamiento publicados por Archive
(`d1`/`d2` + `dir`), restringidos a dominios `archive.org`, para no depender del
redirect de `/download/`, que el validador rechaza. La licencia es una
declaración del metadato del upload, no una auditoría independiente de derechos.
El adaptador queda apagado por defecto y sus pruebas son mocks; la reproducción
en vivo debe confirmarse con una sonda real antes de darla por disponible. Se
activa con `STREAM_PROVIDERS=…,archiveorg`, `?providers=archiveorg` o el idioma polaco
web. Base configurable con `ARCHIVE_ORG_BASE`.

**CDA.pl** (`src/cdapl.js`, condicional): el catálogo polaco más grande y el
reproductor que embeben casi todos los agregadores del país. Con un id propio
(`cdapl:<id>`) o la URL del vídeo resuelve sin buscar; con IMDb/TMDb de película
consulta `/?q=` y casa por cobertura de tokens + año (umbral 70: mejor `[]` que
otra película); con IMDb/TMDb de serie devuelve `[]` con traza, porque cda.pl
publica cada episodio como vídeo suelto. El directo lo saca `extractCda`
(`hostextract.js`), la misma cadena de yt-dlp: `/video/<id>/vfilm` →
`player_data` → ofuscación/rot13 → calidades alternativas por JSON-RPC
(`videoGetLink`). El extractor declara el formato real (MP4 u HLS): el CDN de
CDA sirve algunos ficheros como `<id>.mp4/upstream`, con la extensión en medio
de la ruta, y sin esa declaración la aduana de entrega descartaba el medio y el
proveedor devolvía `[]`. Se descarta lo premium, lo geobloqueado y el DASH. Se
suma sola cuando se pide polaco (`STREAM_POLISH_ON_DEMAND`) y se apaga con
`STREAM_PROVIDERS`, `?providers=cdapl` o el idioma polaco del enlace personal.
Base con `CDAPL_BASE`.

**Pelis182**: port de Master-HLS sin cheerio. Busca en `/?s=…`, casa tarjetas
`article.p182-card` con el score título+año+temporada del original (umbral 70) y lee
los reproductores de la ficha como botones `data-iframe` (con salto a la tarjeta
hermana de la temporada pedida). Se descartan las etiquetas Subtitulado/Inglés
explícitas. Base con `PELIS182_BASE`.


**Idioma de proveedores**: en el diálogo de instalación de la web se elige un
idioma (`providerLanguage`: `auto`, `es` = Latino (español), `en`, `pl`, `hi` =
cine indio, que agrupa hindi/tamil/telugu/malayalam/kannada…) y el servidor
activa solo el conjunto de proveedores de ese idioma (tabla
`PROVIDER_LANGUAGES` de `src/languages.js`):

| Idioma | Proveedores que activa |
|---|---|
| `es` — Latino (español) | los latinos/castellanos: `cuevana`, `poseidonhd`, `lamovie`, `pelispanda`, `entrepeliculas`, `megadede`, `cinecalidad`, `pelis182`, `hackstore`, `vimeus`, `fanpelis`, `flixlatam`, `pelispedia`, `pelisplushd`, `repelis24`, `moviemaster`, `cinesrc`, `gnulahd` y los condicionales latinos `pelisjuanita`, `cine24h`, `kimera` (más `4movie`, el primario multiaudio) |
| `en` — Inglés | `4movie`, `cinesrc`, `cinemaos`, `svstream`, `cyneva`, `sevenmovies`, `movy`, `oneflow`, `moviebox`, `netnaija`, `m2box`, `netmirror`, `officialmoviebox`, `vidfast`, `hdhub4u`, `4khdhub`, `uniquestream`, `vidsrc`, `cinejoy`, `kaizoku`, `framextv`, `mapple`, `moanatv`, `movienerds`, `vixsrc`, `candlestream`, `bikiniflix`, `hdplay4u` |
| `pl` — Polaco | `vestroiakr`, `bajeczki24`, `archiveorg`, `cdapl` |
| `hi` — Cine indio | `4movie`, `hdplay4u`, `moanatv`, `hdhub4u`, `4khdhub` |

La lista no viaja en el enlace personal ni en el manifiesto: el enlace solo
lleva el código del idioma (cifrado, ver más abajo) y la web la consulta de
`GET /api/provider-languages` para decir qué fuentes entran (en el diálogo, en
la nota de la sección Proveedores y resaltando sus tarjetas). En Stremio, el
formulario de configuración ofrece el mismo desplegable `providerLanguage`.
La selección por idioma es **estricta**: solo corren los proveedores de ese
conjunto, incluido el primario según el ID (`4movie` para `tt…`/`tmdb:…`,
`gnulahd` para slugs), que se descarta si no está en la lista; en polaco no hay
primario, así que un `tt…` solo consulta los catálogos polacos. `auto` (defecto)
deja la lista del servidor (`STREAM_PROVIDERS`, con los condicionales apagados).

La web también puede pedir `?provider_language=es|en|pl|hi` en `/stream`
(manda sobre la config del usuario) y `?providers=a,b` sigue disponible para
pruebas manuales: manda sobre todo lo anterior. Ese campo `providers`
explícito admite los extras activos por `STREAM_PROVIDERS`, los primarios y los
condicionales `vestroiakr`, `bajeczki24`, `archiveorg`, `cdapl`, `pelisjuanita`,
`vidfast`, `hdhub4u`, `4khdhub`, `netnaija`, `m2box`, `officialmoviebox`,
`netmirror`, `cine24h` y `kimera`. Si una URL antigua mezcla nombres válidos
con proveedores retirados, se conservan los extras válidos y se restaura el
primario compatible con el ID como recuperación; los nombres retirados no se
reactivan y una selección válida y limpia sigue siendo estricta. Los enlaces
guardados con `providers` en la config del usuario se siguen respetando.
`cinemaos` y `svstream` corren además como proveedores extra: con un ID IMDb o
TMDb genérico convierten con Cinemeta y consultan la misma API que su primario,
así que aceptan `tt…` sin escribir el prefijo. `svstream` va en la lista por
defecto (responde en ~0,4 s); `cinemaos` no, porque su reproductor renderizado
necesita hasta 15 s y el corte por proveedor (8,5 s) lo dejaría cortado en cada
título — eso marca la respuesta como parcial y acorta la caché de todos los
títulos, así que se activa con `providers=cinemaos` o el idioma inglés y un
`STREAM_PROVIDER_MAX_MS` holgado.

### Idiomas de audio

Cada stream se etiqueta con su idioma de audio cuando se conoce: el nombre
lleva la etiqueta al final («Unlimplay · HLS · Latino», «Bikiniflix · HLS ·
Hindi»). La detección usa, en orden: el idioma declarado por el proveedor
(Unlimplay, la categoría de su mapa —latino/castellano = español,
subtitulado = inglés—; CineSrc, su campo de idioma si lo trae), la palabra
del título (Cuevana y HomeCine ya titulan «Latino»/«Castellano») y la
afinidad de la fuente (Unlimplay, Cuevana, HomeCine, GnulaHD, PoseidonHD,
LaMovie, Pelispanda, EntrePeliculas, MegaDede y CineCalidad
son de español doblado (latino/castellano);
el resto no se presupone). Los proveedores que declaran varios audios
(HDPlay4u con hindi/tamil/telugu/malayalam) se ordenan por el preferido.
PelisPlusHD, RePelis24 y MovieMaster entran por el otro lado: son español
puro y etiquetan el audio como `es`.

| Variable | Defecto | Qué hace |
|---|---|---|
| `STREAM_LANGUAGES` | *(vacío)* | Orden de preferencia, p. ej. `es,en` o `latino,english,hindi,tamil`: esos idiomas van primero (en el orden dado), luego los sin etiquetar y al final el resto. Vacío = orden actual de los proveedores. |
| `STREAM_ONLY_LANGUAGES` | *(vacío)* | Filtro estricto, p. ej. `es`: descarta los streams cuyo idioma conocido no esté en la lista (los sin etiquetar se conservan). |
| idiomas del catálogo | — | `STREAM_LANGUAGES=hi,ta,te` ordena primero hindi/tamil/telugu (HDPlay4u declara el audio de cada stream); `pl` sigue dependiendo de `vestroiakr`/`bajeczki24` |

Códigos y nombres aceptados (se pueden mezclar): `es` (latino, castellano,
español), `en` (english, inglés), `hi` (hindi), `ta` (tamil), `te`
(telugu), `ml` (malayalam), `kn` (kannada), `bn` (bengali), `pa`
(punjabi), `mr` (marathi), `gu` (gujarati), `ur` (urdu), `pt`, `fr`, `de`,
`it`, `ja`, `ko`, `zh`, `ru`, `ar`, `tr`, `pl`, con variantes regionales
(`es-MX`, `en-US`…). En la web, el desplegable «Idioma preferido» del
resolver pide lo mismo una sola vez vía `?lang=es` en la ruta `/stream`
(acepta también `?only_lang=es`); en Stremio manda la configuración del
servidor. #### Configuración por usuario (enlace personal)

Cada usuario puede fijar **sus** idiomas, su idioma de proveedores (y el modo
del halo, campo `halo`) en su propia instalación, sin tocar el servidor: el
manifiesto declara los campos `languages`, `onlyLanguages`, `providerLanguage`,
`halo` y `blocked` con `behaviorHints.configurable`, así que Stremio muestra el
botón **Configurar**.

La web no usa el segmento JSON en claro: el diálogo de instalación pide al
servidor un **token cifrado** (`POST /api/config-token`), lo pone como primer
segmento de la URL y la configuración viaja dentro con AES-256-GCM
(`src/config-token.js`; mismo texto → mismo token, así que el enlace no cambia
entre recargas):

```
https://<tu-host>/<token>/manifest.json
```

`{token}` es base64url opaco (la URL no enseña idiomas ni proveedores) y se abre
solo en el servidor con `CONFIG_SECRET` (si falta, `HLS_PROXY_SECRET`, después
`DEBUG_TOKEN` y, en último caso, una clave efímera del proceso que caduca al
reiniciar — se avisa en el log). `POST /api/config-open` permite a la web
rellenar el formulario al abrir `/{token}/configure`. El segmento JSON clásico
de Stremio (`encodeURIComponent(JSON.stringify(config))`, el que produce el
formulario propio de Stremio) se sigue aceptando para no romper instalaciones
existentes:

```
https://<tu-host>/%7B%22languages%22%3A%22es%2Cen%22%2C%22onlyLanguages%22%3A%22es%22%7D/manifest.json
```

La configuración del usuario manda sobre `STREAM_LANGUAGES` del servidor en sus
peticiones `/stream`; `?lang=`/`?only_lang=`/`?provider_language=` de la web
siguen mandando sobre ambas para esa consulta. Sin segmento en la URL, el add-on
se comporta como siempre (defecto del servidor).

Ejemplos: servidor solo en latino → `STREAM_ONLY_LANGUAGES=es`;
latino primero y luego inglés → `STREAM_LANGUAGES=es,en`; cine indio →
`STREAM_LANGUAGES=hi,ta,te,en`; catálogos polacos primero →
`STREAM_LANGUAGES=pl,en`. En la web, el selector **Idioma preferido** del
resolver y los campos del diálogo de instalación (**Polaco, luego inglés**,
**Polaco**, **Solo polaco**) escriben `pl` en esa misma configuración, y
Vestroia, Bajeczki24, Archive.org y CDA.pl etiquetan sus streams como `pl` para que el
orden y el filtro funcionen.

### Proveedores retirados o no verificados

| Fuente | Motivo |
|---|---|
| VideoApp / Vimeos | Los reproductores públicos probados mostraron «La sesión del reproductor expiró» y «Contenido no disponible»; no se obtuvo HLS y la cadena podía sumar tres peticiones. |
| 4movie: Jupiter | Las comprobaciones públicas devolvieron `No direct streams resolved from JUPITER`; no aportó medios. |
| 4movie: HubCloud / MOON / VENUS | En las comprobaciones devolvió los mismos enlaces de Castle con otra etiqueta; también ejecuta búsquedas y scrapers adicionales antes de ese fallback. Se conserva Castle, no el duplicado. |
| 4movie: Mars en series | No devolvió medios en los episodios comprobados; se mantiene únicamente para películas, donde sí devolvió HLS. |
| GnulaHD: Byse y VOE | VOE requería redirecciones y una prueba SHA-256. Byse ya está implementado y verificado (`src/byse.js`, lo usan Vestroia y Bajeczki24), pero no se ha conectado al primario GnulaHD: su lista de servidores no se ha vuelto a comprobar con el extractor nuevo. |
| GnulaHD: Savefiles, Vidsonic, Vixeo y Filemoon | Savefiles mostró CAPTCHA en la comprobación pública; los otros no aportaron medios verificados. Se retiraron también sus fallbacks genéricos. |
| FlyStream (`flystream.net`) | Las rutas de búsqueda de reproducción probadas devolvieron `403 Playback unavailable`; no se obtuvo ningún medio. Hoy la web resuelve las fuentes en el navegador vía su propia API no documentada y no hay extractor público que portar. |
| StreamlyFun (`streamlyfun.nl`) | `/api/stream/resolve` devolvió `401 TOKEN_REQUIRED`; no se verificó ningún `streamUrl`. |
| Ghostflix (`ghostflix.st`) | El reproductor VidBolt devolvió `404` y la API pública `403`/errores en las comprobaciones; no se verificó ningún medio. No se consulta ni se anuncia. |
| Catflix (`catflix.mov`) | La web actual es una app SvelteKit cuyo API interno no es público (rutas de datos 404, sin protocolo en extractores públicos); la versión antigua era otro sitio (`catflix.su`). Sin medio directo verificable no se registra: nunca se entregan embeds. |
| Stellar (`stellar.rip`) | El reproductor exige pasar la verificación de navegador de Cloudflare y resolver un puzzle en el cliente («Verifying your browser»); la única implementación pública lo hace con una ventana Electron oculta. Sin navegador real no hay extractor HTTP: no se registra. |
| BingeAPI (`bingeapi.com`) | API pública solo para embeber iframes (`bingeapi.st/embed/…`), con página antibot para hosting/datacenter; no hay endpoint público de fuentes. Sin extractor directo no se registra (embeds prohibidos). |
| ArrowTV (`arrowtv.net`) | Fork de P-Stream: la página del reproductor responde «Are You a Robot?» (desafío anti-bots) a peticiones sin navegador. Sin extractor HTTP verificable no se registra. |
| Nexa (`nexa.mov`) | SvelteKit con las fuentes tras un puzzle cliente (`sourcesPuzzle` con ticket en los datos de página): resolverlo exige invertir su JS sin extractor público conocido. No se registra hasta tener un protocolo HTTP verificado. |
| StreamingUnity (`streamingunity.day`) | Catálogo con IDs internos propios y reproductor que carga las fuentes por JS/API no documentada; sin mapeo ID↔TMDb/IMDb ni endpoint verificado no se registra. |
| MaxVOD (`maxvod.tv`) | Su reproducción exige cuenta: las fichas de película y los `?sezon=&odcinek=&player=<uuid>` de serie responden «Dostęp tylko dla zalogowanych». Las páginas listan versiones por idioma (Dubbing/Lektor/Oryginał) y UUID de reproductor, pero sin sesión no hay ninguna fuente que resolver. Sin medio público verificado no se registra. |
| Youplex (`youplex.site`) | Frontend y API devolvieron `403` en las comprobaciones; no se verificó ningún medio. No se consulta ni se anuncia. |
| DramaHQ (`dramahq.tv`) | Retirado en la auditoría del 2026-12-26: su buscador responde `403` a clientes de centro de datos y no aportó ningún stream en ninguna de las dos pasadas del doctor. |
| MP4Hydra (`mp4hydra.org/.top`) | Retirado: `.org` sirve una página «back soon» y `.top` ya no resuelve por DNS. |
| TungTube (`media.tung.download`) | Retirado: su API responde `403` (Cloudflare) a la IP del runner en todas las llamadas. |
| Cuevana3 (`www3.cuevana3.is`) | Retirado: `/search/<título>/` responde `403` a clientes de centro de datos. El proveedor unificado Cuevana (familia `cuevana3[a-z].pro`) sigue activo. |
| 2Embed (`2embed.cc`) | Retirado: su embed responde `403`; además solo aportaba enlaces externos, nunca medios directos. |
| Zoryva (`zoryva.me`) | Retirado: `403` en su API `/api/extract`. |
| Chillflix (`chillflix.pw`) | Retirado: `403` en el embed y en la API de fuentes. |
| KissBae (`kissbae.com`) | Retirado: `403` en las páginas watch desde el runner. |
| BingeBox (`popcornmovies.st`) | Retirado: desafío gestionado de Cloudflare, `403` sin cookie válida atada a la IP. |
| ZXCStream (`zxcstream.com/.xyz`) | Retirado: sus dominios y espejos ya no resuelven por DNS. |
| VidSpark (`vidspark.to`) | Retirado: dominio sin DNS; su API vidora tampoco responde. |
| VidNest (`vidnest.fun`) | Retirado: su API (`new.vidnest.fun`) responde `523` (origen caído). |
| PelisPlus (`pelisplushd.la`) | Retirado: `/search` responde `403` a la IP del runner. |
| SoloLatino (`sololatino.net`) | Retirado: `/buscar` responde `403`. |
| SeriesFlix (`seriesflixhd.casa`) | Retirado: el dominio redirige a `seriesflixhd.homes`, cuyas rutas (`/serie/…`) ya no coinciden con las que sondeaba el extractor (`/pelicula/…`): todo daba 404. |

Los proveedores retirados o no verificados no se anuncian en el manifiesto ni se
consultan al resolver. Sus URLs y aliases devuelven una lista vacía, sin
redirecciones a otras fuentes. Catálogo, publicidad de 4K, iframes y páginas de
descarga no se consideran evidencia de un stream reproducible en Stremio.

### Anime UniqueStream (condicional, no anunciado)

El alias explícito `uniquestream:watch:T5HGWmie` y los enlaces
`https://anime.uniquestream.net/watch/<id>/details` pueden consultar la API de
anime mediante el endpoint HTTP del add-on. Solo devuelven un stream si el master firmado responde como HLS real; si
el CDN no está accesible, la lista queda vacía. La API y los subtítulos se
confirmaron, pero el master no pudo validarse desde este entorno. Por eso no se
incluye en el manifiesto ni entre las fuentes activas anunciadas.

El soporte condicional reescribe playlists y claves AES-128 a través del propio
add-on para mantener la misma IP de resolución y reproducción; no devuelve
páginas, iframes, DRM ni publicidad. Las claves se desenvuelven en memoria y
nunca se almacenan. Para usarlo desde un despliegue, el add-on debe ser accesible
por una URL pública; la app la deriva de cada petición (en Beamup, del Host
interno) y solo hay que fijarla con `PUBLIC_BASE_URL` en despliegues cuyo
proxy no conserva ningún host reconocible.

## Configuración

| Variable | Por defecto | Descripción |
|---|---|---|
| `PORT` | `7000` | Puerto HTTP |
| `HOST` | `0.0.0.0` | Interfaz de escucha |
| `GNULAHD_BASE` | `https://ww3.gnulahd.nu` | Base de GnulaHD |
| `GNULAHD_TIMEOUT_MS` | `8000` | Presupuesto total de GnulaHD; los hosters comparten el tiempo restante |
| `FOURMOVIE_BASE` | `https://4movie.in` | Base pública de 4movie |
| `FOURMOVIE_TIMEOUT_MS` | `8000` | Presupuesto total de 4movie, incluida la conversión IMDb; APIs en paralelo |
| `CINEMAOS_TIMEOUT_MS` | `15000` | Presupuesto total para CinemaOS, incluido el reintento del lector |
| `CINEMAOS_READER_BASE` | `https://r.jina.ai/` | Base opcional de un lector compatible con Jina Reader |
| `JINA_API_KEY` | *(vacío)* | Clave opcional de Jina; se envía solo al lector |
| `SVSTREAM_TIMEOUT_MS` | `7000` | Presupuesto total de SvStream; una única consulta |
| `CYNEVA_TIMEOUT_MS` | `9000` | Presupuesto total de Cyneva; una única consulta JSON |
| `UNIQUE_STREAM_TIMEOUT_MS` | `8000` | Presupuesto total del soporte condicional de UniqueStream, incluida la validación del master |
| `NETMIRROR_HOSTS` | *(vacío)* | Espejos de NetMirror para el puente TMDb, separados por coma (`net11.cc,netmirror.film`). Vacío usa `netmirror.ltd` y su espejo `netmirror.film` en ese orden |
| `NETMIRROR_STREAM_REFERER` | `https://videodownloader.site/` | Referer que se manda a los enlaces firmados del CDN (su reproductor público); el proxy del propio sitio usa su origen |
| `NETMIRROR_DISABLED` | *(vacío)* | Con `1`, NetMirror no se invoca aunque esté seleccionado |
| `CINE24H_BASE` | `https://cine24h.online` | Base (dominio/espejo) de Cine24h sin barra final; el adaptador cae a `cine24h.net` si el primero no responde |
| `STREAM_PROVIDERS` | `sevenmovies,movy,oneflow,moviebox,cuevana,vidsrc,cinejoy,svstream,cyneva,kaizoku,framextv,mapple,cinesrc,moanatv,bikiniflix,movienerds,vixsrc,candlestream,poseidonhd,lamovie,entrepeliculas,megadede,cinecalidad,pelis182,hackstore,vimeus,pelispanda,hdplay4u,moviemaster,pelisplushd,repelis24,flixlatam,pelispedia,fanpelis` | Proveedores adicionales en paralelo al primario; vacío para desactivarlos |
| `STREAM_DEADLINE_MS` | `9000` | Deadline global de `/stream`: vencido ese tiempo se responde con los streams que hayan llegado, sin esperar al proveedor más lento (techo cuando `STREAM_PROVIDER_MAX_MS` está desactivado) |
| `STREAM_LANGUAGES` | *(vacío)* | Preferencia de idiomas de audio: `es,en` ordena primero el español latino y luego el inglés (códigos o nombres: `latino,english,hindi,tamil`); vacío conserva el orden de proveedores |
| `STREAM_ONLY_LANGUAGES` | *(vacío)* | Solo streams cuyo idioma conocido esté en la lista (p. ej. `es`); los sin etiquetar se conservan |
| `STREAM_HALO` | `full` | Etiquetas bonitas: `full` (nombre con `✦`, calidad, peso y emojis), `compact` (mismos datos sin adornos) u `off` (nombre original del proveedor). La configuración del usuario (`halo` en su enlace) manda sobre esta base |
| `STREAM_PROVIDER_MAX_MS` | `8500` | Corte por proveedor: ningún proveedor (primario o extra) puede tardar más de 8,5 s en responder; el que se pasa se descarta aunque llegue después (contador `providerSlowDiscarded` y desglose `slowProviders` en `/api/metrics`). `0` lo desactiva y manda el deadline global |
| `STREAM_RETIRED_COOLDOWN_MS` | `21600000` | Enfriamiento del retiro por salud del sitio (6 h): cuando el host del proveedor responde 403/410/451/52x o no resuelve, se aparta ese tiempo y la resolución ni lo llama. `0` lo desactiva. Retiros vivos en `/api/metrics` (`providersOut`) |
| `STREAM_PRIMARY_CAP_MS` | `25000` | Si al vencer el deadline aún no hay ningún stream, se espera solo al primario hasta este tope (p. ej. CinemaOS, con presupuesto propio de 15 s); con el corte por proveedor activo no supera `STREAM_PROVIDER_MAX_MS` |
| `STREAM_VALIDATE_MS` | `3000` | Presupuesto de la validación previa a la entrega: se sondean las URLs finales (sin seguir redirecciones, 12 en paralelo) y solo se entregan directos compatibles verificados (HLS/MKV/MP4/…); se descartan muertos, redirigidos y no verificados (0 lo desactiva) |
| `STREAM_BLOCKED_PER_PROVIDER` | `2` | Streams por proveedor que se entregan aunque la sonda reciba 403/429 o timeout (bloqueo por IP, no enlace roto): van detrás de los verificados y avisados en el título. `0` restaura el criterio estricto antiguo. También se ajusta por instalación con `blocked` en la config del manifiesto |
| `STREAM_RETIRE_REFUSALS` | `1` | Con `0`, un 403/407/429/1020 del propio host nunca retira al proveedor (solo 410/451 y los 52x) |
| `STREAM_POLISH_ON_DEMAND` | `1` | Con `0`, pedir polaco (`?lang=pl` o config con `pl`) deja de activar solo los catálogos polacos opt-in (`vestroiakr`, `bajeczki24`, `archiveorg`) |
| `STREAM_KEEP_UNVERIFIED` | `0` | Con `1`, los dudosos reales (200 con formato no confirmado desde el servidor) se conservan detrás de los verificados en vez de descartarse |
| `STREAM_STRICT_FALLBACK` | `1` | Último recurso de la validación: si en modo estricto la lista quedaría vacía, se entregan los dudosos en vez de nada (los muertos objetivos nunca). `0` lo desactiva |
| `STREAM_DROP_DASH` | `0` | Con `1`, los streams DASH (`.mpd`) no se entregan; por defecto se entregan al final y marcados, porque el reproductor del navegador no los abre |
| `STREAM_ALLOW_REDIRECTS` | `0` | Con `1`, la sonda sigue las redirecciones 3xx y se acepta el destino final; por defecto todo stream que redirige se descarta |
| `WEB_CONCURRENCY` | `1` | Workers del clúster (máx. 16): reparte el socket entre procesos para usar varias CPU. Cada worker tiene su propia caché/límites/métricas; el token de `/debug` se comparte |
| `CACHE_MAX_CONCURRENT` | `64` | Resoluciones simultáneas de títulos distintos; por encima se sirve stale o se corta sin cachear (ver «resiliencia») |
| `STREAM_PROVIDER_CONCURRENCY` | `128` | Máximo de proveedores extra trabajando a la vez en todo el proceso (semáforo del fan-out): el que espera en la cola y ya agotó su presupuesto ni se invoca. `0` lo desactiva |
| `CACHE_STALE_MS` | `300000` | Ventana stale-while-revalidate tras el TTL: el resultado caducado se sirve al instante mientras se refresca en segundo plano (0 lo desactiva) |
| `PROVIDER_BREAKER_THRESHOLD` | `5` | Agotamientos de presupuesto seguidos de un proveedor extra antes de abrir su circuit breaker |
| `PROVIDER_BREAKER_COOLDOWN_MS` | `20000` | Enfriamiento del breaker; al vencer, la siguiente petición hace de sonda |
| `SEVENMOVIES_BASE` | `https://7movies.mn` | Base de 7movies (dominio espejo si cambia) |
| `MOVY_BASE` | `https://www.movy.sc` | Base de Movy (Origin/Referer de sus streams) |
| `ONEFLOW_BASE` | `https://www.1flow.st` | Base de 1Flow (Referer del metadato) |
| `MOVIEBOX_API` | `https://h5-api.aoneroom.com` | Backend BFF de MovieBox |
| `MOVIEBOX_BASE` | `https://movieboxonline.net` | Sitio MovieBox (proxy de descargas y Referer del CDN) |
| `MOVIEBOX_DISABLED` | *(vacío)* | `1` desactiva MovieBox |
| `NETNAIJA_BASE` | `https://netnaija.film` | Sitio Netnaija; adaptador condicional |
| `NETNAIJA_API` | `https://h5-api.aoneroom.com` | Backend H5 de Netnaija |
| `NETNAIJA_DISABLED` | *(vacío)* | `1` desactiva sólo Netnaija |
| `M2BOX_BASE` | `https://m2box.org` | Sitio M2Box; adaptador condicional |
| `M2BOX_API` | `https://h5-api.aoneroom.com` | Backend H5 de M2Box |
| `M2BOX_DISABLED` | *(vacío)* | `1` desactiva sólo M2Box |
| `OFFICIALMOVIEBOX_BASE` | `https://officialmoviebox.com` | Sitio OfficialMovieBox; adaptador condicional |
| `OFFICIALMOVIEBOX_API` | `https://h5-api.aoneroom.com` | Backend H5 de OfficialMovieBox |
| `OFFICIALMOVIEBOX_DISABLED` | *(vacío)* | `1` desactiva sólo OfficialMovieBox |
| `CUEVANA_BASE` | `https://cuevana3k.pro` | Base del proveedor unificado Cuevana (familia `cuevana3[a-z].pro`); `CUEVANA3K_BASE` se acepta como alias legado |
| `PELISJUANITA_BASE` | `https://pelisjuanita.org` | Sitio de PelisJuanita; la API se deriva como `/api/rest/v1` |
| `PELISJUANITA_API_BASE` | *(vacío)* | API completa de PelisJuanita; por defecto `<PELISJUANITA_BASE>/api/rest/v1` |
| `PELISPEDIA_BASES` | `https://pelispedia.is,https://pelispedia.mov` | Bases PelisPedia separadas por comas (proveedor activo por defecto) |
| `POSEIDONHD_BASE` | `https://www.poseidonhd2.co` | Base de PoseidonHD |
| `LAMOVIE_BASE` | `https://lamovie.org/wp-api/v1` | Base de la API de LaMovie |
| `ENTREPELICULAS_BASE` | `https://entrepeliculasyseries.nz` | Base de EntrePeliculas |
| `MEGADEDE_BASE` | `https://megadede.mobi` | Base de MegaDede |
| `EMBED69_BASE` | `https://embed69.org` | Resolutor embed69 de EntrePeliculas y MegaDede (rail `/f/<imdb>/`) |
| `EMBED69_REFERER` | origen de la página | Referer de las páginas embed69 |
| `ENTREPELICULAS_HOSTS` | — | Espejos de EntrePeliculas (coma), se prueban en orden |
| `MEGADEDE_HOSTS` | — | Espejos de MegaDede (coma), se prueban en orden |
| `CINECALIDAD_BASE` | `https://cinecalidad.org/wp-api/v1` | Base de la API de CineCalidad |
| `PELIS182_BASE` | `https://pelis182.net` | Base de Pelis182 |
| `HACKSTORE_BASE` | `https://hackstore.mx/wp-api/v1` | Base de la API de Hackstore |
| `PELISPANDA_BASE` | `https://pelispanda.org` | Base de la API wpreact de Pelispanda |
| `HDPLAY4U_BASE` | *(vacío)* | Base de HDPlay4u; por defecto prueba `hdplay4u.tv` y su espejo `hdplay4u.net` |
| `PELISPLUSHD_BASE` | `https://pelisplushd1.ws` | Base de PelisPlusHD (el dominio rota: `pelisplushd1.ws`, `pelisplushd.bz`…) |
| `REPELIS24_BASE` | `https://repelis24.pm` | Base de RePelis24 (rota: `.pm`, `.tf`, `.ing`…) |
| `MOVIEMASTER_BASE` | `https://demo.moviemaster.lat` | Instalación de MovieMaster a usar (la demo sirve; cualquier sitio del CMS responde igual) |
| `VIMEUS_BASE` | `https://vimeus.net` | Base de Vimeus |
| `VIMEUS_VIEW_KEY` | clave de embed de vimeus-streamer | `view_key` de las páginas de Vimeus |
| `VESTROIAKR_BASE` | `https://vestroiakr.blogspot.com` | Base del blog de Vestroia |
| `BAJECZKI24_BASE` | `https://bajeczki24.pl` | Base de Bajeczki24 (de ahí sale el sitemap) |
| `ARCHIVE_ORG_BASE` | `https://archive.org` | Base de metadata y búsqueda de Archive.org (proveedor condicional) |
| `CDAPL_BASE` | `https://www.cda.pl` | Base de CDA.pl (proveedor condicional polaco) |
| `CINEJOY_BASE` | `https://cinejoy.pk` | Base de Cinejoy (origen de cabeceras) |
| `KAIZOKU_BASE` | `https://kaizoku.site` | Base de Kaizoku (origen de cabeceras) |
| `FRAME_XTV_BASE` | `https://framextv.app` | Base de FrameXTV (origen de cabeceras) |
| `KAIZOKU_API_BASE` | `https://api.kaizoku.site` | API de fuentes directas de Kaizoku |
| `KIMERA_BASE` | `https://kimeraweb.com` | Base de Kimera (origen de cabeceras y catálogo) |
| `HLS_PROXY_SECRET` | *(vacío)* | Secreto HMAC compartido por los workers para firmar `/media/kaizoku` y `/media/kimera`; si falta se usa `DEBUG_TOKEN` o un fallback del proceso |
| `FRAME_XTV_API_BASE` | `https://api.framextv.cc` | API de fuentes directas de FrameXTV |
| `CINEJOY_API_BASE` | `https://api.wing.st` | Puerta wing de Cinejoy (extractores directos) |
| `MAPPLE_BASE` | `https://mapple.fun` | Base de Mapple (API de hosters) |
| `MOANATV_PASS` | *(vacío)* | Pase anti-bot (~2 h) de la API de MoanaTV; sin él solo responde Levi |
| `MOANATV_BASE` | `https://moanatv.live` | Base de MoanaTV (Origin/Referer) |
| `CINESRC_BASE` | `https://cinesrc.st` | Base de CineSrc (firma y server action) |
| `MAPPLE_SUBS_BASE` | `https://sub.wyzie.io` | API pública de subtítulos de Mapple |
| `DISCORD_PROMO` | `1` | `0` apaga el enlace de soporte (Discord) que encabeza `/stream` cuando hay streams; `1` o vacío lo mantiene |
| `DISCORD_INVITE_URL` | `https://discord.gg/4kaAgKnCku` | Invitación de Discord del enlace de soporte que encabeza `/stream` |
| `PUBLIC_BASE_URL` | *(vacío)* | Override opcional de la URL pública (proxies de UniqueStream y Kaizoku); sin fijarla se deriva del host de la petición y, en Beamup, el dominio público se reconstruye desde el Host interno —sin variables, el logo y el fondo salen bien igual— |
| `CONFIGURE_URL` | *(vacío)* | Destino opcional de `/configure` |
| `RATE_LIMIT_STREAM_PER_MIN` | `120` | Presupuesto de `/stream` por IP y minuto (token bucket) |
| `RATE_LIMIT_WEB_PER_MIN` | `300` | Presupuesto del resto de rutas por IP y minuto |
| `RATE_LIMIT_DEBUG_PER_MIN` | `60` | Presupuesto de `/debug` |
| `RATE_LIMIT_MEDIA_PER_MIN` | `600` | Presupuesto de `/media/...` (segmentos HLS en tránsito) |
| `RATE_LIMIT_DISABLED` | *(vacío)* | `1` desactiva el límite de peticiones |
| `METRICS_TOKEN` | *(vacío)* | Si existe, habilita `GET /api/metrics` (Bearer o `?token=`) |
| `CONFIG_SECRET` | *(vacío)* | Clave de los enlaces personales cifrados (`/{token}/manifest.json`): con ella los tokens sobreviven a reinicios y despliegues. Sin ella se reutiliza `HLS_PROXY_SECRET`, luego `DEBUG_TOKEN` y, en último caso, una clave efímera que invalida los enlaces al reiniciar |
| `DEBUG_TOKEN` | *(vacío)* | Si existe, habilita `GET /debug/:type/:id` (Bearer o `?token=`) y no rota; sin él, `createApp` responde404 y `npm start` genera un token temporal por arranque impreso en el log (el caso Beamup, sin panel de variables; ver «Variables en Beamup») |
| `ACCESS_LOG` | *(encendido)* | `0` silencia el acceso en JSON estructurado |
| `LOG_LEVEL` | `info` | Nivel del log de acceso: `error` solo errores, `warn` añade peticiones lentas, `info` todo, `off` nada |
| `SLOW_REQUEST_MS` | `5000` | Peticiones por encima de este tiempo se avisan como `slow http` (0 lo desactiva) |
| `SERVER_KEEP_ALIVE_TIMEOUT_MS` | `65000` | Keep-alive del socket HTTP del proceso |
| `SERVER_HEADERS_TIMEOUT_MS` | `66000` | Tiempo para recibir las cabeceras completas de una petición |
| `SERVER_REQUEST_TIMEOUT_MS` | `120000` | Tiempo máximo de una petición completa (red de seguridad tras el proxy) |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | Espera máxima al apagar antes de cerrar conexiones a la fuerza |
| `SERVER_MAX_CONNECTIONS` | *(sin tope)* | Tope opcional de conexiones simultáneas del proceso |

## Operación a escala

El servidor está preparado para servir a muchos clientes a la vez:

- **Caché de resolución con coalescción** (`src/cache.js`): los streams
  resueltos se guardan15 min en memoria (los vacíos y los parciales por
  deadline,1 min: un parcial es solo «lo que llegó a tiempo», así que no debe
  ocultar los streams del proveedor lento durante15 min) y las peticiones
  simultáneas del mismo título comparten una sola resolución. LRU con tope
  de500 entradas. Los cuerpos de proveedor se leen con tope (8 MB en todos
  los transportes; 64 KB en las claves del proxy de UniqueStream) para que un origen
  desbocado no agote la memoria. **Stale-while-revalidate**: un resultado
  completo recién caducado se sirve al instante mientras se refresca en
  segundo plano (`CACHE_STALE_MS`), en vez de hacer esperar a cada cliente;
  si el refresco falla o vuelve vacío se conserva el stale. **Anti-
  saturación**: con `CACHE_MAX_CONCURRENT` resoluciones de títulos
  distintos en vuelo, las nuevas reciben el stale si existe y en último
  caso un `{"streams":[]}` sin cachear al instante — mejor que encolar
  hasta desplomarse (contador `streamShed` en `/api/metrics`). **Guarda
  SSRF**: todos los transportes al exterior (`fetchGuarded` en
  `src/http.js`) validan el host inicial y CADA salto de redirección
  contra rangos internos (loopback, RFC1918, link-local 169.254/16,
  CGNAT, `.local`/`.internal`, IPv6 únicas locales/de enlace), y la sonda
  de validación aplica la misma guarda a las URIs de segmentos que vienen
  en las playlists de terceros; las cabeceras `X-Forwarded-*` del origen
  público solo se honran tras un proxy de confianza. Los cuerpos se leen
  truncando en streaming (nunca enteros en memoria) en todos los
  proveedores, incluidos los wrappers propios. El fan-out extra lleva
  además un semáforo de proceso (`STREAM_PROVIDER_CONCURRENCY`, 128): con
  la caché a tope, 64 títulos × ~27 extras no lanzan más de 128 trabajos
  reales contra los orígenes, y el extra que agota su presupuesto en la
  cola directamente no se invoca.
- **Corte por proveedor y deadline de `/stream`** (`src/resolve.js`):
  primario y extras corren en paralelo. Ningún proveedor puede tardar
  más de 8,5 s en responder (`STREAM_PROVIDER_MAX_MS`): el que se pasa se
  descarta aunque llegue después, y los lentos de forma reiterada acaban
  cayendo en su circuit breaker, así que ni siquiera se les paga ese
  corte en cada título. Con el corte desactivado (`0`), la respuesta
  sale a más tardar al deadline global (`STREAM_DEADLINE_MS`, 9 s) con
  lo que haya llegado —antes se esperaba al proveedor más lento y
  Stremio descartaba la respuesta por tardía, dejando la lista vacía
  aunque otro proveedor ya tuviera streams— y si a los 9 s no ha llegado
  ningún stream se espera al primario hasta `STREAM_PRIMARY_CAP_MS`
  (25 s), el caso de CinemaOS, cuyo presupuesto propio es de 15 s. Un
  primario que falla tampoco descarta el resto. Cada proveedor extra
  lleva **circuit breaker**: tras `PROVIDER_BREAKER_THRESHOLD`
  agotamientos seguidos se le deja de llamar durante
  `PROVIDER_BREAKER_COOLDOWN_MS` (la siguiente petición hace de sonda),
  para no pagar su timeout en cada título nuevo durante una caída.
- **Límite de peticiones por IP** (`src/rate-limit.js`): token bucket con
  presupuestos separados — `/stream` 600/min, `/debug` 60/min, `/media` 600/min,
  resto 300/min — con `Retry-After` en el 429 (sin cabeceras `X-RateLimit-*`:
  no se anuncia el presupuesto). En `/stream`, al limitarse se responde 200
  vacío con `no-store` en vez de 429, para que clientes como Nuvio no
  muestren el error. Las IPv6 se
  agrupan por /64 y solo se confía en `X-Forwarded-For` cuando el socket viene
  de un proxy de confianza (bucle interior o red privada).
- **`GET /health`** devuelve solo `{ ok: true }` sin caché; `app.json`
  declara el healthcheck de arranque que Dokku/Beamup usa para no aceptar un
  despliegue con la app caída. **`GET /ready`** es la readiness para
  balanceadores: 200 aceptando tráfico y 503 durante el drenaje del apagado
  por SIGTERM/SIGINT, mientras terminan las respuestas en vuelo.
- **`GET /debug/:type/:id`** expone `fetches` y `trace` del pipeline
  (endpoints internos de cada proveedor), así que está cerrado salvo token:
  sin `DEBUG_TOKEN` fijo responde404, y `npm start` genera uno temporal por
  arranque (impreso en el log; es la vía de Beamup, que no tiene panel de
  variables). La web pública resuelve con `/stream`, como Stremio.
- **`GET /api/metrics`** (opcional): contadores de peticiones por estado,
  resoluciones, latencia de resolución por cubos (<1 s, <3 s, <9 s, >9 s),
  caché, límites, RSS, runtime y latencia del event loop (el primer
  síntoma de saturación). Desactivado (404) salvo que exista
  `METRICS_TOKEN`; acceso con `Authorization: Bearer` o `?token=` y comparación
  a tiempo constante. En clúster, cada worker reporta lo suyo.
- **Clúster multi-proceso** (`WEB_CONCURRENCY`): el primario reparte el
  socket entre workers y los repone si mueren (tope de5 reinicios/min;
  apagado ordenado propagado). Sin la variable, un solo proceso. Cada
  petición lleva `X-Request-Id`, repetido en la línea de log `http` para
  correlacionar quejas con trazas.
- **Cabeceras de seguridad**: CSP sin scripts inline, `nosniff`,
  `Referrer-Policy`, `X-Frame-Options` y HSTS (sin `includeSubDomains`: el
  dominio de Beamup es compartido).
- **Compresión gzip** para JSON/HTML/CSS/JS con umbral de256 B; nunca se
  comprime `/media/...` ni una petición con `Range`.
- **Acceso en JSON estructurado** (una línea por petición, sin IP del
  cliente; la ruta va saneada —sin query ni el segmento `{config}` con
  claves del usuario—, se silencian estáticos, `/health` y segmentos HLS,
  y las peticiones sobre `SLOW_REQUEST_MS` se avisan aparte) y **apagado
  ordenado** con SIGTERM: drenaje con `/ready` en 503, keep-alive de65 s
  detrás del proxy y cierre forzado a los10 s (configurables).
- **Cancelación real por presupuesto**: cada proveedor extra corre con su
  `AbortSignal` (el resolver lo crea por presupuesto y lo propaga a todos
  sus fetches vía `opts.signal` y el contexto implícito de `src/http.js`):
  al vencer su corte, las peticiones en vuelo mueren al instante en vez de
  seguir en segundo plano consumiendo red y huecos del semáforo.
- **CI**: el workflow `Pruebas` ejecuta la suite en cada push a `main` y en
  cada pull request.

## Pruebas

```bash
npm run check   # sintaxis de todos los módulos de src/
npm test        # suite completa (sin red)
npm run verify  # ambas, como en CI
npm run doctor -- tt0137523           # en vivo: qué aporta cada proveedor
npm run doctor -- tt0944947:1:1 movy  # solo un proveedor y un episodio
```

`npm run doctor` valida primero la consistencia del registro y después resuelve
el título contra cada proveedor por separado, mostrando streams, milisegundos y
el motivo del vacío (variable sin configurar,
presupuesto agotado, 403 del sitio, sin fuentes). Si el vacío es porque el
proveedor solo entiende su propio ID, el motivo lo dice y trae el ID que
acepta (`solo con su ID → …`, ver `providerIdHints()`), en vez de «no
entiende el id o falta configuración». Es la forma rápida de saber
qué proveedor «no da streams» y por qué; el arranque del servidor avisa en el
log de los que necesitan configuración (`MOANATV_PASS`, `TMDB_TOKEN`) y `/api/metrics` desglosa `providerYield` por
proveedor (llamadas, streams, vacíos y errores).

En el repositorio, el workflow **Doctor de proveedores** lo ejecuta en GitHub
Actions (que sí tiene salida a internet) para una película y una serie, y
publica el informe como anotación del check run y artefacto descargable. El
mismo informe incluye ahora una **auditoría de enlaces**: pide cada base, API y
espejo del código (58 URLs) y dice si responde, si hay muro anti-bot, si el
dominio está aparcado o muerto y si redirige a otro host. El veredicto lo pone
`src/sitehealth.js` (el mismo módulo que retira proveedores en caliente): el
informe cierra con una **propuesta de retirada** —los enlaces que responden
403 de WAF, 410/451, DNS inexistente, dominio aparcado o incautado, y los que
redirigen fuera de su marca— y escribe esa lista en `retirar-<tipo>.json`,
que el workflow publica junto al informe. La última pasada, con
sus conclusiones, está en
[`docs/auditoria-proveedores-2026-12.md`](docs/auditoria-proveedores-2026-12.md).
Así se audita la aportación real de los 29 proveedores por defecto (más `vestroiakr` y
`bajeczki24` si se añaden a `STREAM_PROVIDERS`) sin depender de la red local.

Los IDs que manda Stremio son IMDb: los proveedores que se indexan por TMDb
convierten con Cinemeta antes de rendirse (`moanatv`, `cinesrc`, `movienerds`,
`cinemaos`, `svstream`, `vestroiakr`, `bajeczki24`…). Sin esa
conversión devolvían `[]` en 1 ms y no aportaban nada en la app real — es justo lo
que detectó el doctor. Cuando el vacío es por diseño (un proveedor que solo
entiende su propio ID), el informe ya no lo mezcla con los fallos: lo dice con
`providerIdHints()` («solo con su ID → …») en vez de «no entiende el id».

Las pruebas unitarias incluyen `architecture.test.js` para los contratos del
registro, los defaults, el manifiesto y el pipeline central; también verifican
parsing, descifrado del payload de GnulaHD,
la clasificación de salud del sitio (`sitehealth.test`: 403/410/451, DNS,
aparcado, incautado, reto anti-bot, redirecciones) y el retiro en caliente
(`retiros.test`: dos 403 o un 410 retiran, 404/500 no, el 403 de un hoster
externo no condena al proveedor, el enfriamiento caduca),
pipelines simulados de GnulaHD, 4movie, CinemaOS, SvStream y Cyneva, límites de
espera y que los proveedores retirados no se consultan. También cubren la
validación condicional, el proxy HLS y el desenvuelto AES de UniqueStream, y la
suite `newproviders` ejercita 7movies (VidLink y descargas), el orden y la
deduplicación del fan-out y su presupuesto por proveedor, más `movy.test`
(descifrado MVM1 con fixtures cifradas y servidores en cascada), la prohibición
de entregar embeds (los proveedores de solo-embed no entregan nada) y
`oneflow.test` (descifrado vidy cifrado + servidores vidzee) — todo con
respuestas simuladas, sin salir a la red.
GitHub Actions incluye verificaciones de red de las fuentes activas; los
enlaces firmados no se fijan en las pruebas.
