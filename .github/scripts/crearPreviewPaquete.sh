#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_WORKSPACE:?GITHUB_WORKSPACE no definido}"
: "${GITHUB_SHA:?GITHUB_SHA no definido}"
: "${RUNNER_TEMP:?RUNNER_TEMP no definido}"

EPOCH="$(git -C "$GITHUB_WORKSPACE" show -s --format=%ct "$GITHUB_SHA")"
export SOURCE_DATE_EPOCH="$EPOCH"

build_one() (
  set -euo pipefail
  local STAGE="$1"
  local ZIP="$2"
  rm -rf "$STAGE"
  mkdir -p "$STAGE"
  cd "$GITHUB_WORKSPACE"
  # Sólo el commit de preview; no hay checkout ni descarga de la rama acervo.
  git archive "$GITHUB_SHA" backend frontend | tar -x -C "$STAGE"

  for path in backend/usuarios backend/indice backend/cache backend/ocr-cache backend/acervo-datos backend/.env; do
    test ! -e "$STAGE/$path" || { echo "Datos de runtime no permitidos: $path"; exit 1; }
  done
  if find "$STAGE/backend" "$STAGE/frontend" -type f \
    \( -name '.env' -o -name '*.pem' -o -name '*.p12' -o -name '*.pfx' -o -name '*.key' \) -print -quit | grep -q .; then
    echo "Se encontró un archivo de credenciales en el paquete"
    exit 1
  fi

  # Aislar rutas API en las páginas auxiliares; index.html ya usa /api exclusivamente.
  python3 - "$STAGE/frontend" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1])
script = root / "script.js"
src = script.read_text()
start = src.index("  var BACKEND_DESPLEGADO = ")
end = src.index("\n\n  function mostrarError", start)
src = src[:start] + "  var backendConfigurado = true;\n  var API = '/api';" + src[end:]
script.write_text(src)
for page in root.glob("version-*.html"):
    src = page.read_text()
    src = src.replace('  candidatos.push("http://localhost:3000/api");\n', '')
    src = src.replace('  var desplegado="https://iuris-cvehbxasbkbwccas.brazilsouth-01.azurewebsites.net/api";\n  if(desplegado.indexOf("TU-BACKEND")===-1) candidatos.push(desplegado); // si nadie reemplazo el placeholder, ni lo intenta: ahorra el timeout de red a un dominio que sabemos que no existe\n', '')
    page.write_text(src)
for page in root.rglob("*"):
    if page.is_file() and page.suffix in (".js", ".html"):
        text = page.read_text()
        assert "iuris-cvehbxasbkbwccas.brazilsouth-01.azurewebsites.net" not in text, page
        assert "http://localhost:3000/api" not in text, page
PY
  node --check "$STAGE/frontend/script.js"

  # Seed reproducible desde respaldos versionados: sin red y sin rama acervo.
  env -u DIR_ACERVO_BASE DIR_ACERVO_DATOS="$STAGE/backend/preview-seed" \
    SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" node "$STAGE/backend/scripts/armarAcervo.mjs"
  DIR_ACERVO_DATOS="$STAGE/backend/preview-seed" node "$STAGE/backend/scripts/verificarPreviewSeed.mjs"

  cp "$STAGE/frontend/pasajes.js" "$STAGE/backend/lib/pasajes.cjs"
  rm -rf "$STAGE/backend/test" "$STAGE/frontend/test"
  npm --prefix "$STAGE/backend" ci --omit=dev
  npm --prefix "$STAGE/backend" audit --omit=dev --audit-level=high

  printf '%s\n' '{"name":"ivscodex-preview","private":true,"scripts":{"start":"node backend/preview-start.mjs"}}' > "$STAGE/package.json"
  find "$STAGE/backend" "$STAGE/frontend" -exec touch -h -d "@$EPOCH" {} +
  touch -d "@$EPOCH" "$STAGE/package.json"
  (
    cd "$STAGE"
    find backend frontend package.json -print | LC_ALL=C sort | zip -q -X "$ZIP" -@
  )
)

STAGE_A="$RUNNER_TEMP/ivs-preview-build-a"
STAGE_B="$RUNNER_TEMP/ivs-preview-build-b"
ZIP_A="$RUNNER_TEMP/ivscodex-2-preview-a.zip"
ZIP_B="$RUNNER_TEMP/ivscodex-2-preview-b.zip"
build_one "$STAGE_A" "$ZIP_A"
build_one "$STAGE_B" "$ZIP_B"

# Dos árboles limpios, dos instalaciones npm y dos seeds generados desde cero.
cmp "$ZIP_A" "$ZIP_B"
cp "$ZIP_A" "$RUNNER_TEMP/ivscodex-2-preview.zip"
(
  cd "$RUNNER_TEMP"
  sha256sum ivscodex-2-preview.zip > ivscodex-2-preview.sha256
  sha256sum --check ivscodex-2-preview.sha256
)
unzip -tq "$RUNNER_TEMP/ivscodex-2-preview.zip"
echo "Reproducibilidad verificada: dos builds limpios independientes produjeron ZIP idénticos."

# Smoke HTTP sobre el primer build; no conecta con Azure ni con producción.
(
  set -euo pipefail
  export IVS_PREVIEW_SITE=ivscodex-2-preview-ci
  export WEBSITE_SITE_NAME=ivscodex-2-preview-ci
  export PORT=18761
  node "$STAGE_A/backend/preview-start.mjs" > "$RUNNER_TEMP/preview-http.log" 2>&1 &
  PID=$!
  trap 'kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true' EXIT
  listo=0
  for intento in $(seq 1 90); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/salud" > "$RUNNER_TEMP/salud.json"; then listo=1; break; fi
    if ! kill -0 "$PID" 2>/dev/null; then break; fi
    sleep 1
  done
  if [ "$listo" -ne 1 ]; then cat "$RUNNER_TEMP/preview-http.log"; exit 1; fi
  curl -fsS --max-time 10 "http://127.0.0.1:$PORT/" > "$RUNNER_TEMP/portada.html"
  curl -fsS --max-time 10 "http://127.0.0.1:$PORT/script.js" > "$RUNNER_TEMP/preview-script.js"
  python3 - "$RUNNER_TEMP/portada.html" "$RUNNER_TEMP/preview-script.js" "$RUNNER_TEMP/salud.json" <<'PYSMOKE'
import json, pathlib, sys
html, script, health = (pathlib.Path(p).read_text() for p in sys.argv[1:])
assert '<html' in html.lower(), 'La portada no es HTML'
assert 'var candidatos=["/api"];' in html, 'La portada no usa exclusivamente la API same-origin'
assert 'iuris-cvehbxasbkbwccas.brazilsouth-01.azurewebsites.net' not in html, 'Fallback productivo en portada'
assert "var API = '/api';" in script, 'El frontend no apunta a la API local'
assert 'iuris-cvehbxasbkbwccas.brazilsouth-01.azurewebsites.net' not in script, 'Fallback productivo en script'
assert json.loads(health).get('ok') is True, 'Salud HTTP inválida'
print('Smoke HTTP: portada, script y /api/salud en mismo origen; sin fallback productivo')
PYSMOKE
)
