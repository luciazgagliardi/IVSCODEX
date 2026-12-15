# IVS CODEX en Google (15/12/2026)

Hasta el 15/12/2026, Google no sabía qué era IVS CODEX: el sitio no tenía
`robots.txt` ni mapa del sitio, la página no tenía datos estructurados y casi
todo su texto sale de JavaScript. Además, casi nada enlazaba a
ivscodex.sigillvm.com.

## Qué se agregó (rama `claude/sharp-shannon-6a5ohz`)

- `frontend/robots.txt`: deja indexar la plataforma y deja fuera los borradores
  de diseño y las versiones viejas (`/opciones/`, `/portadas/`, `/version-*`,
  `catalogo`, `clasico`, etc.). Indica el mapa del sitio.
- `frontend/sitemap.xml`: la página principal.
- `frontend/og.jpg` (1200 × 630): la vista previa al compartir el enlace, sacada
  de `docs/img/cabecera.webp`.
- `frontend/index.html`, en el `<head>`, justo después de
  `<meta name="description">` (que cambió por una descripción más completa):
  `canonical`, etiquetas Open Graph y Twitter, y datos estructurados
  (`WebApplication`, hecho por SIGILLVM). Al principio del `<body>`, un
  `<noscript>` con una frase que dice qué es IVS CODEX.

## Ojo al publicar

El sitio publicado (ivscodex.sigillvm.com, Caddy y el servidor Node en la
máquina 20.197.181.133) **no coincide con ninguna rama**: el 15/12 su
`index.html` tenía unas 700 líneas distintas de `main`. Por eso no hay que
copiar este `index.html` encima del publicado. Lo que hay que hacer en la copia
publicada:

1. Copiar `robots.txt`, `sitemap.xml` y `og.jpg` a la carpeta `frontend/`.
2. En su `index.html`, reemplazar la línea de `<meta name="description">` por el
   bloque de este commit (de esa línea hasta `</script>`) y pegar el
   `<noscript>` después de `<body>`.

Después, en Google Search Console (propiedad de dominio `sigillvm.com`), mandar
`https://ivscodex.sigillvm.com/sitemap.xml` y pedir la indexación de la página
principal.
