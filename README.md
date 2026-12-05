# FlixLatam + MovieMaster · Add-on de Stremio (solo streams)

Add-on de **Stremio** que resuelve únicamente **streams** de estas dos webs:

- **flixlatam.com** (vía su reproductor embed69.org)
- **demo.moviemaster.lat**

> No incluye catálogos ni metadatos. Es un add-on de recurso `stream` puro: el
> catálogo lo aporta otro add-on (IMDb, TMDB, Cinemeta…) y este add-on devuelve
> los enlaces reproducibles para la película o el episodio.

## Instalación

1. Despliega el servidor (Render, Railway, Fly, un VPS…) o arráncalo en local:
   ```bash
   npm install
   npm start          # http://localhost:7000
   ```
2. En Stremio, añade el add-on con la URL:
   ```
   https://<tu-dominio>/manifest.json
   ```
   (en local: `http://localhost:7000/manifest.json`)

El `render.yaml` del repositorio ya está preparado para desplegar en Render con
`npm install` + `npm start` y health check en `/health`.

## Uso

El add-on acepta estos identificadores en `stream/:type/:id`:

| Formato | Ejemplo | Fuente |
|---|---|---|
| IMDb de película | `tt15239678` | flixlatam/embed69 |
| IMDb de episodio | `tt0944947:2:5` | flixlatam/embed69 |
| URL de ficha | `https://flixlatam.com/pelicula/kill-aCckV8` | flixlatam |
| URL codificada | `https%3A%2F%2Fflixlatam.com%2Fpelicula%2F...` | flixlatam |
| Alias de flixlatam | `flixlatam:kill-aCckV8` | flixlatam |
| Episodio por alias | `flixlatam:got:2:5` | flixlatam |
| URL de moviemaster | `https://demo.moviemaster.lat/movie/resident-evil-noche-cero-2026` | moviemaster |
| Alias de moviemaster | `moviemaster:resident-evil-noche-cero-2026` | moviemaster |
| Episodio por alias | `moviemaster:attack-on-titan/4/1` | moviemaster |
| slug pelado | `kill-aCckV8` | flixlatam y luego moviemaster |

Cada stream devuelto incluye `behaviorHints.notWebReady` con los
`proxyHeaders` (User-Agent y Referer) que exigen los CDN, de modo que Stremio
sirve el vídeo por su proxy.

## Cómo resuelve

**flixlatam / embed69**
1. Localiza el reproductor (`/vidurl/<imdb>/`, `embed69.org/f/<imdb>[-sxexx]`)
   desde la ficha de la película o la serie.
2. Lee el `dataLink` de la página del reproductor.
3. Deriva la clave AES-256-CBC: `SHA-256(LINK_CHALLENGE + LINK_SALT)`; si no
   existen, resuelve la prueba de trabajo `POW_CHALLENGE` / `POW_DIFFICULTY` /
   `POW_SALT`.
4. Descifra cada enlace y lo envía al extractor del host: VidHide/Minochinos
   (P.A.C.K.E.R. + JWPlayer), VOE (portal Altcha + configuración ofuscada) o
   netu/waaw.

**demo.moviemaster.lat**
1. Lee el `data-embed` de la ficha (`/embed/movie|tv/{tmdb}…` + `data-pass`).
2. Canjea el `data-pass` y obtiene `PM_UI`.
3. Lista los servidores (`/servers?…`) y recupera el enlace (`/video?…`) de cada
   idioma (LAT / ESP / SUB).

## Variables de entorno

| Variable | Por defecto | Descripción |
|---|---|---|
| `PORT` | `7000` | Puerto HTTP |
| `HOST` | `0.0.0.0` | Interfaz de escucha |
| `FLIXLATAM_BASE` | `https://flixlatam.com` | Base de flixlatam |
| `MOVIEMASTER_BASE` | `https://demo.moviemaster.lat` | Base de moviemaster |
| `CONFIGURE_URL` | *(vacío)* | Si se define, `/configure` redirige a esta URL |

## Pruebas

```bash
npm test
```

Cubren el descifrado AES, la prueba de trabajo, el desempaquetado P.A.C.K.E.R.,
el parseo de los reproductores y los extractores de hosts (sin red).

Además, `.github/workflows/verify.yml` verifica en vivo desde GitHub Actions
(que sí tiene salida a internet): arranca el add-on y resuelve casos reales de
flixlatam y moviemaster, comprobando que los enlaces devueltos responden
`200 application/vnd.apple.mpegurl`. El resultado se anota en el check run.

Casos cubiertos:

| Caso | Resultado |
|---|---|
| flixlatam · ficha | 2 streams (VidHide) |
| moviemaster · ficha | 14 streams (LAT/ESP/SUB) |
| IMDb · embed69 (película) | 1 stream |
| IMDb · embed69 (episodio) | 2 streams |

Detalle conocido: `api-encrypted.moviemaster.lat` rechaza con **403** si el
`Referer` es el propio dominio del API; el resolutor envía
`Referer: https://demo.moviemaster.lat/`.

## Aviso

Las webs cambian con frecuencia (reproductores, claves, portales). Si un
resolver deja de funcionar, suele bastar con actualizar los patrones de
`src/flixlatam.js`, `src/moviemaster.js` o `src/hosts.js`. Este add-on no
almacena ni redistribuye contenido: solo enlaza los streams que dichas webs
publican públicamente.

## Licencia

GPL-3.0-or-later
