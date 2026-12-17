/**
 * Enlaces del buscador de jurisprudencia de Mendoza (wwwjuri.jus.mendoza.gov.ar).
 *
 * El listado del sitio trae enlaces relativos («fal.php?fallo=…»,
 * «../../../jurisprudencia/escaneados/…») que el navegador resuelve contra
 * la página que los muestra, /bib/jurisprudencia/consultar.php. Guardados
 * tal cual en el acervo no llevaban a ningún lado: el Lector no podía abrir
 * el fallo y terminaba trayendo de SAIJ otro texto con la misma carátula.
 *
 * Además, fal.php es sólo un visor: el texto lo pide con un POST a
 * funciones/fal.php (funcion=soloFal, tabla y fallo en claro). textoFalMza()
 * (en lib/documento.js) hace ese pedido directamente. Este módulo no importa
 * nada: lo usa también el hilo de consultas del acervo.
 */
export const HOST_MZA = 'wwwjuri.jus.mendoza.gov.ar';
const PAGINA = `https://${HOST_MZA}/bib/jurisprudencia/consultar.php`;

/** El enlace completo, o el mismo valor si ya lo era o no se puede resolver. */
export function enlaceCompletoMza(enlace) {
  if (typeof enlace !== 'string' || !enlace.trim()) return enlace;
  const e = enlace.trim();
  if (/^https?:\/\//i.test(e)) return e;
  try { return new URL(e, PAGINA).href; } catch { return enlace; }
}

/** { fallo, tabla } si es un visor fal.php del sitio; null si no. */
export function visorFalMza(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.hostname !== HOST_MZA || !/\/bib\/jurisprudencia\/fal\.php$/i.test(u.pathname)) return null;
  const dec = (v) => { try { return Buffer.from(String(v || ''), 'base64').toString('utf8'); } catch { return ''; } };
  const fallo = dec(u.searchParams.get('fallo')), tabla = dec(u.searchParams.get('tabla'));
  // Sólo valores esperables: número de fallo y código corto de tabla.
  if (!/^\d{1,12}$/.test(fallo) || !/^[a-z]{1,6}$/i.test(tabla)) return null;
  return { fallo, tabla };
}
