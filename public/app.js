(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const all = (selector) => [...document.querySelectorAll(selector)];
  const icon = (name) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('icon'); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`); svg.append(use); return svg;
  };
  const el = (tag, className = '', text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const normalize = (value) => String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const read = (key, fallback) => { try { const value = JSON.parse(localStorage.getItem(`flixlatam:${key}`)); return value ?? fallback; } catch { return fallback; } };
  const save = (key, value) => { try { localStorage.setItem(`flixlatam:${key}`, JSON.stringify(value)); } catch { /* private mode */ } };
  const defaults = { light: false, compact: false, motion: true, disabled: false };
  const stored = read('settings', {});
  const settings = { ...defaults, ...(stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) };
  const storedFavorites = read('favorites', []);
  const favorites = new Set(Array.isArray(storedFavorites) ? storedFavorites.filter((id) => typeof id === 'string') : []);
  const storedHistory = read('history', []);
  let history = Array.isArray(storedHistory) ? storedHistory.filter((row) => row && typeof row.id === 'string' && typeof row.type === 'string').slice(0, 15) : [];
  const state = { titleFilter: 'all', genre: 'all', titleQuery: '', showAll: false, providerFilter: 'all', current: null, controller: null, searchIndex: -1, lastResult: null, lastTarget: null };

  // Idiomas de interfaz (7): diccionario en /i18n.js, persistido por usuario.
  const I18N = window.RAPTOR_I18N || { es: {} };
  const PROVIDER_TEXT = window.RAPTOR_PROVIDER_TEXT || {};
  const UI_LANGS = ['es', 'en', 'pt', 'fr', 'de', 'it', 'hi', 'pl'];
  const DOC_TITLES = { es: 'Tu centro de streams', en: 'Your stream hub', pt: 'Seu centro de streams', fr: 'Votre centre de flux', de: 'Deine Stream-Zentrale', it: 'Il tuo hub di stream', hi: 'आपका स्ट्रीम हब', pl: 'Twoje centrum streamów' };
  const GENRE_KEY = { 'acción': 'genreAction', 'ciencia ficción': 'genreSciFi', drama: 'genreDrama', 'fantasía': 'genreFantasy' };
  const storedLang = read('ui-lang', null);
  const navLang = String(navigator.language || 'es').split('-')[0].toLowerCase();
  let lang = UI_LANGS.includes(storedLang) ? storedLang : (UI_LANGS.includes(navLang) ? navLang : 'es');
  function t(key, params) {
    let text = (I18N[lang] && I18N[lang][key]) ?? I18N.es[key] ?? key;
    if (params) for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(String(value));
    return text;
  }
  function providerText(provider) {
    return (PROVIDER_TEXT[lang] && PROVIDER_TEXT[lang][provider.id]) || (PROVIDER_TEXT.es && PROVIDER_TEXT.es[provider.id]) || provider.description;
  }

  const titles = [
    { id: 'fight-club', title: 'El club de la pelea', search: 'Fight Club', type: 'movie', year: '1999', genre: 'drama', tmdb: '550', imdb: 'tt0137523', image: 'fight-club', position: '50% 45%', badge: 'PELÍCULA', description: 'Drama · 1999' },
    { id: 'interstellar', title: 'Interstellar', search: 'Interestelar', type: 'movie', year: '2014', genre: 'ciencia ficción', tmdb: '157336', imdb: 'tt0816692', image: 'interstellar', position: '50% 50%', badge: 'PELÍCULA', description: 'Ciencia ficción · 2014' },
    { id: 'dune', title: 'Dune: Parte dos', search: 'Dune Part Two', type: 'movie', year: '2024', genre: 'ciencia ficción', tmdb: '693134', imdb: 'tt15239678', image: 'dune', position: '50% 55%', badge: 'PELÍCULA', description: 'Ciencia ficción · 2024' },
    { id: 'game-of-thrones', title: 'Game of Thrones', search: 'Juego de tronos', type: 'series', year: '2011', genre: 'fantasía', tmdb: '1399', imdb: 'tt0944947', image: 'game-of-thrones', position: '50% 48%', badge: 'SERIE', description: 'Fantasía · 2011' },
    { id: 'shawshank', title: 'Cadena perpetua', search: 'The Shawshank Redemption', type: 'movie', year: '1994', genre: 'drama', tmdb: '278', imdb: 'tt0111161', image: 'shawshank', position: '50% 45%', badge: 'PELÍCULA', description: 'Drama · 1994' },
    { id: 'batman', title: 'El caballero de la noche', search: 'The Dark Knight Batman', type: 'movie', year: '2008', genre: 'acción', tmdb: '155', imdb: 'tt0468569', image: 'batman', position: '50% 42%', badge: 'PELÍCULA', description: 'Acción · 2008' },
  ];

  const providers = [
    { id: '4movie', name: '4movie', initials: '4', color: 'violet', status: 'active', label: 'Activo', description: 'IMDb y TMDb. Fuentes EARTH, STAR y MARS.', formats: ['HLS', 'MP4', 'MKV'], example: '4movie:550' },
    { id: 'cinemaos', name: 'CinemaOS', initials: 'C', color: 'cyan', status: 'active', label: 'Activo', description: 'IMDb o TMDb: reproductor público con múltiples fuentes.', formats: ['HLS', 'MP4', 'MKV'], example: 'cinemaos:550' },
    { id: 'svstream', name: 'SvStream', initials: 'S', color: 'pink', status: 'active', label: 'Activo', description: 'IMDb o TMDb (Cinemeta): HLS y archivos de sus servidores.', formats: ['HLS', 'MP4'], example: 'tt0137523' },
    { id: 'cyneva', name: 'Cyneva', initials: 'C', color: 'orange', status: 'active', label: 'Activo', description: 'Calidad según el manifiesto HLS cuando esté disponible.', formats: ['HLS', 'MP4'], example: 'cyneva:550' },
    { id: 'gnulahd', name: 'GnulaHD', initials: 'G', color: 'violet', status: 'active', label: 'Activo', description: 'Enlaces y slugs de GnulaHD; solo medios compatibles.', formats: ['HLS', 'MP4', 'MKV'], example: 'gnulahd:el-club-de-la-pelea' },
    { id: 'sevenmovies', name: '7movies', initials: '7', color: 'cyan', status: 'active', label: 'Activo', description: 'IDs IMDb/TMDb; VidLink con calidades MP4, HLS y subtítulos.', formats: ['HLS', 'MP4'], example: 'tmdb:693134' },
    { id: 'movy', name: 'Movy', initials: 'M', color: 'cyan', status: 'active', label: 'Activo', description: 'IDs TMDb; servidores miami/boise con HLS Auto y calidades.', formats: ['HLS'], example: 'movy:278' },
    { id: 'cinesrc', name: 'CineSrc', initials: 'C', color: 'violet', status: 'active', label: 'Activo', description: 'Extractor directo: token de telemetría + server action de Next.js del reproductor.', formats: ['HLS', 'MP4', 'MKV'], example: 'cinesrc:278' },
    { id: 'oneflow', name: '1Flow', initials: '1', color: 'cyan', status: 'active', label: 'Activo', description: 'IDs TMDb; ciudades de wecollege y servidores peak/dcloud.', formats: ['HLS'], example: '1flow:278' },
    { id: 'moviebox', name: 'MovieBox', initials: 'M', color: 'cyan', status: 'active', label: 'Activo', description: 'movieboxonline.net: búsqueda por título y MP4360P–1080P con Referer.', formats: ['MP4'], example: 'tt0133093' },
    { id: 'netnaija', name: 'Netnaija', initials: 'N', color: 'green', status: 'conditional', label: 'Condicional', description: 'netnaija.film: IMDb o ficha /movieDetail|/detail; activación opt-in y sólo HLS/MP4 reales.', formats: ['HLS', 'MP4'], example: 'netnaija:tt0133093' },
    { id: 'm2box', name: 'M2Box', initials: 'M2', color: 'cyan', status: 'conditional', label: 'Condicional', description: 'm2box.org: IMDb o ficha /detail|/movies; activación opt-in con Referer propio.', formats: ['HLS', 'MP4'], example: 'm2box:tt0133093' },
    { id: 'cine24h', name: 'Cine24h', initials: 'C24', color: 'orange', status: 'conditional', label: 'Condicional', description: 'cine24h.online: buscador WordPress, pestañas LAT/ESP por servidor y embeds en base64 (FileMoon, Dood); opt-in.', formats: ['HLS', 'MP4'], example: 'cine24h:tt0137523' },
    { id: 'netmirror', name: 'NetMirror', initials: 'NM', color: 'pink', status: 'conditional', label: 'Condicional', description: 'netmirror.ltd / netmirror.film: puente TMDb de su reproductor, con MP4/HLS directos y Referer del sitio; activación opt-in.', formats: ['MP4', 'HLS'], example: 'netmirror:550' },
    { id: 'officialmoviebox', name: 'OfficialMovieBox', initials: 'OMB', color: 'orange', status: 'conditional', label: 'Condicional', description: 'officialmoviebox.com: IMDb o ficha /moviesDetail|/movies; activación opt-in.', formats: ['HLS', 'MP4'], example: 'officialmoviebox:tt0133093' },
    { id: 'vidfast', name: 'VidFast', initials: 'VF', color: 'violet', status: 'conditional', label: 'Condicional', description: 'vidfast.vc en inglés: IMDb/TMDb, servidores vFast y HLS directo (worker de descifrado sobreescribible); activación opt-in.', formats: ['HLS', 'MP4'], example: 'vidfast:tt0137523' },
    { id: 'hdhub4u', name: 'HDHub4u', initials: 'H4', color: 'amber', status: 'conditional', label: 'Condicional', description: 'Catálogo en inglés/hindi: ficha → hubdrive/greenmotors → hubcloud/gamerxyt → R2/FastDL/Pixel/Google directo; espejos rotan (opt-in).', formats: ['MKV', 'MP4'], example: 'hdhub4u:tt0137523' },
    { id: '4khdhub', name: '4KHDHub', initials: '4K', color: 'fuchsia', status: 'conditional', label: 'Condicional', description: 'Catálogo 4K: ficha → greenmotors → hubcloud/gamerxyt → directo, con calidades 2160p/1080p declaradas; activación opt-in.', formats: ['MKV', 'MP4'], example: '4khdhub:tt0137523' },
    { id: 'uniquestream', name: 'UniqueStream', initials: 'U', color: 'cyan', status: 'conditional', label: 'Condicional', description: 'Anime; requiere enlaces o IDs propios y puede necesitar relay.', formats: ['HLS'], example: 'uniquestream:series:C5goYEDN' },
    { id: 'cuevana', name: 'Cuevana', initials: 'C', color: 'violet', status: 'active', label: 'Activo', description: 'Latino/Castellano por título (IMDb/TMDb); familia cuevana3[a-z].pro con servidores FileMoon/Dood extraídos a directo.', formats: ['HLS', 'MP4'], example: 'cuevana:tt0137523' },
    { id: 'vidsrc', name: 'VidSrc', initials: 'V', color: 'cyan', status: 'active', label: 'Activo', description: 'IDs TMDb; cadena RCP de vidsrcme con HLS directo y embed externo de respaldo.', formats: ['HLS', 'Embed'], example: 'tmdb:550' },
    { id: 'cinejoy', name: 'Cinejoy', initials: 'C', color: 'cyan', status: 'active', label: 'Activo', description: 'Reproductor propio por ID TMDb (/watch); se abre como enlace externo.', formats: ['Embed'], example: 'tmdb:278' },
    { id: 'kaizoku', name: 'Kaizoku', initials: 'K', color: 'pink', status: 'active', label: 'Activo', description: 'Cine y series por ID TMDb; reproductor /watch/movie y fichas /show como enlace externo.', formats: ['Embed'], example: 'tmdb:278' },
    { id: 'kimera', name: 'Kimera', initials: 'K', color: 'violet', status: 'conditional', label: 'Condicional', description: 'Latino por ID TMDb o slug; HLS con segmentos cifrados servidos por su proxy firmado.', formats: ['HLS'], example: 'kimera:550' },
    { id: 'framextv', name: 'FrameXTV', initials: 'F', color: 'cyan', status: 'active', label: 'Activo', description: 'Reproductor propio por ID TMDb (/watch); se abre como enlace externo.', formats: ['Embed'], example: 'tmdb:278' },
    { id: 'mapple', name: 'Mapple', initials: 'M', color: 'orange', status: 'active', label: 'Activo', description: 'HLS/MP4 directo de sus hosters (Zeus, Poseidon…) por ID TMDb, con subtítulos.', formats: ['HLS', 'MP4'], example: 'tmdb:278' },
    { id: 'moanatv', name: 'MoanaTV', initials: 'M', color: 'teal', status: 'active', label: 'Activo', description: 'Directo de su API (servidores Mikasa, Hange 4K… y Levi con doblajes Hindi/Tamil). Sin pase anti-bot solo responde Levi.', formats: ['HLS', 'MP4'], example: 'moanatv:278' },
    { id: 'movienerds', name: 'MovieNerds', initials: 'MN', color: 'green', status: 'active', label: 'Activo', description: 'HLS por ID TMDb desde su API pública api.movienerds.online: fuentes VidZee, CineJoy y VidRock vía su proxy, con subtítulos.', formats: ['HLS', 'MP4'], example: 'tt15239678' },
    { id: 'vixsrc', name: 'VixSrc', initials: 'Vx', color: 'violet', status: 'active', label: 'Activo', description: 'API por TMDB: embed firmado con token y máster HLS directo (FHD con ?h=1).', formats: ['HLS'], example: 'vixsrc:550' },
    { id: 'candlestream', name: 'CandleStream', initials: 'Cs', color: 'amber', status: 'active', label: 'Activo', description: 'Inglés por TMDB: vía HDHub del sitio (/api/hdhub-streams) con ficheros directos (MKV/MP4/HLS); los señuelos de la lista se descartan.', formats: ['MKV', 'MP4', 'HLS'], example: 'candlestream:550' },
    { id: 'poseidonhd', name: 'PoseidonHD', initials: 'Po', color: 'teal', status: 'active', label: 'Activo', description: 'Latino/Castellano por TMDB: videos por idioma (Next.js) vía player.php y hosts directos.', formats: ['HLS', 'MP4'], example: 'poseidonhd:550' },
    { id: 'lamovie', name: 'LaMovie', initials: 'LM', color: 'cyan', status: 'active', label: 'Activo', description: 'API latina por título (TMDB): embeds Latino/Castellano resueltos a directo.', formats: ['HLS', 'MP4'], example: 'tt0137523' },
    { id: 'pelispanda', name: 'Pelispanda', initials: 'PP', color: 'violet', status: 'active', label: 'Activo', description: 'Latino/Castellano por título (API wpreact): embeds vimeos/VOE resueltos a directo.', formats: ['HLS', 'MP4'], example: 'tt0137523' },
    { id: 'entrepeliculas', name: 'EntrePeliculas', initials: 'EP', color: 'violet', status: 'active', label: 'Activo', description: 'Latino/Castellano por IMDb: enlaces embed69 (/vidurl/) resueltos a directo.', formats: ['HLS', 'MP4'], example: 'tt0137523' },
    { id: 'megadede', name: 'MegaDede', initials: 'MD', color: 'orange', status: 'active', label: 'Activo', description: 'Latino/Castellano por IMDb: enlaces embed69 (/vidurl/) de MegaDede a directo.', formats: ['HLS', 'MP4'], example: 'tt0137523' },
    { id: 'cinecalidad', name: 'CineCalidad', initials: 'CC', color: 'cyan', status: 'active', label: 'Activo', description: 'API latina por título (TMDB): embeds Latino/Castellano de CineCalidad a directo.', formats: ['HLS', 'MP4'], example: 'tt0137523' },
    { id: 'pelis182', name: 'Pelis182', initials: 'P18', color: 'teal', status: 'active', label: 'Activo', description: 'Latino/Castellano por título: fichas Pelis182 con embeds directos.', formats: ['HLS', 'MP4'], example: 'tt0137523' },
    { id: 'hackstore', name: 'Hackstore', initials: 'HS', color: 'teal', status: 'active', label: 'Activo', description: 'Latino por título (TMDB): API de hackstore.mx con embeds vimeos/voe/videoapp resueltos a directo.', formats: ['HLS', 'MP4'], example: 'tt0137523' },
    { id: 'vimeus', name: 'Vimeus', initials: 'VM', color: 'indigo', status: 'active', label: 'Activo', description: 'Latino/Castellano por IMDb o TMDB: embeds de vimeus.net resueltos a directo; solo HLS, MP4, MKV o compatibles con Stremio.', formats: ['HLS', 'MP4', 'MKV'], example: 'tt0137523' },
    { id: 'fanpelis', name: 'FanPelis', initials: 'FP', color: 'violet', status: 'active', label: 'Activo', description: 'fanpelis.to: IMDb/TMDb, slug o URL de película y episodio. Activo por defecto; solo entrega HLS/MP4 extraíbles, nunca embeds ni descargas.', formats: ['HLS', 'MP4'], example: 'fanpelis:tt0133093' },
    { id: 'flixlatam', name: 'FlixLatam', initials: 'FL', color: 'orange', status: 'active', label: 'Activo', description: 'flixlatam.com: IMDb/TMDb, slug o URL de película y episodio. Activo por defecto; Embed69 y los hosts (StreamWish, FileMoon, FileLions, VidHide, Vidmoly, StreamLare…) se resuelven a directo, sin entregar embeds.', formats: ['HLS', 'MP4', 'MKV', 'WEBM', 'M4V'], example: 'flixlatam:tt0137523' },
    { id: 'pelisjuanita', name: 'PelisJuanita', initials: 'PJ', color: 'violet', status: 'conditional', label: 'Condicional', description: 'pelisjuanita.org: IDs, slug o URL y episodios exactos. Activación opt-in; sólo HLS/MP4 directos, sin VideoApp ni embeds.', formats: ['HLS', 'MP4'], example: 'pelisjuanita:tt0137523' },
    { id: 'pelispedia', name: 'PelisPedia', initials: 'PP', color: 'orange', status: 'active', label: 'Activo', description: 'pelispedia.is y .mov: IDs, slug, URL, episodios y hash. Activo por defecto; Trembed/Embed69 y los hosts (MixDrop, OkRu, StreamHub, Vidoza, LuluStream…) se resuelven a directo, sin wrappers.', formats: ['HLS', 'MP4', 'MKV', 'WEBM', 'M4V'], example: 'pelispedia:tt0133093' },
    { id: 'bikiniflix', name: 'Bikiniflix', initials: 'BI', color: 'rose', status: 'active', label: 'Activo', description: 'HLS adaptativo por título, año e IMDb desde su API de media (media.bikiniflix.xyz), con subtítulos del sitio.', formats: ['HLS'], example: 'tt15239678' },
    { id: 'pelisplushd', name: 'PelisPlusHD', initials: 'PPH', color: 'sky', status: 'active', label: 'Activo', description: 'Clon de PelisPlus: buscador propio, ficha con reproductor en base64 y HLS del CDN de nupload con Referer.', formats: ['HLS'], example: 'tt0133093' },
    { id: 'repelis24', name: 'RePelis24', initials: 'RP24', color: 'indigo', status: 'active', label: 'Activo', description: 'WordPress DooPlay: búsqueda REST, reproductores por admin-ajax y HLS de nupload con Referer.', formats: ['HLS'], example: 'tt0133093' },
    { id: 'moviemaster', name: 'MovieMaster', initials: 'MM', color: 'pink', status: 'active', label: 'Activo', description: 'CMS español por TMDB: buscador propio, pase de reproductor y API de servidores; HLS directo o por su proxy.', formats: ['HLS'], example: 'tt0137523' },
    { id: 'hdplay4u', name: 'HDPlay4u', initials: 'HP4', color: 'teal', status: 'active', label: 'Activo', description: 'Catálogo por IMDb con audio inglés, hindi, tamil, telugu y malayalam: HLS de su CDN con Referer del sitio.', formats: ['HLS'], example: 'tt38686316' },
    { id: 'vestroiakr', name: 'Vestroia', initials: 'VK', color: 'rose', status: 'conditional', label: 'Condicional', description: 'Blog polaco de Blogspot: feed con el HTML del post y reproductores Byse/FileMoon. Se activa con STREAM_PROVIDERS.', formats: ['HLS', 'MP4'], example: 'vestroiakr:kevin-sam-w-domu-1990' },
    { id: 'bajeczki24', name: 'Bajeczki24', initials: 'B24', color: 'pink', status: 'conditional', label: 'Condicional', description: 'Catálogo polaco por slug o URL de ficha; reproductor Byse. Se activa con STREAM_PROVIDERS.', formats: ['HLS', 'MP4'], example: 'bajeczki24:kevin-sam-w-domu' },
    { id: 'archiveorg', name: 'Archive.org', initials: 'IA', color: 'orange', status: 'conditional', label: 'Condicional', description: 'Catálogo polaco de Archive.org con licencia declarada: IDs propios o título/año exacto. Opt-in; solo MP4/MKV directos.', formats: ['MP4', 'MKV'], example: 'archiveorg:polski-film-pan-tadeusz-1928' },
    { id: 'cdapl', name: 'CDA.pl', initials: 'CDA', color: 'rose', status: 'conditional', label: 'Condicional', description: 'Catálogo polaco: `cdapl:<id>` o URL de cda.pl resuelve el vídeo; con IMDb/TMDb de película busca por título (las series, por id del episodio). Player propio, sin embeds.', formats: ['HLS', 'MP4'], example: 'cdapl:5749950c' },
    { id: 'maxvod', name: 'MaxVOD', initials: 'MV', color: 'violet', status: 'disabled', label: 'No activo', description: 'Su reproducción exige cuenta («Dostęp tylko dla zalogowanych»): no se verificaron medios públicos.', formats: ['Sin medios'], example: '' },
    { id: 'ghostflix', name: 'Ghostflix', initials: 'G', color: 'pink', status: 'disabled', label: 'No activo', description: 'No se verificaron medios compatibles.', formats: ['Sin medios'], example: '' },
    { id: 'youplex', name: 'Youplex', initials: 'Y', color: 'orange', status: 'disabled', label: 'No activo', description: 'No se verificaron medios compatibles.', formats: ['Sin medios'], example: '' },
  ];

  function toast(message, error = false) {
    const item = el('div', `toast${error ? ' error' : ''}`);
    item.append(icon(error ? 'info' : 'check'), el('span', '', message));
    $('toast-region').append(item);
    setTimeout(() => { item.classList.add('out'); setTimeout(() => item.remove(), 230); }, 3100);
  }

  // Idioma de proveedores (sustituye al selector uno a uno): el enlace
  // personal solo lleva el código de idioma; la lista de proveedores de cada
  // idioma la resuelve el servidor (GET /api/provider-languages) y se muestra
  // únicamente aquí, en la web.
  const PROVIDER_LANGUAGE_CODES = ['es', 'en', 'pl', 'hi'];
  const PROVIDER_LANGUAGE_NAMES = { es: 'Latino (español)', en: 'Inglés', pl: 'Polaco', hi: 'Cine indio' };
  let providerLanguage = 'auto';
  let providerLanguageCatalog = null;
  // El desplegable es la fuente de verdad; el estado replica su valor para
  // pintar la sección Proveedores sin volver a leer el DOM.
  function providerLanguageChoice() {
    const value = $('cfg-provider-language')?.value || providerLanguage;
    return PROVIDER_LANGUAGE_CODES.includes(value) ? value : 'auto';
  }
  async function loadProviderLanguageCatalog() {
    if (providerLanguageCatalog) return providerLanguageCatalog;
    try {
      const response = await fetch('/api/provider-languages');
      if (response.ok) {
        const data = await response.json();
        if (data && data.languages && typeof data.languages === 'object') providerLanguageCatalog = data.languages;
      }
    } catch { /* sin catálogo: la nota se queda oculta */ }
    return providerLanguageCatalog;
  }
  function providerLanguageIds(code) {
    const list = providerLanguageCatalog && providerLanguageCatalog[code];
    return Array.isArray(list) ? list : [];
  }
  const providerName = (id) => (providers.find((item) => item.id === id) || {}).name || id;
  // Nota de la sección Proveedores: con un idioma elegido dice qué fuentes
  // entran (el enlace personal solo guarda el idioma, no la lista).
  function providerLanguageSummary(code) {
    if (!code || code === 'auto') return t('providerLangAllNote');
    // Sin catálogo cargado todavía no se inventa la lista: la nota espera.
    if (!providerLanguageCatalog) return '';
    const ids = providerLanguageIds(code).filter((id) => providers.some((item) => item.id === id && item.status !== 'disabled'));
    const names = ids.map(providerName).join(', ');
    const label = t(`cfgProvLang${code[0].toUpperCase()}${code.slice(1)}`) || PROVIDER_LANGUAGE_NAMES[code] || code;
    return names
      ? t('providerLangNote', { lang: label, n: ids.length, names })
      : t('cfgProviderLangNote');
  }
  function renderProviderLanguageNote() {
    const node = $('provider-language-note');
    if (!node) return;
    const text = providerLanguageSummary(providerLanguageChoice());
    node.textContent = text;
    node.hidden = !text;
  }
  const selectableProviders = () => providers.filter((provider) => provider.status !== 'disabled').map((provider) => provider.id);

  function applySettings() {
    document.documentElement.dataset.theme = settings.light ? 'light' : 'dark';
    document.body.classList.toggle('compact', Boolean(settings.compact));
    document.body.classList.toggle('no-motion', !settings.motion);
    $('setting-light').checked = Boolean(settings.light);
    $('setting-compact').checked = Boolean(settings.compact);
    $('setting-motion').checked = Boolean(settings.motion);
    $('setting-disabled').checked = Boolean(settings.disabled);
    $('theme-toggle').replaceChildren(icon(settings.light ? 'moon' : 'sun'));
    $('theme-toggle').setAttribute('aria-label', settings.light ? t('themeDark') : t('themeLight'));
    $('theme-toggle').setAttribute('title', settings.light ? t('themeDark') : t('themeLight'));
    document.querySelector('meta[name="theme-color"]').content = settings.light ? '#faf7f2' : '#0c0a09';
    save('settings', settings);
  }

  function setTheme() { settings.light = !settings.light; applySettings(); }

  function button(text, className, iconName) {
    const node = el('button', className, text);
    node.type = 'button';
    if (iconName) node.prepend(icon(iconName));
    return node;
  }

  function activeTab(selector, value, field) {
    all(selector).forEach((node) => {
      const active = node.dataset[field] === value;
      node.classList.toggle('active', active);
      node.setAttribute('aria-selected', String(active));
    });
  }

  function scrollToSection(id) {
    const node = $(id);
    if (node) node.scrollIntoView({ behavior: settings.motion ? 'smooth' : 'auto', block: 'start' });
  }

  function renderTitles() {
    const query = normalize(state.titleQuery);
    const visible = titles.filter((title) => (state.titleFilter === 'all' || state.titleFilter === 'favorites' && favorites.has(title.id) || title.type === state.titleFilter)
      && (state.genre === 'all' || title.genre === state.genre)
      && (!query || normalize(`${title.title} ${title.search} ${title.imdb} ${title.tmdb} ${title.genre}`).includes(query)));
    const grid = $('title-grid'); grid.replaceChildren();
    $('titles-empty').hidden = visible.length !== 0;
    $('favorite-count').textContent = String(favorites.size);
    $('show-all').replaceChildren(document.createTextNode(`${t(state.showAll ? 'showLess' : 'showAll')} `), icon('arrow'));
    $('show-all').hidden = visible.length <= 4 && !state.showAll;
    for (const title of state.showAll ? visible : visible.slice(0, 4)) {
      const card = el('article', 'title-card');
      const image = el('img'); image.src = `/assets/${title.image}.jpg`; image.alt = title.title; image.loading = 'lazy'; image.decoding = 'async'; image.style.objectPosition = title.position;
      card.append(image);
      const top = el('div', 'title-card-top');
      const favorite = button('', `favorite-button${favorites.has(title.id) ? ' saved' : ''}`, 'heart');
      favorite.setAttribute('aria-label', t(favorites.has(title.id) ? 'favRemoveAria' : 'favAddAria', { title: title.title }));
      favorite.setAttribute('aria-pressed', String(favorites.has(title.id)));
      favorite.title = favorites.has(title.id) ? t('favRemove') : t('favAdd');
      favorite.addEventListener('click', () => {
        if (favorites.has(title.id)) favorites.delete(title.id); else favorites.add(title.id);
        save('favorites', [...favorites]); renderTitles();
        toast(t(favorites.has(title.id) ? 'addedFav' : 'removedFav'));
      });
      top.append(el('span', 'title-type', t(title.type === 'series' ? 'badgeSeries' : 'badgeMovie')), favorite);
      const body = el('div', 'title-card-body'); body.append(el('h3', '', title.title), el('p', '', `${t(GENRE_KEY[title.genre] || 'genreDrama')} · ${title.year}`));
      const actions = el('div', 'title-card-actions');
      const test = button(t('testStreamsBtn'), 'button button-primary', 'play');
      test.addEventListener('click', () => loadTitle(title));
      const details = button(t('viewIdBtn'), 'button button-secondary', 'info');
      details.addEventListener('click', () => toast(`IMDb: ${title.imdb} · TMDb: ${title.tmdb}`));
      actions.append(test, details); body.append(actions); card.append(top, body); grid.append(card);
    }
  }

  function renderProviders() {
    const visible = providers.filter((provider) => (settings.disabled || provider.status !== 'disabled' || state.providerFilter === 'disabled') && (state.providerFilter === 'all' || provider.status === state.providerFilter));
    const grid = $('provider-grid'); grid.replaceChildren();
    // Los tres números salen del propio catálogo: el HTML llevaba «31
    // activos · 1 condicional» escrito a mano y el resumen contaba 2 no
    // activos aunque hay 3.
    const countBy = (status) => providers.filter((provider) => provider.status === status).length;
    const count = countBy('active');
    const summary = [t('providersActiveN', { n: count }), t('providersConditionalN', { n: countBy('conditional') })];
    if (settings.disabled || state.providerFilter === 'disabled') summary.push(t('providersInactiveN', { n: countBy('disabled') }));
    $('provider-summary').textContent = summary.join(' · ');
    renderProviderLanguageNote();
    $('provider-toggle').replaceChildren(document.createTextNode(`${t(settings.disabled ? 'hideInactive' : 'showInactive')} `), icon('arrow'));
    const statCount = $('stat-providers-count'); if (statCount) statCount.textContent = String(count);
    const navCount = $('nav-providers-count'); if (navCount) navCount.textContent = String(count);
    const languageProviders = providerLanguageIds(providerLanguageChoice());
    for (const provider of visible) {
      const card = el('article', 'provider-card'); card.id = `provider-${provider.id}`;
      if (languageProviders.includes(provider.id)) card.classList.add('in-language');
      const top = el('div', 'provider-top');
      const copy = el('div'); copy.append(el('h3', '', provider.name), el('small', '', provider.id === '4movie' ? 'IMDb / TMDb' : provider.id === 'uniquestream' ? t('provAnimeNote') : provider.status === 'disabled' ? t('provReference') : t('provIntegration')));
      top.append(el('span', `provider-logo ${provider.color}`, provider.initials), copy, el('span', `provider-status ${provider.status}`, t(`status${provider.status[0].toUpperCase()}${provider.status.slice(1)}`)));
      const bottom = el('div', 'provider-bottom'); const tags = el('div', 'format-tags');
      provider.formats.forEach((format) => tags.append(el('span', 'format-tag', format)));
      const actions = el('div', 'provider-actions');
      if (provider.example) {
        const test = button('', 'icon-button', 'terminal'); test.title = t('testProvider', { name: provider.name }); test.setAttribute('aria-label', t('testProvider', { name: provider.name }));
        test.addEventListener('click', () => { loadExample(provider.example, provider.id === 'uniquestream' ? 'series' : 'movie', provider.id); }); actions.append(test);
      }
      const info = button('', 'icon-button', 'info'); info.title = t('infoProvider', { name: provider.name }); info.setAttribute('aria-label', t('infoProvider', { name: provider.name }));
      info.addEventListener('click', () => toast(providerText(provider))); actions.append(info);
      bottom.append(tags, actions); card.append(top, el('p', '', providerText(provider)), bottom); grid.append(card);
    }
  }

  function providerFrom(raw) {
    const value = String(raw || '').trim().toLowerCase();
    // URL primero: «https:» también casa el patrón de alias y antes cualquier
    // enlace se quedaba sin fuente detectada (un host nuevo no estaba en la lista,
    // así que su botón de prueba siempre fallaba con «fuente no coinciden»).
    if (/^https?:\/\//i.test(value) || /^(?:www3?\.)?(?:4movie\.in|cinemaos\.live|svstream\.cc|cyneva\.space|anime\.uniquestream\.net|movy\.(?:sc|sx)|cinesrc\.st|1flow\.st|movieboxonline\.net|netnaija\.film|m2box\.org|officialmoviebox\.com|7movies\.(?:mn|la|fyi)|cuevana3[a-z]\.pro|pelisjuanita\.org|pelispedia\.(?:is|mov)|cinejoy\.pk|kaizoku\.site|kimeraweb\.com|framextv\.app|mapple\.fun|moanatv\.live|vidsrc(?:me)?\.(?:ru|to|pm|su|io|me)|vid-src\.top|poseidonhd2\.co|lamovie\.org|pelispanda\.org|entrepeliculasyseries\.nz|megadede\.mobi|embed69\.org|cinecalidad\.(?:org|am)|pelis182\.net|hackstore\.mx|vimeus\.net|hdplay4u\.(?:tv|net)|(?:demo\.)?moviemaster\.lat|pelisplushd\d*\.(?:ws|bz|la)|repelis24\.(?:pm|tf|ing|li|de)|vestroiakr\.blogspot\.com|bajeczki24\.pl|netmirror\.(?:ltd|film)|cine24h\.(?:online|net))(?:[/?#]|$)/i.test(value) || /^(?:[a-z0-9-]+\.)?(?:gnulahd|gnula)\.nu(?:[/?#]|$)/i.test(value)) {
      try {
        const host = new URL(value.startsWith('http') ? value : `https://${value}`).hostname.replace(/^www\./, '');
        if (host === '4movie.in') return '4movie'; if (host === 'cinemaos.live') return 'cinemaos'; if (host === 'svstream.cc') return 'svstream'; if (host === 'cyneva.space') return 'cyneva';
        if (host === 'anime.uniquestream.net') return 'uniquestream'; if (host === 'gnulahd.nu' || host.endsWith('.gnulahd.nu') || host === 'gnula.nu' || host.endsWith('.gnula.nu')) return 'gnulahd';
        if (host === 'movy.sc' || host === 'movy.sx') return 'movy'; if (host === 'cinesrc.st') return 'cinesrc';
        if (host === '1flow.st') return 'oneflow';
        if (host === 'movieboxonline.net') return 'moviebox';
        if (host === 'netnaija.film' || host.endsWith('.netnaija.film')) return 'netnaija';
        if (host === 'm2box.org' || host.endsWith('.m2box.org')) return 'm2box';
        if (host === 'officialmoviebox.com' || host.endsWith('.officialmoviebox.com')) return 'officialmoviebox';
        if (host === '7movies.mn' || host === '7movies.la' || host === '7movies.fyi') return 'sevenmovies';
        if (/^cuevana3[a-z]\.pro$/.test(host) || host.endsWith('.cuevana3.pro')) return 'cuevana';
        if (host === 'pelisjuanita.org' || host.endsWith('.pelisjuanita.org')) return 'pelisjuanita';
        if (host === 'pelispedia.is' || host === 'pelispedia.mov' || host.endsWith('.pelispedia.is') || host.endsWith('.pelispedia.mov')) return 'pelispedia';
        if (host === 'cuevana3.is' || host.endsWith('.cuevana3.is')) return 'cuevana';
        if (host === 'poseidonhd2.co' || host.endsWith('.poseidonhd2.co')) return 'poseidonhd';
        if (host === 'lamovie.org' || host.endsWith('.lamovie.org')) return 'lamovie';
        if (host === 'pelispanda.org' || host.endsWith('.pelispanda.org')) return 'pelispanda';
        if (/^(?:www\.)?hdplay4u\.(?:tv|net)$/.test(host)) return 'hdplay4u';
        if (/^(?:demo\.)?moviemaster\.lat$/.test(host)) return 'moviemaster';
        if (/^pelisplushd\d*\.(?:ws|bz|la)$/.test(host)) return 'pelisplushd';
        if (/^repelis24\.(?:pm|tf|ing|li|de)$/.test(host)) return 'repelis24';
        if (host === 'entrepeliculasyseries.nz' || host.endsWith('.entrepeliculasyseries.nz')) return 'entrepeliculas';
        if (host === 'megadede.mobi' || host.endsWith('.megadede.mobi')) return 'megadede';
        if (host === 'cinecalidad.org' || host.endsWith('.cinecalidad.org') || host === 'cinecalidad.am' || host.endsWith('.cinecalidad.am')) return 'cinecalidad';
        if (host === 'pelis182.net' || host.endsWith('.pelis182.net')) return 'pelis182';
        if (host === 'hackstore.mx' || host.endsWith('.hackstore.mx')) return 'hackstore';
        if (host === 'vimeus.net' || host.endsWith('.vimeus.net')) return 'vimeus';
        if (host === 'vestroiakr.blogspot.com' || host.endsWith('.vestroiakr.blogspot.com')) return 'vestroiakr';
        if (host === 'bajeczki24.pl' || host.endsWith('.bajeczki24.pl')) return 'bajeczki24';
        if (host === 'cinejoy.pk' || host.endsWith('.cinejoy.pk')) return 'cinejoy';
        if (host === 'kaizoku.site' || host.endsWith('.kaizoku.site')) return 'kaizoku';
        if (host === 'kimeraweb.com' || host.endsWith('.kimeraweb.com')) return 'kimera';
        if (host === 'framextv.app' || host.endsWith('.framextv.app')) return 'framextv';
        if (host === 'mapple.fun' || host.endsWith('.mapple.fun')) return 'mapple';
        if (host === 'moanatv.live' || host.endsWith('.moanatv.live')) return 'moanatv';
        if (/^vidsrc(?:me)?\./.test(host) || host === 'vid-src.top') return 'vidsrc';
      } catch { /* invalid URL */ }
      return '';
    }
    const alias = value.match(/^([a-z0-9][a-z0-9-]*):/);
    if (alias) {
      const aliases = { tmdb: '4movie', '1flow': 'oneflow', '7movies': 'sevenmovies', uniquestreamanime: 'uniquestream', animeuniquestream: 'uniquestream' };
      if (aliases[alias[1]]) return aliases[alias[1]];
      return providers.some((provider) => provider.id === alias[1]) ? alias[1] : '';
    }
    return '';
  }

  function episodeFields() { $('episode-row').hidden = $('resolver-type').value !== 'series'; }

  function syncInput() {
    const raw = $('resolver-id').value.trim();
    const provider = providerFrom(raw);
    // Solo un alias o URL explícito fija la fuente. Un tt… ya no sobrescribe
    // lo elegido al teclear: formatTarget avisa si la fuente elegida no
    // acepta IMDb, en vez de cambiarla en silencio a 4movie.
    if (provider) $('resolver-provider').value = ['ghostflix', 'youplex'].includes(provider) ? 'auto' : provider;
    let episode = raw.match(/^(?:tt\d+|(?:4movie|tmdb|cinemaos|svstream|cyneva|movy|cinesrc|1flow|oneflow|):(?:movie:|tv:|series:|show:|tmdb:)?\d+|(?:vestroiakr|bajeczki24|cdapl|cuevana|pelisjuanita|pelispedia|netnaija|m2box|officialmoviebox|fanpelis|flixlatam):[^:]+|uniquestream:series:[^:]+):(\d+):(\d+)$/i) || raw.match(/-(\d+)x(\d+)(?:\/)?$/i);
    if (!episode && /^https?:/i.test(raw)) {
      try {
        const url = new URL(raw);
        episode = url.pathname.match(/\/(?:season-)?(\d+)\/(?:episode-)?(\d+)\/?$/i)
          || url.pathname.match(/season-(\d+).*?episode-(\d+)/i)
          || url.pathname.match(/\/(\d+)x(\d+)\/?$/i)
          || url.hash.match(/^#s(\d+)-e(\d+)$/i);
        if (!episode) { const season = url.searchParams.get('season') || url.searchParams.get('s'); const ep = url.searchParams.get('episode') || url.searchParams.get('e'); if (season !== null && ep !== null) episode = [null, season, ep]; }
      } catch { /* invalid URL */ }
    }
    if (episode) { $('resolver-type').value = 'series'; $('resolver-season').value = episode[1]; $('resolver-episode').value = episode[2]; }
    else if (/^uniquestream:series:/i.test(raw) || /\/(?:tv|series|drama|anime)\//i.test(raw) || /^\w+:(?:tv|series|show):/i.test(raw)) $('resolver-type').value = 'series';
    episodeFields();
  }

  function loadExample(raw, type = 'movie', providerId = '') {
    $('resolver-id').value = raw; $('resolver-type').value = type; $('resolver-provider').value = 'auto'; syncInput();
    if (providerId) $('resolver-provider').value = providerId;
    scrollToSection('resolver'); $('resolver-id').focus({ preventScroll: true });
  }

  function loadTitle(title, focus = true) {
    loadExample(title.type === 'series' ? `4movie:${title.tmdb}:1:1` : `4movie:${title.tmdb}`, title.type, '4movie');
    if (!focus) return;
    $('resolver-form').requestSubmit();
  }

  // Prefijo con el que el servidor entiende un TMDb numérico según la fuente
  // elegida. Ojo: «oneflow:550» no lo parsea nadie (1Flow va con «1flow:») y
  // «sevenmovies:550» tampoco es alias propio (va por «tmdb:»); MP4Hydra,
  // MovieBox y DramaHQ buscan por título y necesitan un tt… o slug/URL propios.
  const NUMERIC_PREFIX = {
    auto: '4movie:', '4movie': '4movie:', cinemaos: 'cinemaos:', svstream: 'svstream:', cyneva: 'cyneva:',
    movy: 'movy:', cinesrc: 'cinesrc:', oneflow: '1flow:', sevenmovies: 'tmdb:', vidsrc: 'vidsrc:', cuevana: 'tmdb:', pelisjuanita: 'pelisjuanita:', pelispedia: 'pelispedia:', poseidonhd: 'poseidonhd:', lamovie: 'tmdb:', pelispanda: 'tmdb:', hdplay4u: 'tmdb:', moviemaster: 'tmdb:', pelisplushd: 'tmdb:', repelis24: 'tmdb:', entrepeliculas: 'tmdb:', megadede: 'tmdb:', cinecalidad: 'tmdb:', pelis182: 'tmdb:', hackstore: 'tmdb:', vimeus: 'tmdb:', cinejoy: 'cinejoy:', kaizoku: 'kaizoku:', kimera: 'kimera:', framextv: 'framextv:', mapple: 'mapple:', vestroiakr: 'vestroiakr:', bajeczki24: 'bajeczki24:', cdapl: 'cdapl:',
  };
  const TMDB_SOURCES = Object.keys(NUMERIC_PREFIX);

  function numericTarget(provider, digits) {
    if (provider === 'uniquestream') throw new Error(t('errUniqTmdb'));
    if (provider === 'gnulahd') throw new Error(t('errGnuTmdb'));
    if (provider === 'moviebox') throw new Error(t('errMovieboxImdb'));
    if (['netnaija', 'm2box', 'officialmoviebox'].includes(provider)) throw new Error(t('errH5Imdb'));
    return `${NUMERIC_PREFIX[provider] || '4movie:'}${digits}`;
  }

  function formatTarget() {
    let raw = $('resolver-id').value.trim();
    const type = $('resolver-type').value;
    const provider = $('resolver-provider').value;
    if (!raw) throw new Error(t('errNoId'));
    const known = providerFrom(raw);
    // Dominio sin esquema («4movie.in/movie/278») → URL completa.
    if (known && !/^https?:\/\//i.test(raw) && /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]|$)/i.test(raw)) raw = `https://${raw}`;
    if (/^https?:\/\//i.test(raw)) {
      let url;
      try { url = new URL(raw); } catch { throw new Error(t('errInvalidLink')); }
      // Episodio por query sólo donde el parser lo lee. Los tres adaptadores
      // nuevos también aceptan season/episode en la URL de una ficha.
      const queryEpisode = ['4movie', 'cinemaos', 'svstream', 'cyneva', 'sevenmovies', 'movy', 'cinesrc', 'oneflow'].includes(known);
      const ownEpisode = ['cuevana', 'pelisjuanita', 'pelispedia', 'netnaija', 'm2box', 'officialmoviebox'].includes(known);
      const pathEpisode = /\/\d+\/\d+\/?$|\/\d+x\d+\/?$|temporada[-_\/ ]+\d+/i.test(url.pathname);
      const ownHashEpisode = ownEpisode && /^#s\d+-e\d+$/i.test(url.hash);
      if (type === 'series' && (queryEpisode || ownEpisode) && !pathEpisode && !ownHashEpisode && !url.searchParams.has('season') && !url.searchParams.has('s')) {
        url.searchParams.set('season', $('resolver-season').value);
        url.searchParams.set('episode', $('resolver-episode').value);
      }
      return { raw: url.href, type };
    }
    // Alias en mayúsculas («TMDB:278»): se normaliza el prefijo para comparar
    // con la fuente elegida (el servidor también lo hace al resolver).
    const aliasParts = raw.match(/^([A-Za-z0-9][A-Za-z0-9-]*):([\s\S]*)$/);
    if (aliasParts) raw = `${aliasParts[1].toLowerCase()}:${aliasParts[2]}`;
    if (/^(?:4movie|tmdb|cinemaos|svstream|cyneva|movy|cinesrc|1flow|oneflow|sevenmovies|7movies|moviebox|netnaija|m2box|officialmoviebox|cuevana|pelisjuanita|pelispedia|vidsrc|cinejoy|kaizoku|kimera|framextv|mapple|poseidonhd|lamovie|pelispanda|hdplay4u|moviemaster|pelisplushd|repelis24|entrepeliculas|megadede|cinecalidad|pelis182|hackstore|vimeus|vestroiakr|bajeczki24):movie:/i.test(raw) && type === 'series') throw new Error(t('errIdIsMovie'));
    if (/^(?:4movie|tmdb|cinemaos|svstream|cyneva|movy|cinesrc|1flow|oneflow|sevenmovies|7movies|moviebox|netnaija|m2box|officialmoviebox|cuevana|pelisjuanita|pelispedia|vidsrc|cinejoy|kaizoku|kimera|framextv|mapple|poseidonhd|lamovie|pelispanda|hdplay4u|moviemaster|pelisplushd|repelis24|entrepeliculas|megadede|cinecalidad|pelis182|hackstore|vimeus|vestroiakr|bajeczki24):(?:tv|series|show):/i.test(raw) && type === 'movie') throw new Error(t('errIdIsSeries'));
    // IMDb suelto (con o sin episodio): el servidor lo lleva a 4movie y al
    // fan-out (Cinemeta cubre TungTube, MovieBox, MP4Hydra, DramaHQ…).
    if (/^tt\d{6,12}(?::\d+:\d+)?$/i.test(raw)) {
      // CinemaOS, SvStream y Cyneva ya aceptan IMDb: lo convierten a TMDb con
      // Cinemeta en el servidor (antes exigían el número a mano).
      if (provider === 'gnulahd') throw new Error(t('errGnuImdb'));
      if (provider === 'uniquestream') throw new Error(t('errUniqOwn'));
    }
    // Alias explícito de otra fuente numérica → se conserva el número TMDb
    // (y el episodio si venía) con el prefijo que acepta la fuente elegida.
    if (known && known !== provider && provider !== 'auto') {
      const numeric = raw.match(/^(?:4movie|tmdb|cinemaos|svstream|cyneva|movy|cinesrc|1flow|oneflow|sevenmovies|7movies|moviebox|netnaija|m2box|officialmoviebox|cuevana|pelisjuanita|pelispedia|vidsrc|cinejoy|kaizoku|kimera|framextv|mapple|poseidonhd|lamovie|pelispanda|hdplay4u|moviemaster|pelisplushd|repelis24|entrepeliculas|megadede|cinecalidad|pelis182|hackstore|vimeus|vestroiakr|bajeczki24|vidfast|candlestream|hdhub4u|4khdhub):(?:(?:movie|tv|series|show|tmdb):)?(\d{1,12})((?::\d+:\d+)?)$/i);
      if (numeric && TMDB_SOURCES.includes(provider)) raw = `${numericTarget(provider, numeric[1])}${numeric[2]}`;
      else if (numeric) raw = numericTarget(provider, numeric[1]); // lanza el aviso claro de esa fuente
      else throw new Error(t('errMismatch'));
    }
    if (/^\d{1,12}$/.test(raw)) {
      raw = numericTarget(provider, raw);
    } else if (!raw.includes(':') && !/^tt\d{6,12}(?::\d+:\d+)?$/i.test(raw)) {
      // Slug suelto: GnulaHD por defecto en el servidor; MP4Hydra y
      // UniqueStream tienen alias propio para el slug.
      if (provider === 'gnulahd') raw = `gnulahd:${raw}`;
      else if (provider === 'uniquestream') raw = `uniquestream:${type === 'series' ? 'series:' : 'movie:'}${raw}`;
      else if (provider !== 'auto') throw new Error(t('errSlugOnly'));
    }
    if (type === 'series') {
      const season = Number($('resolver-season').value); const episode = Number($('resolver-episode').value);
      if (!Number.isInteger(season) || season < 0 || season > 999999 || !Number.isInteger(episode) || episode < 1 || episode > 999999) throw new Error(t('errSeasonEpisode'));
      if (/^uniquestream:(?:watch|episode|movie):/i.test(raw)) throw new Error(t('errUniqEpisode'));
      if (/^uniquestream:series:[^:]+$/i.test(raw)) raw += `:${season}:${episode}`;
      else if (/^(?:tt\d{6,12}|[a-z0-9][a-z0-9-]*:(?:(?:movie|tv|series|show|tmdb):)?(?:\d{1,12}|tt\d{6,12}))$/i.test(raw) && !/:\d+:\d+$/.test(raw)) raw += `:${season}:${episode}`;
      else if (/^(?:cuevana|pelisjuanita|pelispedia|netnaija|m2box|officialmoviebox|fanpelis|flixlatam):[^:]+$/i.test(raw) && !/:\d+:\d+$/.test(raw)) raw += `:${season}:${episode}`;
      else if (/^gnulahd:(.+)$/i.test(raw) && !/-\d+x\d+$/i.test(raw)) raw += `-${season}x${episode}`;
      else if (!raw.includes(':') && !/-\d+x\d+$/i.test(raw)) raw += `-${season}x${episode}`;
    }
    return { raw, type };
  }

  function emptyResult(title, description, symbol = 'terminal') {
    const box = el('div', 'result-empty'); const badge = el('span', 'result-empty-icon'); badge.append(icon(symbol));
    box.append(badge, el('h3', '', title), el('p', '', description), el('span', 'result-empty-note', t('noIframesNote')));
    return box;
  }

  function resetResult() { $('resolver-results').replaceChildren(emptyResult(t('resultEmptyTitle'), t('resultEmptyDesc'))); }

  function setBusy(busy) {
    const submit = $('resolve-button'); submit.disabled = busy; submit.replaceChildren(busy ? el('span', 'spinner') : icon('bolt'), el('span', '', busy ? t('resolving') : t('resolveBtn'))); $('cancel-resolve').hidden = !busy;
  }

  function renderHistory() {
    const list = $('activity-list'); list.replaceChildren();
    if (!history.length) {
      const empty = el('div', 'activity-empty'); const copy = el('div'); copy.append(el('strong', '', t('activityEmptyTitle')), el('p', '', t('activityEmptyText'))); empty.append(icon('clock'), copy); list.append(empty); return;
    }
    for (const row of history) {
      const item = el('div', 'activity-row'); const badge = el('span', 'activity-icon'); badge.append(icon(row.count ? 'play' : 'terminal'));
      const copy = el('div'); copy.append(el('strong', '', row.id), el('small', '', `${row.type === 'series' ? t('typeSeries') : t('typeMovie')} · ${row.count ? t(row.count === 1 ? 'streamsCountOne' : 'streamsCountMany', { n: row.count }) : t('noStreamsWord')}`));
      const time = el('span', 'activity-time', Number.isFinite(row.at) ? new Date(row.at).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) : '');
      const retry = button(t('retryBtn'), 'text-button', 'refresh'); retry.addEventListener('click', () => { loadExample(row.id, row.type); $('resolver-form').requestSubmit(); });
      item.append(badge, copy, time, retry); list.append(item);
    }
  }

  function remember(target, count) {
    history = [{ ...target, count, at: Date.now() }, ...history.filter((row) => row.id !== target.raw || row.type !== target.type)].slice(0, 15);
    save('history', history); renderHistory();
  }

  function quality(stream) {
    const value = String(stream.name || ''); const match = value.match(/\b(2160|1440|1080|720|576|540|480|360|240)p?\b|\b(4k|uhd|fhd|hd|sd)\b/i);
    if (!match) return '';
    if (match[1]) return match[1] === '2160' ? '4K' : `${match[1]}p`;
    return ({ '4k': '4K', uhd: '4K', fhd: '1080p', hd: '720p', sd: '480p' })[match[2].toLowerCase()] || '';
  }

  // Peso del stream en la web: el tamaño exacto que publica el add-on
  // (behaviorHints.videoSize) o el que ya viene etiquetado en el nombre
  // («1.4 GB», «≈2.5 GB/h»). Sin dato no se inventa nada.
  function formatSize(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = value; let index = 0;
    while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
    const decimals = size >= 100 ? 0 : 1;
    return `${size.toFixed(decimals).replace(/\.0+$/, '')} ${units[index]}`;
  }

  function weightLabel(stream) {
    const hints = stream?.behaviorHints || {};
    const bytes = Number(hints.videoSize) || Number(stream?.videoSize) || 0;
    if (bytes > 0) return formatSize(bytes);
    const text = `${stream?.name || ''} · ${stream?.title || ''}`;
    const match = text.match(/(\d+(?:[.,]\d+)?)\s*(TB|GB|MB|KB)(?:\s*\/\s*h)?/i);
    if (!match) return '';
    const amount = match[1].replace(',', '.');
    return `${amount} ${match[2].toUpperCase()}${/\/\s*h/i.test(match[0]) ? '/h' : ''}`;
  }

  function streamHref(stream) {
    const href = stream && (stream.url || stream.externalUrl);
    return typeof href === 'string' && /^https?:\/\//i.test(href) ? href : '';
  }

  function streamFormat(stream) {
    const href = streamHref(stream);
    const ext = href.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i);
    if (ext) {
      const formats = { m3u8: 'HLS', m3u: 'HLS', mpd: 'DASH', mp4: 'MP4', m4v: 'MP4', mkv: 'MKV', webm: 'WebM', mov: 'MOV', avi: 'AVI' };
      if (formats[ext[1].toLowerCase()]) return formats[ext[1].toLowerCase()];
    }
    // El formato puede venir en el nombre o en la descripción (con el halo,
    // el nombre prioriza calidad y peso).
    const match = `${stream?.name || ''} ${stream?.title || ''}`.match(/\b(HLS|DASH|MP4|MKV|WebM)\b/i);
    return match ? match[1].replace(/webm/i, 'WebM').toUpperCase().replace('WEBM', 'WebM') : '';
  }

  function needsNativeHeaders(stream) {
    const headers = stream?.behaviorHints?.proxyHeaders?.request;
    if (!headers || typeof headers !== 'object') return false;
    return Object.keys(headers).some((name) => !/^(?:user-agent|accept)$/i.test(name));
  }

  function playableInWeb(stream) {
    if (!stream || !stream.url) return false;
    return !['MKV', 'AVI', 'DASH'].includes(streamFormat(stream));
  }

  let activeHls = null;
  let playerSeq = 0;
  let hlsLoadPromise = null;

  // hls.js (cientos de KB) se precarga con prioridad mínima (prefetch) pero
  // solo se ejecuta para el primer HLS que el navegador no sabe leer de
  // forma nativa: la carga inicial no paga su análisis ni su ejecución. Si
  // la descarga falla no se cachea el fallo; el siguiente play lo reintenta.
  function loadHlsLibrary() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (!hlsLoadPromise) {
      hlsLoadPromise = new Promise((resolvePromise) => {
        const script = document.createElement('script');
        script.src = '/vendor/hls.min.js';
        script.onload = () => resolvePromise(window.Hls || null);
        script.onerror = () => resolvePromise(null);
        document.head.append(script);
      }).then((lib) => { if (!lib) hlsLoadPromise = null; return lib; });
    }
    return hlsLoadPromise;
  }

  function closePlayer() {
    playerSeq += 1;
    if (activeHls) { activeHls.destroy(); activeHls = null; }
    const video = $('player-video');
    video.querySelectorAll('track').forEach((track) => track.remove());
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  async function openPlayer(stream) {
    if (!stream.url) return;
    closePlayer();
    const seq = playerSeq;
    $('player-title').textContent = stream.name || 'Stream';
    $('player-open').href = stream.url;
    $('player-copy').onclick = () => copyText(stream.url, t('linkCopied'));
    const note = $('player-note');
    note.textContent = ''; note.hidden = true;
    const video = $('player-video');
    const isHls = streamFormat(stream) === 'HLS';
    if (isHls && !video.canPlayType('application/vnd.apple.mpegurl')) {
      const HlsLib = await loadHlsLibrary();
      if (seq !== playerSeq) return; // cerrado o sustituido mientras cargaba
      if (HlsLib && HlsLib.isSupported()) {
        activeHls = new HlsLib({ enableWorker: false });
        activeHls.loadSource(stream.url);
        activeHls.attachMedia(video);
        activeHls.on(HlsLib.Events.ERROR, (_event, data) => {
          if (data && data.fatal) {
            note.textContent = t('playerNoteHlsFail');
            note.hidden = false;
          }
        });
      } else {
        note.textContent = t('playerNoteNoHls');
        note.hidden = false;
      }
    } else {
      // HLS nativo (Safari) o formato directo que el <video> sabe leer.
      video.src = stream.url;
    }
    // Subtítulos externos del proveedor como <track> (los incrustados en el
    // HLS los gestiona hls.js). Se limpian los del stream anterior.
    video.querySelectorAll('track').forEach((track) => track.remove());
    (Array.isArray(stream.subtitles) ? stream.subtitles : []).slice(0, 16).forEach((sub, index) => {
      if (!sub || typeof sub.url !== 'string' || !/^https?:\/\//i.test(sub.url)) return;
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.src = sub.url;
      track.srclang = String(sub.lang || 'und').slice(0, 12);
      track.label = String(sub.label || sub.lang || t('subtitleWord')).slice(0, 60);
      if (index === 0) track.default = true;
      video.append(track);
    });
    if (note.hidden && needsNativeHeaders(stream)) {
      note.textContent = t('playerNoteHeaders');
      note.hidden = false;
    }
    openDialog('player-dialog');
    const played = video.play();
    if (played && typeof played.catch === 'function') played.catch(() => { /* sin autoplay: queda el play manual del <video> */ });
  }
  $('player-dialog').addEventListener('close', closePlayer);

  const FORMAT_RANK = { HLS: 0, MP4: 1, WebM: 2, MOV: 3, DASH: 4, MKV: 5, AVI: 6 };
  function qualityRank(stream) {
    const q = quality(stream);
    if (!q) return 0;
    if (q === '4K') return 2160;
    const n = parseInt(q, 10);
    return Number.isFinite(n) ? n : 0;
  }
  // Orden estable para la web: directos antes que externos, reproducibles
  // en el navegador antes que MKV/AVI/DASH, HLS antes que archivos sueltos
  // y, a igualdad, mayor calidad primero (la promo de Discord queda última).
  function sortStreams(streams) {
    const rankOf = (entry) => [
      entry.stream.url ? 0 : 1,
      playableInWeb(entry.stream) ? 0 : 1,
      FORMAT_RANK[streamFormat(entry.stream)] ?? 7,
      -qualityRank(entry.stream),
      entry.index,
    ];
    return streams
      .map((stream, index) => ({ stream, index }))
      .sort((a, b) => {
        const ra = rankOf(a); const rb = rankOf(b);
        for (let i = 0; i < ra.length; i += 1) { if (ra[i] !== rb[i]) return ra[i] - rb[i]; }
        return 0;
      })
      .map((entry) => entry.stream);
  }

  function renderResult(data, target) {
    state.lastResult = data;
    const box = $('resolver-results'); box.replaceChildren();
    // CineSrc solo trae externalUrl (sin url): el filtro anterior por
    // stream.url lo descartaba y la web decía «sin streams» aunque el
    // servidor sí había resuelto uno. Se aceptan ambos enlaces.
    const streams = sortStreams((Array.isArray(data.streams) ? data.streams : []).filter((stream) => streamHref(stream)));
    if (!streams.length) {
      box.append(emptyResult(t('noStreamsTitle'), t('noStreamsDesc'), 'search'));
    } else {
      const header = el('div', 'result-header'); header.append(el('strong', '', t(streams.length === 1 ? 'foundOne' : 'foundMany', { n: streams.length })));
      const tools = el('div', 'result-tools'); const copy = button('', 'icon-button', 'copy'); copy.title = t('copyJson'); copy.setAttribute('aria-label', t('copyJson')); copy.addEventListener('click', () => copyText(JSON.stringify(data, null, 2), t('resultCopied')));
      const download = button('', 'icon-button', 'download'); download.title = t('downloadJson'); download.setAttribute('aria-label', t('downloadJson')); download.addEventListener('click', () => downloadJson(data, 'raptor-streams.json')); tools.append(copy, download); header.append(tools); box.append(header);
      const list = el('div', 'stream-list');
      streams.forEach((stream) => {
        const href = streamHref(stream);
        const external = !stream.url;
        const card = el('article', 'stream-card'); const top = el('div', 'stream-card-top'); top.append(el('strong', '', stream.name || 'Stream'));
        const format = streamFormat(stream); if (format) top.append(el('span', 'stream-format', format));
        const q = quality(stream); if (q) top.append(el('span', 'stream-quality', q));
        const weight = weightLabel(stream); if (weight) top.append(el('span', 'stream-weight', weight));
        if (external) top.append(el('span', 'stream-external', t('externalLink')));
        if (!external && Array.isArray(stream.subtitles) && stream.subtitles.length) top.append(el('span', 'stream-external', `CC · ${stream.subtitles.length}`));
        card.append(top);
        if (stream.title) card.append(el('p', '', stream.title));
        if (!external && needsNativeHeaders(stream)) card.append(el('p', 'stream-note', t('streamHeadersNote')));
        const bottom = el('div', 'stream-card-bottom'); const url = el('span', 'stream-url', href); url.title = href;
        if (playableInWeb(stream)) {
          const play = button('', 'icon-button', 'play'); play.title = t('playWeb'); play.setAttribute('aria-label', t('playWeb')); play.addEventListener('click', () => openPlayer(stream)); bottom.append(play);
        }
        const copyStream = button('', 'icon-button', 'copy'); copyStream.title = t(external ? 'copyLinkExternal' : 'copyLink'); copyStream.setAttribute('aria-label', t('copyStreamAria')); copyStream.addEventListener('click', () => copyText(href, t(external ? 'linkExternalCopied' : 'linkCopied')));
        const open = el('a', 'icon-button'); open.href = href; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.title = t(external ? 'openExternal' : 'openDirect'); open.setAttribute('aria-label', t('openStreamAria')); open.append(icon('external'));
        bottom.append(url, copyStream, open); card.append(bottom); list.append(card);
      });
      box.append(list);
    }
    // /stream ya no trae fetches/trace (eso vive en /debug con token, ver
    // README): la caja técnica solo aparece si la respuesta la trae.
    const hasDebug = Number.isFinite(data.elapsedMs) || (Array.isArray(data.fetches) && data.fetches.length > 0) || (Array.isArray(data.trace) && data.trace.length > 0);
    if (hasDebug) {
      const details = el('details', 'debug-box'); const summary = el('summary', '', `${t('techDetails')} · ${Number.isFinite(data.elapsedMs) ? `${data.elapsedMs} ms` : ''} · ${t('techQueries', { n: Array.isArray(data.fetches) ? data.fetches.length : 0 })}`); const content = el('pre', '', JSON.stringify({ id: target.raw, type: target.type, elapsedMs: data.elapsedMs, fetches: data.fetches || [], trace: data.trace || [] }, null, 2)); details.append(summary, content); box.append(details);
    }
    return streams.length;
  }

  async function resolve(event) {
    if (event) event.preventDefault();
    if (state.controller) return;
    let target;
    try { target = formatTarget(); } catch (error) { toast(error.message, true); return; }
    const controller = new AbortController(); state.controller = controller; setBusy(true);
    const box = $('resolver-results'); box.replaceChildren(emptyResult(t('searchingTitle'), t('searchingDesc'), 'refresh'));
    // El timeout se marca aparte: AbortSignal.reason no existe en Safari
    // antiguo y un timeout se anunciaba como «prueba cancelada».
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 45000);
    try {
      // La web usa /stream (lo mismo que Stremio): /debug exige DEBUG_TOKEN
      // y expone el pipeline interno, no es para visitantes.
      const params = new URLSearchParams();
      if ($('resolver-lang')?.value) params.set('lang', $('resolver-lang').value);
      const selectedProvider = $('resolver-provider')?.value || 'auto';
      // Una fuente elegida manualmente es una activación explícita, especialmente
      // para los condicionales; no debe perderse porque los defaults no la incluyen.
      if (selectedProvider !== 'auto') params.set('providers', selectedProvider);
      else if (providerLanguageChoice() !== 'auto') params.set('provider_language', providerLanguageChoice());
      const query = params.toString() ? `?${params}` : '';
      const response = await fetch(`/stream/${encodeURIComponent(target.type)}/${encodeURIComponent(target.raw)}.json${query}`, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!response.ok) {
        let detail = '';
        try { const body = await response.json(); if (body && body.error) detail = ` (${body.error})`; } catch { /* respuesta sin cuerpo */ }
        if (response.status === 429) {
          const retry = response.headers.get('retry-after');
          throw new Error(`${t('errRateLimitedA')}${retry ? `; ${t('errRetryIn', { s: retry })}` : ''}.${detail}`);
        }
        throw new Error(`${t('errServerResponded', { status: response.status })}${detail}.`);
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.streams)) throw new Error(t('errInvalidResponse'));
      if (state.controller !== controller) return;
      const count = renderResult(data, target);
      state.lastTarget = target;
      remember({ id: target.raw, type: target.type }, count);
      if (count) toast(t(count === 1 ? 'foundOne' : 'foundMany', { n: count }));
    } catch (error) {
      if (state.controller !== controller) return;
      if (controller.signal.aborted) {
        box.replaceChildren(emptyResult(timedOut ? t('errTimeoutTitle') : t('errCancelledTitle'), timedOut ? t('errTimeoutDesc') : t('errCancelledDesc'), 'clock'));
        if (timedOut) toast(t('timeoutToast'), true);
      } else { box.replaceChildren(emptyResult(t('errUnreachableTitle'), t('errUnreachableDesc'), 'info')); toast(error.message || t('errUnreachableTitle'), true); }
    } finally { clearTimeout(timer); if (state.controller === controller) { state.controller = null; setBusy(false); } }
  }

  async function copyText(text, message) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const field = el('textarea'); field.value = text; field.style.position = 'fixed'; field.style.opacity = '0'; document.body.append(field); field.select();
        if (!document.execCommand('copy')) throw new Error('copy failed'); field.remove();
      }
      toast(message || t('copied'));
    } catch { toast(t('copyFailed'), true); }
  }

  function downloadJson(value, filename) {
    const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const link = el('a'); link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Configuración personal (idiomas e idioma de proveedores): si la página se
  // abrió desde una URL personalizada (/{token}/configure) o se mueven los
  // desplegables del diálogo, el enlace de instalación lleva la configuración
  // del usuario en el segmento {token} cifrado que sella el servidor
  // (POST /api/config-token). El token es opaco: la URL no enseña qué eligió
  // cada usuario y la lista de proveedores de cada idioma no viaja en ella.
  let installCustom = false;
  let sealedSegment = '';
  let sealSequence = 0;
  // Configuración con la que se abrió la página (JSON clásico o token ya
  // abierto por el servidor): conserva las claves que este diálogo no edita.
  let loadedConfig = null;
  // Configuración → segmento sellado por el servidor. Determinista: la misma
  // configuración produce el mismo token (la URL no cambia entre recargas).
  // Sin servidor disponible se cae al segmento JSON clásico de Stremio.
  async function sealSegment(config) {
    if (!Object.keys(config).length) return '';
    try {
      const response = await fetch('/api/config-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ config }),
      });
      if (response.ok) {
        const data = await response.json();
        if (data && typeof data.token === 'string' && data.token) return data.token;
      }
    } catch { /* sin red: JSON clásico */ }
    return encodeURIComponent(JSON.stringify(config));
  }
  // Etiquetas del add-on (halo): 'full' es el defecto del servidor, así que
  // solo viaja en el enlace cuando el usuario elige otra cosa.
  function haloChoice() {
    const value = $('cfg-halo')?.value || 'full';
    return ['full', 'compact', 'off'].includes(value) ? value : 'full';
  }
  function configFromPath() {
    const [first] = location.pathname.split('/').filter(Boolean);
    if (!first) return null;
    try {
      const parsed = JSON.parse(decodeURIComponent(first));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch { return null; }
  }
  // La página puede abrirse con un token cifrado (enlace personal nuevo): su
  // configuración solo la abre el servidor (POST /api/config-open). El JSON
  // clásico de Stremio se lee en el navegador.
  async function readPathConfig() {
    const direct = configFromPath();
    if (direct) return direct;
    const [first] = location.pathname.split('/').filter(Boolean);
    if (!first || first.length < 20) return null;
    try {
      const response = await fetch('/api/config-open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token: first }),
      });
      if (!response.ok) return null;
      const data = await response.json();
      return data && data.config && typeof data.config === 'object' ? data.config : null;
    } catch { return null; }
  }
  // Configuración que viaja en el enlace personal (claves con nombre corto y
  // sin proveedores: la lista de cada idioma vive en el servidor).
  function configPayload() {
    const config = {
      languages: $('cfg-languages').value,
      onlyLanguages: $('cfg-only-languages').value,
      providerLanguage: providerLanguageChoice(),
    };
    if (haloChoice() !== 'full') config.halo = haloChoice();
    // Ajustes que no se editan en esta página (p. ej. `blocked`, el cupo de
    // streams bloqueados al servidor) se conservan si venían en la URL: el
    // enlace personal no debe perder lo que el usuario ya había elegido.
    const previous = loadedConfig || configFromPath();
    const blocked = Number(previous?.blocked);
    if (previous && previous.blocked !== undefined && Number.isFinite(blocked) && blocked >= 0) config.blocked = String(Math.floor(blocked));
    return config;
  }
  function manifestPath() {
    if (!installCustom) return '/manifest.json';
    return sealedSegment ? `/${sealedSegment}/manifest.json` : '/manifest.json';
  }
  // (Re)sella el segmento del enlace personal: lo llama cada cambio del
  // diálogo y la carga inicial. Las respuestas fuera de orden se descartan.
  async function updateSeal() {
    sealSequence += 1;
    const sequence = sealSequence;
    if (!installCustom) {
      sealedSegment = '';
      refreshInstallFields();
      return;
    }
    const token = await sealSegment(configPayload());
    if (sequence !== sealSequence) return;
    sealedSegment = token;
    refreshInstallFields();
  }
  function refreshInstallFields() {
    const path = manifestPath();
    const url = `${location.origin}${path}`;
    $('manifest-url').value = url;
    $('open-stremio').href = url.replace(/^https?:\/\//, 'stremio://');
    const viewManifest = $('view-manifest'); if (viewManifest) viewManifest.href = path;
  }
  function install() {
    refreshInstallFields();
    updateSeal();
    $('install-dialog').showModal();
  }

  // Desde el botón «Configurar» de Stremio (/configure) o una URL ya
  // personalizada: precargar lo guardado y abrir el diálogo.
  (async () => {
    const existing = await readPathConfig();
    if (existing) {
      loadedConfig = existing;
      installCustom = true;
      if (existing.languages !== undefined && $('cfg-languages')) {
        const value = Array.isArray(existing.languages) ? existing.languages.join(',') : String(existing.languages);
        $('cfg-languages').value = value || 'auto';
      }
      if (existing.onlyLanguages !== undefined && $('cfg-only-languages')) {
        const value = Array.isArray(existing.onlyLanguages) ? existing.onlyLanguages.join(',') : String(existing.onlyLanguages);
        $('cfg-only-languages').value = value || 'none';
      }
      if (existing.halo && $('cfg-halo')) $('cfg-halo').value = String(existing.halo).toLowerCase();
      const language = String(existing.providerLanguage || '').toLowerCase();
      if ($('cfg-provider-language') && PROVIDER_LANGUAGE_CODES.includes(language)) $('cfg-provider-language').value = language;
      providerLanguage = providerLanguageChoice();
      const [first] = location.pathname.split('/').filter(Boolean);
      if (first) sealedSegment = first;
    }
    for (const id of ['cfg-provider-language', 'cfg-languages', 'cfg-only-languages', 'cfg-halo']) {
      $(id)?.addEventListener('change', () => {
        if (id === 'cfg-provider-language') {
          providerLanguage = $('cfg-provider-language').value;
          renderProviders();
        }
        installCustom = true;
        updateSeal();
      });
    }
    $('cfg-reset')?.addEventListener('click', () => {
      providerLanguage = 'auto';
      if ($('cfg-provider-language')) $('cfg-provider-language').value = 'auto';
      $('cfg-languages').value = 'es,en';
      $('cfg-only-languages').value = 'none';
      if ($('cfg-halo')) $('cfg-halo').value = 'full';
      installCustom = false;
      sealedSegment = '';
      renderProviders();
      updateSeal();
    });
    await loadProviderLanguageCatalog();
    renderProviders();
    if (installCustom) updateSeal();
    if (location.pathname.endsWith('/configure')) install();
  })();

  function openDialog(id) { const dialog = $(id); if (dialog && !dialog.open) dialog.showModal(); }

  function hideSearch() { $('search-results').hidden = true; state.searchIndex = -1; }

  function renderSearch() {
    const query = normalize($('global-search').value.trim()); const box = $('search-results'); box.replaceChildren(); state.searchIndex = -1;
    if (!query) { hideSearch(); return; }
    // Títulos locales primero; después, proveedores cuyo nombre o ID
    // coincide con la búsqueda (su acción de prueba ya estaba cableada).
    const byTitle = titles.filter((title) => normalize(`${title.title} ${title.search} ${title.imdb} ${title.tmdb}`).includes(query)).map((title) => ({ title: title.title, detail: `${title.type === 'series' ? t('typeSeries') : t('typeMovie')} · ${title.year}`, type: 'title', item: title }));
    const byProvider = providers.filter((provider) => normalize(`${provider.name} ${provider.id}`).includes(query)).slice(0, 2).map((provider) => ({ title: provider.name, detail: provider.id, type: 'provider', item: provider }));
    const found = [...byTitle, ...byProvider].slice(0, 6);
    if (/^(?:tt\d+|\d+|[a-z]+:|https?:)/i.test(query)) found.unshift({ title: t('searchResolveFor', { q: $('global-search').value.trim() }), detail: t('searchOpenResolver'), type: 'id', item: $('global-search').value.trim() });
    if (!found.length) { box.append(el('div', 'search-empty', t('searchNoMatch'))); box.hidden = false; return; }
    found.forEach((result) => {
      const item = button('', 'search-result', result.type === 'provider' ? 'layers' : result.type === 'id' ? 'terminal' : 'film'); const copy = el('span'); copy.append(el('strong', '', result.title), el('small', '', result.detail)); item.append(copy);
      item.addEventListener('click', () => { hideSearch(); $('global-search').value = ''; if (result.type === 'title') loadTitle(result.item); else if (result.type === 'provider') { if (result.item.example) loadExample(result.item.example, result.item.id === 'uniquestream' ? 'series' : 'movie', result.item.id); else { state.providerFilter = 'disabled'; activeTab('[data-provider-filter]', state.providerFilter, 'providerFilter'); renderProviders(); scrollToSection('proveedores'); } } else loadExample(result.item); }); box.append(item);
    }); box.hidden = false;
  }

  async function health() {
    const dot = $('health-dot'); const label = $('health-label'); dot.className = 'status-dot checking'; label.textContent = t('healthChecking');
    const started = performance.now(); const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch('/health', { cache: 'no-store', signal: controller.signal }); if (!response.ok) throw new Error('unhealthy'); const data = await response.json(); if (!data.ok) throw new Error('unhealthy');
      dot.className = 'status-dot'; label.textContent = t('healthOnline'); const latency = Math.round(performance.now() - started); $('latency-value').replaceChildren(document.createTextNode(`${latency} `), el('span', '', 'ms'));
    } catch { dot.className = 'status-dot offline'; label.textContent = t('healthOffline'); $('latency-value').replaceChildren(document.createTextNode('— '), el('span', '', 'ms')); }
    finally { clearTimeout(timer); }
  }

  async function manifest() {
    all('[data-year]').forEach((node) => { node.textContent = String(new Date().getFullYear()); });
    try { const response = await fetch('/manifest.json'); if (!response.ok) return; const data = await response.json(); if (data.version) all('[data-version]').forEach((node) => { node.textContent = data.version; }); } catch { /* keep bundled version */ }
  }

  function setNav(id) { all('[data-nav]').forEach((node) => { node.classList.toggle('active', node.dataset.nav === id); const dot = node.querySelector('.nav-dot'); if (dot) dot.remove(); if (node.dataset.nav === id) node.append(el('span', 'nav-dot')); }); const names = { inicio: t('navInicio'), explorar: t('navExplorar'), proveedores: t('navProveedores'), resolver: t('navResolver'), actividad: t('navActividad') }; $('breadcrumb-current').textContent = names[id] || t('navInicio'); }

  function closeMenu() { $('sidebar').classList.remove('open'); $('sidebar-backdrop').classList.remove('open'); $('menu-toggle').setAttribute('aria-expanded', 'false'); }

  all('[data-open-install]').forEach((node) => node.addEventListener('click', install));
  all('[data-open-settings]').forEach((node) => node.addEventListener('click', () => openDialog('settings-dialog')));
  all('[data-open-shortcuts]').forEach((node) => node.addEventListener('click', () => openDialog('shortcuts-dialog')));
  all('dialog').forEach((dialog) => dialog.addEventListener('click', (event) => { if (event.target === dialog) { const bounds = dialog.getBoundingClientRect(); if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close(); } }));
  $('copy-manifest').addEventListener('click', () => copyText($('manifest-url').value, t('manifestCopied')));
  $('download-manifest').addEventListener('click', async () => { try { await updateSeal(); const response = await fetch(manifestPath()); if (!response.ok) throw new Error(); downloadJson(await response.json(), 'manifest.json'); } catch { toast(t('manifestDownloadFail'), true); } });
  $('theme-toggle').addEventListener('click', setTheme);
  $('lang-select').addEventListener('change', (event) => { lang = event.target.value; save('ui-lang', lang); applyLanguage(); });
  [['setting-light', 'light'], ['setting-compact', 'compact'], ['setting-motion', 'motion'], ['setting-disabled', 'disabled']].forEach(([id, field]) => $(id).addEventListener('change', (event) => { settings[field] = event.target.checked; applySettings(); if (field === 'disabled') { if (!settings.disabled && state.providerFilter === 'disabled') { state.providerFilter = 'all'; activeTab('[data-provider-filter]', state.providerFilter, 'providerFilter'); } renderProviders(); } }));
  $('reset-settings').addEventListener('click', () => { Object.assign(settings, defaults); applySettings(); state.providerFilter = 'all'; activeTab('[data-provider-filter]', state.providerFilter, 'providerFilter'); renderProviders(); toast(t('settingsReset')); });
  all('[data-title-filter]').forEach((node) => node.addEventListener('click', () => { state.titleFilter = node.dataset.titleFilter; activeTab('[data-title-filter]', state.titleFilter, 'titleFilter'); renderTitles(); }));
  all('[data-provider-filter]').forEach((node) => node.addEventListener('click', () => { state.providerFilter = node.dataset.providerFilter; activeTab('[data-provider-filter]', state.providerFilter, 'providerFilter'); renderProviders(); }));
  document.querySelector('[data-favorites-nav]').addEventListener('click', (event) => { event.preventDefault(); state.titleFilter = 'favorites'; activeTab('[data-title-filter]', state.titleFilter, 'titleFilter'); renderTitles(); scrollToSection('explorar'); setNav('explorar'); closeMenu(); });
  $('genre-filter').addEventListener('change', (event) => { state.genre = event.target.value; renderTitles(); });
  $('show-all').addEventListener('click', () => { state.showAll = !state.showAll; renderTitles(); });
  $('provider-toggle').addEventListener('click', () => { settings.disabled = !settings.disabled; if (!settings.disabled && state.providerFilter === 'disabled') { state.providerFilter = 'all'; activeTab('[data-provider-filter]', state.providerFilter, 'providerFilter'); } applySettings(); renderProviders(); });
  $('resolver-form').addEventListener('submit', resolve);
  $('resolver-id').addEventListener('input', syncInput);
  $('resolver-type').addEventListener('change', episodeFields);
  $('resolver-provider').addEventListener('change', () => { const raw = $('resolver-id').value.trim(); const known = providerFrom(raw); if (known && known !== $('resolver-provider').value && $('resolver-provider').value !== 'auto' && /^(?:https?:\/\/|(?:www\.)?[a-z].*\.)/i.test(raw)) { $('resolver-provider').value = known; toast(t('urlSourceToast')); } });
  all('[data-example]').forEach((node) => node.addEventListener('click', () => loadExample(node.dataset.example)));
  $('cancel-resolve').addEventListener('click', () => { if (state.controller) state.controller.abort('user'); });
  $('clear-resolver').addEventListener('click', () => { if (state.controller) { const controller = state.controller; state.controller = null; controller.abort('user'); } setBusy(false); $('resolver-form').reset(); episodeFields(); resetResult(); state.lastResult = null; });
  $('clear-history').addEventListener('click', () => { history = []; save('history', history); renderHistory(); toast(t('historyCleared')); });
  $('global-search').addEventListener('input', renderSearch);
  $('global-search').addEventListener('focus', renderSearch);
  $('global-search').addEventListener('keydown', (event) => {
    const items = [...$('search-results').querySelectorAll('button')];
    if (event.key === 'Escape') { hideSearch(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { if (!items.length) return; event.preventDefault(); state.searchIndex = event.key === 'ArrowDown' ? (state.searchIndex + 1) % items.length : state.searchIndex < 0 ? items.length - 1 : (state.searchIndex - 1 + items.length) % items.length; items.forEach((item, index) => { item.classList.toggle('active', index === state.searchIndex); if (index === state.searchIndex) item.scrollIntoView({ block: 'nearest' }); }); }
    if (event.key === 'Enter' && items.length) { event.preventDefault(); items[Math.max(0, state.searchIndex)].click(); }
  });
  document.addEventListener('click', (event) => { if (!event.target.closest('.global-search')) hideSearch(); });
  $('menu-toggle').addEventListener('click', () => { const open = !$('sidebar').classList.contains('open'); $('sidebar').classList.toggle('open', open); $('sidebar-backdrop').classList.toggle('open', open); $('menu-toggle').setAttribute('aria-expanded', String(open)); });
  $('sidebar-backdrop').addEventListener('click', closeMenu);
  all('[data-nav], .brand').forEach((node) => node.addEventListener('click', () => { if (node.dataset.nav) setNav(node.dataset.nav); closeMenu(); }));
  $('health-pill').addEventListener('click', () => { health(); toast(t('healthRefreshing')); });
  document.addEventListener('keydown', (event) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if ((event.key === '/' && !typing) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) { event.preventDefault(); $('global-search').focus(); }
    if (!typing && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'i') install();
    if (event.key === 'Escape') { closeMenu(); hideSearch(); }
  });

  function applyLanguage() {
    document.documentElement.lang = lang;
    document.title = `Raptor · ${DOC_TITLES[lang] || DOC_TITLES.es}`;
    all('[data-i18n]').forEach((node) => { node.textContent = t(node.dataset.i18n); });
    all('[data-i18n-attr]').forEach((node) => {
      for (const pair of String(node.dataset.i18nAttr || '').split(';')) {
        const [attr, key] = pair.split(':').map((part) => part.trim());
        if (attr && key) node.setAttribute(attr, t(key));
      }
    });
    $('lang-select').value = lang;
    applySettings();
    renderTitles(); renderProviders(); renderHistory();
    if (state.lastResult && state.lastTarget) renderResult(state.lastResult, state.lastTarget); else resetResult();
    const activeNav = document.querySelector('[data-nav].active');
    setNav(activeNav ? activeNav.dataset.nav : 'inicio');
    health();
  }

  applyLanguage(); manifest();
  setInterval(() => { health(); }, 30000);
  if (location.hash) setNav(location.hash.slice(1));
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => { const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio); if (visible.length) setNav(visible[0].target.id); }, { rootMargin: '-15% 0px -55% 0px', threshold: [0, .15, .4] });
    ['inicio', 'explorar', 'proveedores', 'resolver', 'actividad'].forEach((id) => observer.observe($(id)));
  }
})();
