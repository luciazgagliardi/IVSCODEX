/**
 * Traer un documento judicial y devolverlo como texto.
 *
 * Esto vivia dentro de routes/extraer.js. Se saco a un modulo propio cuando
 * apareci&oacute; un segundo consumidor: la ruta de fragmentos del indice
 * (routes/indice.js), que necesita exactamente lo mismo —descargar, detectar
 * el tipo, extraer, cachear— pero para varios documentos de una y quedandose
 * solo con un pasaje de cada uno. Una sola implementacion, un solo cache.
 */

import { descargar, aTexto, esperarTurno } from './descargador.js';
import { extraerHtml } from './extraerHtml.js';
import { extraerPdf } from './extraerPdf.js';
import { extraerDoc } from './extraerDoc.js';
import { ocrPdf } from './ocr.js';
import { leerCache, escribirCache } from './cache.js';
import { errores } from './errores.js';
import { uuidSaij, resolverSaij } from './textoSaij.js';
import { enlaceCompletoMza, visorFalMza, HOST_MZA } from './enlacesMza.js';
import { idVisorJujuy, documentoJujuy } from './indiceJujuy.js';

import { excluidaParaAutomatizacion, errorExcluida } from './robots.js';
import { OCR_HABILITADO, USER_AGENT, TIMEOUT_MS } from '../config.js';

/**
 * Algunos servidores judiciales viejos (visto en el TSJ de CABA) no sirven
 * el PDF pelado: lo envuelven en un preambulo tipo correo (Content-Type,
 * Content-ID...) antes del "%PDF-". Si la firma no esta al principio pero
 * aparece mas adelante, recortamos ahi. Si no aparece en ningun lado, el
 * buffer vuelve intacto y sigue el flujo normal de deteccion.
 */
export function destaparPdf(buffer) {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return buffer;
  const cabeza = buffer.subarray(0, 2048).toString('latin1');
  const i = cabeza.indexOf('%PDF-');
  return i > 0 ? buffer.subarray(i) : buffer;
}

// Firma del "Compound File Binary" — el contenedor de los .doc viejos
// (Word 97-2003), tambien usado por .xls/.ppt de esa era. Visto en fallos
// de CABA anteriores al expediente judicial electronico (ver indiceCaba.js):
// el sitio los sirve con Content-Type "doc" a secas, asi que la firma manda.
/** El HTML del fallo que muestra el visor fal.php (como Buffer). */
async function textoFalMza({ fallo, tabla }) {
  await esperarTurno(HOST_MZA);
  const r = await fetch(`https://${HOST_MZA}/bib/jurisprudencia/funciones/fal.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': USER_AGENT, Referer: `https://${HOST_MZA}/bib/jurisprudencia/consultar.php` },
    body: new URLSearchParams({ funcion: 'soloFal', tabla, fallo }).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`el sitio de Mendoza respondió ${r.status}`);
  const buffer = Buffer.from(await r.arrayBuffer());
  if (buffer.length < 200) throw new Error('el sitio de Mendoza no devolvió el texto del fallo');
  return { buffer, contentType: r.headers.get('content-type') || 'text/html; charset=utf-8' };
}

const MAGIA_OLE2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** Firma del contenido segun cabecera y bytes iniciales. */
export function detectarTipo(buffer, contentType) {
  const ct = (contentType || '').toLowerCase();
  const magia = buffer.subarray(0, 5).toString('latin1');

  if (magia === '%PDF-') return 'pdf';           // la firma manda sobre la cabecera
  if (buffer.subarray(0, 8).equals(MAGIA_OLE2)) return 'doc';
  if (ct.includes('application/pdf')) return 'pdf';
  if (ct.includes('msword') || ct === 'doc' || ct.includes('/doc')) return 'doc';
  if (ct.includes('html') || ct.includes('xhtml')) return 'html';
  if (ct.includes('text/plain')) return 'texto';
  if (ct.includes('xml')) return 'html';

  // Sin cabecera util: miramos si parece HTML.
  const cabeza = buffer.subarray(0, 1024).toString('latin1').toLowerCase();
  if (cabeza.includes('<html') || cabeza.includes('<!doctype html')) return 'html';
  return null;
}

/**
 * Convierte bytes en texto, eligiendo el extractor segun el tipo.
 *
 * Se usa tanto para lo que se descarga de un sitio oficial como para un
 * archivo que la persona sube desde su computadora (ver la ruta
 * /api/extraer-archivo): en los dos casos lo unico que hay son bytes, y la
 * firma del archivo es mas confiable que cualquier nombre o cabecera.
 *
 * @param {Buffer} crudo
 * @param {string} [contentType] pista opcional; la firma de los bytes manda
 * @param {string} [origen] URL base, solo para resolver enlaces del HTML
 */
export async function extraerDesdeBuffer(crudo, contentType = '', origen = '') {
  const buffer = destaparPdf(crudo);
  const tipo = detectarTipo(buffer, contentType);

  if (tipo === 'pdf') return { tipo, ...(await extraerPdf(buffer)) };
  if (tipo === 'doc') return { tipo, ...(await extraerDoc(buffer)) };
  if (tipo === 'html') return { tipo, ...extraerHtml(aTexto(buffer, contentType), origen) };
  if (tipo === 'texto') {
    const t = aTexto(buffer, contentType).trim();
    if (t.length < 120) throw errores.htmlSinTexto();
    return { tipo, titulo: '', texto: t, metodo: 'texto-plano' };
  }
  throw errores.tipoNoSoportado(contentType);
}

/**
 * Descarga y extrae un documento, usando el cache en disco.
 *
 * @param {string} url
 * @param {{refrescar?: boolean}} [opciones]
 * @returns {Promise<object>} el mismo objeto que devuelve POST /api/extraer
 */
export async function obtenerDocumento(url, { refrescar = false, automatico = false } = {}) {
  if (!url) throw errores.urlFaltante();
  // enlaces relativos que quedaron guardados del listado de Mendoza
  if (!/^https?:\/\//i.test(url) && /^(\.\.\/|fal\.php|[\w-]+\.php\?)/i.test(url)) url = enlaceCompletoMza(url);

  if (!refrescar) {
    const guardado = await leerCache(url);
    // una ficha de SAIJ guardada antes de saber leerla (el HTML vacío de su página) no sirve
    if (guardado && !(uuidSaij(url) && !/^saij/.test(guardado.metodo || ''))) return { ...guardado, ok: true, desdeCache: true };
  }

  // SAIJ: su página se arma con JavaScript; el fallo sale de la ficha (texto o PDF), ver lib/textoSaij.js
  const guid = uuidSaij(url);
  if (guid) {
    // De fondo (pasajes) no se baja el PDF: SAIJ lo excluye en su robots.txt. Queda el texto de la ficha
    // o el de los sumarios del fallo, que no se guarda en el caché si no es el fallo entero: el Lector trae el PDF.
    const s = await resolverSaij(guid, { sinPdf: automatico }).catch((e) => { throw errores.indiceFuenteFalla('saij', e.message); });
    if (automatico && s.metodo !== 'saij-texto-completo') {
      // sin la carátula ni el tribunal del principio: ya están en el título del resultado, y el pasaje tiene que salir del texto
      const cuerpo = String(s.texto || '').split(/\n\n/).filter((x) => x.trim() && x.trim() !== s.caratula && x.trim() !== [s.tribunal, s.fecha].filter(Boolean).join(' · ')).join('\n\n');
      if (!cuerpo) throw errores.indiceFuenteFalla('saij', 'la ficha no tiene el texto del fallo');
      return { ok: true, url, urlFinal: url, tipo: 'html', titulo: s.caratula || '', texto: cuerpo, caracteres: cuerpo.length,
        palabras: cuerpo.split(/\s+/).filter(Boolean).length, metodo: s.metodo, parcial: true, desdeCache: false };
    }
    const base = s.pdf ? await obtenerDocumento(s.pdf, { refrescar, automatico }) : null;
    const texto = base ? base.texto : s.texto;
    if (!texto) throw errores.indiceFuenteFalla('saij', 'la ficha no tiene el texto del fallo');
    const salida = {
      ...(base || {}), ok: true, url, urlFinal: base?.urlFinal || url, tipo: base?.tipo || 'html', titulo: s.caratula || base?.titulo || '',
      texto, caracteres: texto.length, palabras: texto.split(/\s+/).filter(Boolean).length, metodo: base ? `saij-pdf · ${base.metodo}` : s.metodo,
      ficha: { caratula: s.caratula, tribunal: s.tribunal, fecha: s.fecha }, obtenidoEn: new Date().toISOString(), desdeCache: false,
    };
    escribirCache(url, salida).catch(() => {});
    return salida;
  }

  // Jujuy: el visor arma la sentencia con JavaScript; el texto sale de la API pública que usa la página (lib/indiceJujuy.js)
  const idJujuy = idVisorJujuy(url);
  if (idJujuy) {
    const d = await documentoJujuy(idJujuy);
    const salida = {
      ok: true, url, urlFinal: url, redirecciones: 0, tipo: 'html', titulo: d.titulo, texto: d.texto, caracteres: d.texto.length,
      palabras: d.texto.split(/\s+/).filter(Boolean).length, paginas: null, metodo: 'jujuy-api', obtenidoEn: new Date().toISOString(), desdeCache: false,
    };
    escribirCache(url, salida).catch(() => {});
    return salida;
  }

  if (automatico && excluidaParaAutomatizacion(url)) throw errorExcluida(url);
  // Mendoza: el visor fal.php arma el fallo con JavaScript; se pide el texto directo (lib/enlacesMza.js)
  const visor = visorFalMza(url);
  const { buffer: crudo, contentType, urlFinal, saltos } = visor
    ? { ...(await textoFalMza(visor).catch((e) => { throw errores.indiceFuenteFalla('mendoza', e.message); })), urlFinal: url, saltos: [url] }
    : await descargar(url);
  const resultado = await extraerDesdeBuffer(crudo, contentType, urlFinal);
  const tipo = resultado.tipo;

  const salida = {
    ok: true,
    url,
    urlFinal,
    redirecciones: saltos.length - 1,
    tipo,
    titulo: resultado.titulo || '',
    texto: resultado.texto,
    caracteres: resultado.texto.length,
    palabras: resultado.texto.split(/\s+/).filter(Boolean).length,
    paginas: resultado.paginas || null,
    metodo: resultado.metodo,
    bytesDescargados: crudo.length,
    obtenidoEn: new Date().toISOString(),
    desdeCache: false,
  };

  // Si el cache falla, no le arruina la respuesta a nadie.
  escribirCache(url, salida).catch(() => {});

  return salida;
}

/**
 * Descarga un PDF y le aplica OCR en vez de leer su capa de texto (que no
 * tiene: es un escaneo, ver lib/extraerPdf.js). Mismo trato que
 * obtenerDocumento en todo lo demas —cache en disco, deteccion de tipo por
 * la firma de los bytes— pero bajo una clave de cache aparte: es la misma
 * URL, pero el resultado (y lo que costó producirlo) es otra cosa.
 *
 * @param {string} url
 * @param {{refrescar?: boolean}} [opciones]
 */
export async function ocrDocumento(url, { refrescar = false } = {}) {
  if (!url) throw errores.urlFaltante();
  if (!OCR_HABILITADO) throw errores.ocrDeshabilitado();

  const claveCache = `ocr::${url}`;
  if (!refrescar) {
    const guardado = await leerCache(claveCache);
    if (guardado) return { ...guardado, ok: true, desdeCache: true };
  }

  // SAIJ: el OCR es sobre el PDF del fallo que indica su ficha, no sobre la página
  const guid = uuidSaij(url);
  let origen = url;
  if (guid) {
    const s = await resolverSaij(guid).catch((e) => { throw errores.indiceFuenteFalla('saij', e.message); });
    if (!s.pdf) throw errores.ocrSoloPdf('html');
    origen = s.pdf;
  }
  const { buffer: crudo, contentType, urlFinal, saltos } = await descargar(origen);
  const buffer = destaparPdf(crudo);
  const tipo = detectarTipo(buffer, contentType);
  if (tipo !== 'pdf') throw errores.ocrSoloPdf(tipo);

  const resultado = await ocrPdf(buffer);

  const salida = {
    ok: true,
    url,
    urlFinal,
    redirecciones: saltos.length - 1,
    tipo: 'pdf',
    titulo: '',
    texto: resultado.texto,
    caracteres: resultado.texto.length,
    palabras: resultado.texto.split(/\s+/).filter(Boolean).length,
    paginas: resultado.paginas,
    paginasProcesadas: resultado.paginasProcesadas,
    metodo: 'ocr',
    bytesDescargados: crudo.length,
    obtenidoEn: new Date().toISOString(),
    desdeCache: false,
  };

  escribirCache(claveCache, salida).catch(() => {});

  return salida;
}
