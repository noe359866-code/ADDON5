# GnulaHD + VideoApp · Add-on de Stremio (solo streams)

Add-on de **Stremio** que resuelve únicamente streams desde:

- **gnulahd.nu** (incluido `ww3.gnulahd.nu`)
- **videoapp.zip** (URLs de reproductor `/e/...`)

No incluye catálogo ni consulta servicios externos de metadatos. Las páginas o
IDs se deben proporcionar desde otro catálogo o directamente como identificador
al recurso `stream`.

## Instalación

1. Despliega el servicio (Render, Railway, Fly, un VPS…) o ejecútalo en local:
   ```bash
   npm install
   npm start          # http://localhost:7000
   ```
2. En Stremio, instala `https://<tu-dominio>/manifest.json`.

`render.yaml` está preparado para desplegar en Render con health check en
`/health`.

## Identificadores admitidos

| Fuente | Ejemplo |
|---|---|
| Ficha de película GnulaHD | `https://ww3.gnulahd.nu/ver/pacifico/` |
| Episodio GnulaHD | `https://ww3.gnulahd.nu/the-crown-6x10/` |
| Alias de película GnulaHD | `gnulahd:pacifico` |
| Alias de episodio GnulaHD | `gnulahd:the-crown-6x10` |
| Reproductor VideoApp | `https://videoapp.zip/e/movie/550` |
| VideoApp con ID TMDb conocido | `videoapp:550` |
| Episodio VideoApp | `videoapp:tv:1399:1:2` |

Los IDs de VideoApp se pasan explícitamente; el addon no busca títulos ni
convierte IDs IMDb a TMDb. Los IDs IMDb no se resuelven.

## Resolución

**GnulaHD**: lee las credenciales del reproductor desde la ficha, consulta su
endpoint de player, descifra el payload XOR y extrae enlaces de servidores. Los
hosters compatibles se resuelven en `src/gnula-hosts.js`.

**VideoApp**: abre el enlace de reproductor proporcionado, sigue un iframe
permitido de Vimeos y extrae el HLS publicado por el reproductor. No consulta
catálogos ni usa otros sitios como fuentes.

Cada stream incluye `behaviorHints.notWebReady` y las cabeceras de reproducción
requeridas para el Referer.

## Configuración

| Variable | Por defecto | Descripción |
|---|---|---|
| `PORT` | `7000` | Puerto HTTP |
| `HOST` | `0.0.0.0` | Interfaz de escucha |
| `GNULAHD_BASE` | `https://ww3.gnulahd.nu` | Base de GnulaHD |
| `CONFIGURE_URL` | *(vacío)* | Destino opcional de `/configure` |

## Pruebas

```bash
npm test
```

Las pruebas unitarias verifican parsing, descifrado del payload de GnulaHD y
pipelines simulados de GnulaHD y VideoApp. GitHub Actions ejecuta las pruebas y
verificaciones de red de las fuentes activas.
