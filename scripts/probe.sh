#!/usr/bin/env bash
# Sonda temporal: inspecciona las webs de streaming. Se borra despues.
set -u
UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
mkdir -p probe
PAGE="https://demo.moviemaster.lat/movie/resident-evil-noche-cero-2026"
curl -sS -L -A "$UA" -H "Accept-Language: es-ES,es;q=0.9" -H "Referer: https://demo.moviemaster.lat/" -D probe/page.h "$PAGE" -o probe/page.html
echo "== page bytes =="; wc -c probe/page.html
python3 - <<'PY'
import re
h=open('probe/page.html',encoding='utf-8',errors='replace').read()
m=re.search(r'id="mp-config"[^>]*>(.*?)</script>',h,re.S)
print("== mp-config ==")
print(m.group(1)[:3000] if m else 'NO mp-config')
for pat in ['data-embed','data-pass','data-source','data-kind','data-host','player-pass','api-encrypted','/embed/','mp-config']:
    print('== first',pat,'==')
    i=h.find(pat)
    print(h[max(0,i-300):i+600].replace('\n',' ') if i>=0 else 'NOT FOUND')
PY
echo "== player-pass =="
curl -sS -L -A "$UA" -H "Accept: application/json" -H "Referer: $PAGE" -D probe/pass.h "https://demo.moviemaster.lat/api/player-pass" -o probe/pass.json
echo "status: $(head -1 probe/pass.h)"; head -c 1500 probe/pass.json; echo
echo "== servers (no pass) =="
curl -sS -L -A "$UA" -H "Accept: application/json" -H "Referer: $PAGE" -D probe/servers.h "https://api-encrypted.moviemaster.lat/servers?tmdb=1423191&type=movie" -o probe/servers.json
echo "status: $(head -1 probe/servers.h)"; head -c 2000 probe/servers.json; echo
echo "== flixlatam page =="
FPAGE="https://flixlatam.com/pelicula/kill-aCckV8"
curl -sS -L -A "$UA" -H "Accept-Language: es-ES,es;q=0.9" -D probe/flix.h "$FPAGE" -o probe/flix.html
echo "bytes: $(wc -c < probe/flix.html)"
grep -o 'tt[0-9]\{7,\}' probe/flix.html | sort -u | head -5
grep -o '/vidurl/[^"'"'"' ]*' probe/flix.html | sort -u | head -10
grep -o 'data-link[^;]\{0,200\}' probe/flix.html | head -3
grep -o 'POW_[A-Z_]*' probe/flix.html | sort -u | head
