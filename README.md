# FlixLatam + GnulaHD + VideoApp · Add-on de Stremio (solo streams)

Add-on de **Stremio** que resuelve únicamente **streams** de estas webs:

- **flixlatam.com** (vía su reproductor embed69.org)
- **gnulahd.nu** (redirige a `ww3.gnulahd.nu`)
- **videoapp.zip** (enlaces de reproductor `/e/...`, con extracción de HLS desde su iframe de Vimeos)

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

> En el plan gratuito de Render la instancia puede dormir tras un periodo sin
> tráfico y la primera petición tardar más. El workflow `.github/workflows/keep-awake.yml`
> intenta hacer ping a `/health` cada 5 minutos, pero eso no confirma por sí solo
> la causa de un fallo de instalación; revisa que `/manifest.json` responda en
> HTTP 200 y prueba a instalar esa URL directamente.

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
| URL de gnulahd | `https://ww3.gnulahd.nu/ver/pacifico/` | gnulahd |
| Episodio de gnulahd | `https://ww3.gnulahd.nu/the-crown-6x10/` | gnulahd |
| Alias de gnulahd | `gnulahd:pacifico` | gnulahd |
| Episodio por alias | `gnulahd:the-crown-6x10` | gnulahd |
| URL de reproductor | `https://videoapp.zip/e/movie/550` | videoapp.zip |
| Alias de película VideoApp | `videoapp:550` | videoapp.zip (ID TMDb ya conocido) |
| Alias de episodio VideoApp | `videoapp:tv:1399:1:2` | videoapp.zip (ID TMDb ya conocido) |
| slug pelado | `pacifico` | flixlatam y luego gnulahd |

VideoApp se integra sin buscar títulos ni consultar TMDb: hace falta pasar el
URL de reproductor o el ID TMDb que ya se tenga. Un ID IMDb (`tt...`) no se
convierte automáticamente a TMDb, para mantener el addon sin proveedores de
metadatos externos.

Cada stream devuelto incluye `behaviorHints.notWebReady` con los
`proxyHeaders` (User-Agent y Referer) que exigen los CDN, de modo que Stremio
sirve el vídeo por su proxy.

## Cómo resuelve

**flixlatam / embed69**
0. `embed69.org` está protegido por **Anubis** (proof of work): si la petición
   devuelve un 403 con el reto, el add-on resuelve el nonce
   (`SHA-256(randomData + nonce)` con `difficulty` ceros hex), lo envía a
   `/.within.website/x/cmd/anubis/api/pass-challenge` con la cookie del reto y
   repite la petición con la cookie de acceso (`src/anubis.js`).
1. Localiza el reproductor (`/vidurl/<imdb>/` o `embed69.org/f/<imdb>[-sxexx]`)
   desde la ficha de la película o la serie.
2. Lee el `dataLink` de la página del reproductor.
3. Deriva la clave AES-256-CBC: `SHA-256(LINK_CHALLENGE + LINK_SALT)`; si no
   existen, resuelve la prueba de trabajo `POW_CHALLENGE` / `POW_DIFFICULTY` /
   `POW_SALT`.
4. Descifra cada enlace y lo envía al extractor del host: VidHide/Minochinos
   (P.A.C.K.E.R. + JWPlayer), VOE (portal Altcha + configuración ofuscada) o
   netu/waaw.

**gnulahd**
1. Ficha de la película (`/ver/<slug>/`) o del episodio (`/<slug>-<s>x<e>/`).
2. Lee las credenciales inline `_gnrdPid` / `_gnrdTok` (o la tarjeta
   `a.gnrd-epc[data-id][data-t]`).
3. `GET /wp-json/gnrd/v1/player?id=<pid>&t=<tok>` → `{"p": "<base64>"}`.
4. Descifra Base64 url-safe + **XOR con la clave `gN7d`** → JSON con
   `langs[].servers[].{title,src}` y `dl[]`.
5. Resuelve cada `src` con su hoster: Vidara (`/api/stream`), Savefiles
   (`/dl` + fuentes), VOE (Altcha + F7), Vidsonic, Vixeo, Filemoon o genérico.

## Variables de entorno

| Variable | Por defecto | Descripción |
|---|---|---|
| `PORT` | `7000` | Puerto HTTP |
| `HOST` | `0.0.0.0` | Interfaz de escucha |
| `FLIXLATAM_BASE` | `https://flixlatam.com` | Base de flixlatam |
| `GNULAHD_BASE` | `https://ww3.gnulahd.nu` | Base de gnulahd |
| `CONFIGURE_URL` | *(vacío)* | Si se define, `/configure` redirige a esta URL |

## Pruebas

```bash
npm test
```

Cubren el descifrado AES y XOR de gnulahd, la prueba de trabajo, el
desempaquetado P.A.C.K.E.R., el parseo de los reproductores, los extractores de
hosts y dos pipelines completos con HTML sintético (sin red).

Además, `.github/workflows/verify.yml` prueba desde GitHub Actions (que sí tiene
salida a internet) casos en vivo de flixlatam, gnulahd y VideoApp. VideoApp puede
no ofrecer un stream para todos los IDs; el check reporta el resultado de esa
fuente independientemente de las demás.

## Aviso

Las webs cambian con frecuencia (reproductores, claves, portales). Si un
resolver deja de funcionar, suele bastar con actualizar los patrones de
`src/flixlatam.js`, `src/gnulahd.js`, `src/gnula-hosts.js` o `src/hosts.js`.
Este add-on no almacena ni redistribuye contenido: solo enlaza los streams que
dichas webs publican públicamente.

## Licencia

GPL-3.0-or-later
