/**
 * Rutas del índice propio (el "robot").
 *
 *   POST /api/indice/<fuente>/buscar      { q, pagina?, tribunal?, modo?, excluir? }
 *     (tribunal solo lo usa "mendoza": SC | CC | CT — ver lib/indiceMza.js)
 *   POST /api/indice/<fuente>/fragmentos  { q, urls } -> un pasaje por documento
 *   GET  /api/indice/<fuente>/estado                  -> cuánto hay guardado
 *
 * La búsqueda siempre le pregunta al sitio de origen en el momento —nunca
 * sirve solo la copia guardada como si fuera una búsqueda nueva— y de paso
 * la va guardando. Una fuente por módulo en lib/, todas con la misma forma
 * de entrada/salida para poder montarlas acá sin repetir código. Ver README
 * y los planes de este cambio.
 */

import express from 'express';
import { informacionFuente, catalogoFuentesIntegradas, anotarProcedencia } from '../lib/fuentesInfo.js';
import { FUENTES, consultaDeArticulo } from '../lib/fuentes.js';
import { buscarFuerosMendozaSaij, FUEROS_MENDOZA_ALTERNATIVOS } from '../lib/fuerosMendozaSaij.js';
import { obtenerDocumento } from '../lib/documento.js';
import { resumenDeArticulo } from '../lib/indiceDialnet.js';
import { upsertRegistros, estadoIndice, buscarEnIndice } from '../lib/indice.js';
import { estadoAcervo, textosDe, acervoCubre, buscarPagina, sumarVivos, copiaLista, idsNuevosRespectoAcervo } from '../lib/acervo.js';
import { IVSPasajes } from '../lib/pasajes.js';
import { marcarUsoCaba, estadoCosechaCaba } from '../lib/cosechaCaba.js';
import { sinRepetidos } from '../lib/claveFallo.js';
import { errores, ErrorApp } from '../lib/errores.js';
import { sinClave } from '../lib/proxyOrigen.js';
import { proponerAnillo, hayModelo } from '../lib/proponerAnillo.js';
import { requiereSesion } from './auth.js';
import { reservarConsultaIA } from '../lib/consumoIA.js';
import { NORMAS, articuloDe, rubricaDe } from '../lib/legislacion.js';
import { serieOficial } from '../lib/series.js';

export const router = express.Router();

/** Un año utilizable: cuatro cifras dentro de un rango con sentido judicial. */
function anioValido(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1800 && n <= 2200;
}

/** Los modos de búsqueda que entiende la API. Cualquier otro se ignora. */
const MODOS = new Set(['exacta', 'todas', 'alguna']);

/** El host de una URL, o '' si no se puede leer. */
const hostDe = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

/** Las bases cuyo texto leído del documento se guarda en el acervo (las que no mandan texto con el resultado). */

/** Cuántos documentos como mucho se traen en un mismo pedido de fragmentos. */
const MAX_FRAGMENTOS = 6;
/** Cuánto se trabaja en una tanda de fragmentos antes de devolver lo que haya (ms). */
const PRESUPUESTO_MS = 22_000;
/** Caracteres a cada lado de la coincidencia en el pasaje devuelto. */
const VENTANA = 160;

/**
 * Adjunta autoridad, procedencia y tipo documental a la respuesta y a cada
 * resultado. La interfaz no debe inferir el valor jurídico por el nombre.
 */
function respuestaConFuente(slug, salida, opciones = {}) {
  return {
    ...salida,
    fuenteInfo: informacionFuente(slug, opciones),
    resultados: anotarProcedencia(slug, salida.resultados || [], opciones),
  };
}


/**
 * Dónde termina el encabezado y empieza el fallo en sí.
 *
 * Todo fallo arranca con el número de expediente y la carátula completa,
 * que puede ser larguísima ("...S/ QUEJA POR RECURSO DE INCONSTITUCIONALIDAD
 * DENEGADO (CIVIL) EN X C/ Y S/ DAÑOS Y PERJUICIOS..."). Una coincidencia
 * ahí no aporta nada: la carátula ya se ve en el título del resultado, y
 * encima hace que el pasaje sea el título repetido. Por eso se busca el
 * primer "Vistos:" / "Resulta:" / etc., que es donde arranca el texto real;
 * un largo fijo no alcanza porque las carátulas varían muchísimo.
 */
function inicioDelCuerpo(texto) {
  const m = /\b(vistos?|resulta|resultan|antecedentes|fundamentos|considerandos?)\s*:/i.exec(texto);
  if (m) return m.index + m[0].length;
  return Math.min(400, Math.floor(texto.length / 3));
}

/**
 * Recorta un pasaje del texto alrededor de la coincidencia más útil.
 *
 * Es el equivalente al sumario que Mendoza manda ya armado con cada
 * resultado. CABA no manda nada de eso —solo carátula, secretaría y
 * fecha— así que el pasaje hay que sacarlo del documento en sí.
 */
function recortarPasaje(texto, q, { exigir = false } = {}) {
  const limpio = String(texto || '').replace(/\s+/g, ' ').trim();
  if (!limpio) return '';
  // el tramo con más palabras de la búsqueda, sin acentos y por la raíz (lib/pasajes.js), en el
  // cuerpo del fallo antes que en la carátula; sin coincidencia, el arranque del cuerpo (o nada, si se exige)
  return IVSPasajes.pasaje(limpio, q, { desde: inicioDelCuerpo(limpio), largo: VENTANA * 2, exigir }).texto;
}

/**
 * Buscar los fallos que aplican un artículo. Es otra cosa que buscar texto.
 *
 * Una sola consulta no alcanza, y está medido contra los sitios reales:
 *
 *  - Cada motor quiere la cita escrita distinto. Los de tipo SAIJ (SAIJ,
 *    CSJN, Dialnet) buscan con OR y rinden con la palabra entera
 *    ("artículo 1741"); los formularios que hacen LIKE (Mendoza, CABA)
 *    rinden con la abreviatura ("art 1741"). Ver COMO_SE_CITA en fuentes.js.
 *
 *  - Y hay fuentes donde el número NO ESTÁ EN NINGÚN LADO. Mendoza indexa
 *    el sumario y las voces del tesauro, que describen el TEMA: buscar
 *    "art 1710" ahí da CERO, y no por estar mal escrito — probado también
 *    "artículo 1710" y "1710" pelado, los tres cero. Pero "prevención del
 *    daño", que es la rúbrica de ese artículo, da CINCUENTA. También se
 *    probó el campo "articulo" del propio formulario de Mendoza: lo ignora,
 *    devuelve el total sin filtrar (34.283 con y sin él).
 *
 * Por eso se corren VARIAS formas y se unen los resultados, sin repetir:
 * el número como lo escribe cada motor, el número pelado, y la rúbrica del
 * artículo sacada del texto oficial de InfoLeg. Un fallo puede aparecer por
 * cualquiera de las tres.
 *
 * En este modo no hay paginación: se devuelve la unión de la primera vuelta
 * de cada forma. Paginar sobre tres streams que se solapan daría saltos y
 * repeticiones, y para "¿quién aplicó este artículo?" lo que importa es la
 * cobertura, no llegar al resultado número doscientos.
 */
export async function buscarPorArticulo({ slug, buscar, art, norma, modo, excluir, anioDesde, anioHasta, tribunal }) {
  const formas = [];
  const agregar = (t) => { const v = String(t || '').trim(); if (v && !formas.includes(v)) formas.push(v); };

  agregar(consultaDeArticulo(slug, art));   // la que este motor entiende
  agregar(art);                              // el número pelado
  const formasPorNumero = formas.length;     // hasta acá, todo cita el número

  let rubrica = null;
  let rubricaIncompleta = false;
  if (norma) {
    try {
      const ficha = await articuloDe(norma, art);   // cacheado en disco
      rubrica = rubricaDe(ficha.texto);
      agregar(rubrica);
    } catch { rubricaIncompleta = true; /* sin rúbrica se busca igual, sólo por número */ }
  }

  const porId = new Map();
  const usadas = [];
  let revisados = 0;
  let incompleta = rubricaIncompleta;
  for (const forma of formas) {
    try {
      const r = await buscar({
        q: forma,
        pagina: 1,
        // Siempre "todas las palabras": con "exacta" un fallo que dice
        // "artículo 1741" no matchearía la forma "art 1741", que es
        // justamente lo que hay que evitar acá.
        modo: 'todas',
        // Sin aflojar: si ningún fallo trae el número, la respuesta correcta
        // es cero. Bajar el listón acá devolvería fallos que sólo dicen
        // "artículo", presentados como si citaran el que se buscó.
        aflojar: false,
        ...(excluir ? { excluir: String(excluir) } : {}),
        ...(anioValido(anioDesde) ? { anioDesde: Number(anioDesde) } : {}),
        ...(anioValido(anioHasta) ? { anioHasta: Number(anioHasta) } : {}),
        ...(tribunal ? { tribunal } : {}),
      });
      // Un conector puede devolver una respuesta estructurada de error sin lanzar.
      // No convertir { ok: false } en un cero jurisprudencial confirmado.
      if (!r || r.ok === false) throw new Error(r?.mensaje || r?.error || 'La fuente no respondió correctamente');
      // Sin un arreglo de resultados no existe evidencia de una respuesta vacía.
      // Tratarla como error evita confirmar falsamente cero fallos.
      if (!Array.isArray(r.resultados)) throw new Error('Respuesta inválida de la fuente: resultados ausentes o no son una lista');
      const encontrados = Array.isArray(r.resultados) ? r.resultados.length : 0;
      // Algunos conectores informan un total superior al lote devuelto sin
      // entregar cursor. Esa respuesta sigue siendo parcial: no presentar
      // el total de la unión como si se hubiera agotado la fuente.
      const totalDeclarado = typeof r.total === 'number' && Number.isFinite(r.total) ? r.total : null;
      const registrosInvalidos = r.resultados.some((x) => !x || typeof x !== 'object' || !x.id);
      // Una ficha sin identificador no puede incorporarse a la unión. No
      // anunciar la recuperación como completa si hubo fichas descartadas.
      const parcial = Boolean(registrosInvalidos || r.totalParcial || r.siguienteDesde != null ||
        (totalDeclarado !== null && totalDeclarado > encontrados));
      revisados += encontrados;
      incompleta ||= parcial;
      const porNumero = formas.indexOf(forma) < formasPorNumero;
      let nuevos = 0;
      for (const x of (r.resultados || [])) {
        if (!x || !x.id) continue;
        if (porId.has(x.id)) {
          // Si ya estaba por el tema y ahora aparece por el número, gana el
          // número: es la coincidencia fuerte.
          if (porNumero) porId.get(x.id).citaElNumero = true;
          continue;
        }
        // Marca de cómo apareció. Los que entran sólo por la rúbrica tratan
        // el TEMA del artículo, que no es lo mismo que citarlo: la pantalla
        // lo dice, porque alguien podría citarlos creyendo que lo aplican.
        porId.set(x.id, { ...x, citaElNumero: porNumero });
        nuevos++;
      }
      usadas.push({ forma, encontrados, nuevos,
        total: totalDeclarado,
        siguienteDesde: r.siguienteDesde ?? null,
        totalParcial: parcial });
    } catch (e) {
      incompleta = true;
      usadas.push({ forma, error: (e && e.message) || 'falló' });
    }
  }

  // Si TODAS las formas fallaron, esto no es "no hay resultados": es que la
  // fuente no contestó, y hay que decirlo con un error para que el frontend
  // pueda recurrir a su respaldo. Sin esto, SAIJ —que le niega la conexión al
  // servidor publicado— devolvía cero como si el artículo no estuviera en
  // ningún fallo, y el navegador nunca tomaba el relevo.
  const fallaron = usadas.filter((u) => u.error);
  if (fallaron.length === usadas.length && usadas.length) {
    throw errores.indiceFuenteFalla(slug, fallaron[0].error);
  }

  const resultados = [...porId.values()];
  return {
    total: resultados.length,
    totalFuente: null,
    siguienteDesde: null,
    // La unión sólo es parcial si alguna forma falló o dejó páginas pendientes.
    // Si todas respondieron con cero y sin cursor, el cero sí está confirmado.
    totalParcial: incompleta,
    revisados,
    aflojado: false,
    pagina: 1,
    porPagina: resultados.length,
    resultados,
    // Con qué se preguntó y qué aportó cada forma. Va a la respuesta para que
    // la pantalla pueda decirlo: si aparecieron por la rúbrica y no por el
    // número, el abogado tiene que saberlo antes de citarlos.
    porArticulo: { articulo: art, rubrica, formas: usadas },
  };
}

/** Largo máximo de una consulta de búsqueda. */
const MAX_CONSULTA = 500;

/*
 * La copia local (el acervo, lib/acervo.js) contesta al instante y con el total
 * exacto de lo que tiene, de a páginas. Se usa:
 *   - cuando la pantalla la pide junto con la búsqueda en vivo (soloLocal), para
 *     mostrar resultados enseguida mientras el sitio oficial contesta;
 *   - para seguir paginando una búsqueda que vino de ahí (local);
 *   - cuando el sitio no le contesta al servidor (firewall, caído, fuera de la
 *     región): durante media hora no se lo hace esperar a nadie y se contesta con
 *     la copia; una sola consulta de fondo vuelve a probar el sitio, y lo que
 *     traiga entra a la copia.
 * Cada búsqueda en vivo que sí contesta suma a la copia lo que todavía no tenía:
 * así crece de a poco, con lo que la gente busca, sin barridos.
 */
const SIN_ACCESO_MS = 30 * 60 * 1000;
const sinAcceso = new Map(); // base → hasta cuándo se contesta con la copia sin preguntarle al sitio
const sondeos = new Map();   // base → cuándo se volvió a probar el sitio por última vez
const accesible = (slug) => !(sinAcceso.get(slug) > Date.now());
function sondear(slug, buscarVivo) {
  if (Date.now() - (sondeos.get(slug) || 0) < SIN_ACCESO_MS) return;
  sondeos.set(slug, Date.now());
  buscarVivo()
    .then((r) => { sinAcceso.delete(slug); sumarVivos(slug, r?.resultados).catch(() => {}); })
    .catch(() => sinAcceso.set(slug, Date.now() + SIN_ACCESO_MS));
}
/** Una página de la copia local, con la forma de la respuesta en vivo. null si la copia no tiene esa base. */
async function paginaLocal(slug, consulta, { modo, excluir, anioDesde, anioHasta, provincia, tribunal, variantes = [], desde = 0, porPagina = 20, rapida = false, soloConteo = false }, { respaldo = true } = {}) {
  const o = { modo: MODOS.has(modo) ? modo : 'todas', excluir: typeof excluir === 'string' ? excluir.slice(0, 200) : '',
    variantes: Array.isArray(variantes) ? variantes : [],
    tribunal: typeof tribunal === 'string' && tribunal ? tribunal : 'todo',
    ...(anioValido(anioDesde) ? { anioDesde: Number(anioDesde) } : {}), ...(anioValido(anioHasta) ? { anioHasta: Number(anioHasta) } : {}) };
  // a pedido de la pantalla (vista previa) se espera poco; cuando el sitio no contestó, la copia es la respuesta y se la espera más
  let p = await buscarPagina(slug, consulta, { ...o, provincia: slug === 'saij' && typeof provincia === 'string' ? provincia.slice(0, 60) : '',
    tribunal: typeof tribunal === 'string' ? tribunal : '', desde, porPagina, rapida, soloConteo }, { espera: rapida ? (slug === 'catamarca' ? 50_000 : 7000) : (soloConteo ? 50_000 : 30_000), prioridad: rapida ? 9 : (soloConteo ? 4 : (respaldo ? 3 : 0)) });
  // La vista rápida no debe arrancar otra consulta FTS completa ni bloquear
  // el siguiente buscador. Si la base está ocupada, responder sin vista.
  if (!p && (rapida || soloConteo)) return null;
  // si la misma página estaba en curso para la vista previa y se le acabó su espera (más corta), se la pide de nuevo con la propia
  if (!p && respaldo && acervoCubre(slug)) p = await buscarPagina(slug, consulta, { ...o, provincia: slug === 'saij' && typeof provincia === 'string' ? provincia.slice(0, 60) : '',
    tribunal: typeof tribunal === 'string' ? tribunal : '', desde, porPagina }, { espera: 30_000, prioridad: 3 });
  // con acervo para esa base, la consulta de respaldo de acá no se hace: corre en el hilo principal y con muchas a la vez frenaría al servidor.
  // Salvo que la copia todavía no esté lista (los primeros minutos después de un reinicio) y el sitio no haya contestado: ahí es la única respuesta.
  if (!p && acervoCubre(slug) && (copiaLista() || !respaldo)) return null;
  const respaldoParcial = !p;
  if (!p) {
    // sin acervo para esa base, o el hilo de la copia no contestó: lo guardado por las búsquedas, el acervo y el respaldo, también de a páginas
    const lista = sinRepetidos(slug, await buscarEnIndice(slug, consulta, o));
    if (!lista.length) return null;
    const pos = Math.max(0, desde);
    p = { total: lista.length, resultados: lista.slice(pos, pos + porPagina), siguienteDesde: pos + porPagina < lista.length ? pos + porPagina : null };
  }
  // Un índice de búsquedas guardadas NO garantiza el total exhaustivo del
  // FTS; antes ambos se anunciaban como "total exacto", ocultando regresiones.
  return { total: p.total, totalPendiente: Boolean(p.totalPendiente),
    soloConteo: Boolean(p.soloConteo),
    totalFuente: null, siguienteDesde: p.siguienteDesde, resultados: p.resultados,
    totalParcial: respaldoParcial || Boolean(p.totalPendiente), origenAcervo: respaldoParcial ? 'indice_parcial' : 'sqlite_fts',
    revisados: 0, aflojado: false, desdeIndiceLocal: true };
}

/**
 * Mendoza tiene tres buscadores oficiales independientes. Sin tribunal
 * seleccionado la consulta local abarca los tres, por lo que consultar
 * únicamente SC (el valor por defecto del módulo) hacía aparecer un total
 * oficial engañosamente reducido. Consultamos SC, CC y CT y sumamos sus
 * contadores, manteniendo cursores independientes para páginas siguientes.
 */
async function buscarMendozaTodos(buscar, parametros, cursores = null) {
  const tribunales = ['SC', ...FUEROS_MENDOZA_ALTERNATIVOS];
  const salidas = await Promise.all(tribunales.map(async (tribunal) => {
    const desde = cursores && Object.hasOwn(cursores, tribunal)
      ? cursores[tribunal] : 0;
    if (desde === null) return { tribunal, agotado: true };
    try {
      const r = await buscar({
        ...parametros, tribunal, pagina: 1, desde: Math.max(0, Number(desde) || 0),
      });
      return { tribunal, r, desde };
    } catch (e) {
      return { tribunal, error: e };
    }
  }));
  const siguiente = {};
  const resultados = [];
  let totalFuente = 0, total = 0, revisados = 0, parciales = false;
  const tribunalesSinRespuesta = [];
  for (const salida of salidas) {
    if (salida.agotado) {
      siguiente[salida.tribunal] = null;
    } else if (salida.error) {
      // No convertir 403 en cero, ni volver a probar un origen bloqueado en
      // cada página. Una búsqueda NUEVA sí vuelve a intentar el portal.
      siguiente[salida.tribunal] = null;
      tribunalesSinRespuesta.push(salida.tribunal);
      parciales = true;
    } else {
      const r = salida.r;
      resultados.push(...(r.resultados || []));
      total += Number(r.total) || 0;
      totalFuente += Number(r.totalFuente ?? r.total) || 0;
      revisados += Number(r.revisados) || 0;
      parciales ||= Boolean(r.totalParcial);
      siguiente[salida.tribunal] = typeof r.siguienteDesde === 'number'
        ? r.siguienteDesde : null;
    }
  }
  const usaAlternativa = salidas.some((s) =>
    s.error && FUEROS_MENDOZA_ALTERNATIVOS.includes(s.tribunal)) ||
    (cursores && Object.hasOwn(cursores, 'SAIJ')) ||
    salidas.some((s) => s.tribunal === 'CF' && s.r && !s.r.total);
  let origenEnVivo = null;
  // Una sola consulta SAIJ para cámaras civiles, laborales y familia.
  // El 403 de NEO no habilita a atribuir el total de SAIJ a esos fueros:
  // sólo sumamos las fichas cuyo tribunal fue identificado expresamente.
  if (usaAlternativa && (!cursores || cursores.SAIJ !== null)) {
    try {
      const alt = await buscarFuerosMendozaSaij({
        ...parametros, tribunal:'', desde: cursores?.SAIJ ?? 0,
      });
      resultados.push(...alt.resultados);
      total += alt.resultados.length;
      revisados += alt.revisados || 0;
      siguiente.SAIJ = alt.siguienteDesde;
      origenEnVivo = 'mixto';
      parciales = true;
    } catch (e) {
      console.warn('[mendoza] SAIJ alternativo:', e.codigo || e.name);
      siguiente.SAIJ = null;
      parciales = true;
    }
  }
  if (!resultados.length && salidas.some((s) => s.error) &&
      !salidas.some((s) => s.r))
    throw salidas.find((s) => s.error).error;
  const siguen = Object.values(siguiente).some((n) => typeof n === 'number');
  return {
    total,
    // El total completo no se conoce cuando hubo fueros rechazados y
    // páginas SAIJ adicionales: no atribuir el total de la Corte a todas.
    totalFuente: parciales ? null : totalFuente,
    resultados, revisados,
    totalParcial: parciales,
    siguienteDesde: null,
    siguienteDesdeTribunales: siguen ? siguiente : null,
    tribunalesConsultados: salidas.filter((s) => s.r).map((x) => x.tribunal),
    tribunalesSinRespuesta,
    origenEnVivo,
  };
}

// El catálogo de fuentes vive en lib/fuentes.js: lo comparten estas rutas y
// el verificador de citas (lib/verificarCita.js).
for (const { slug, buscar } of FUENTES) {
  const atenderBusqueda = async (req, res, next) => {
    try {
      const cuerpo = req.body || {};
      const { pagina, desde, tribunal, modo, excluir, anioDesde, anioHasta, articulo, norma, provincia, variantes } = cuerpo;
      // La consulta es solo texto y de largo acotado: un objeto o un texto de
      // megabytes no debe llegar a los buscadores oficiales.
      const q = typeof cuerpo.q === 'string' ? cuerpo.q.trim().slice(0, MAX_CONSULTA) : '';
      const art = String(articulo || '').trim();
      const esPorArticulo = /^\d{1,4}(\s*(bis|ter|quater))?$/i.test(art);

      // Buscar por artículo es un caso aparte y por eso sale por otra puerta:
      // NO alcanza con una consulta. Ver buscarPorArticulo().
      if (esPorArticulo) {
        const salida = await buscarPorArticulo({ slug, buscar, art, norma, modo, excluir, anioDesde, anioHasta, tribunal });
        const guardadas = await upsertRegistros(slug, salida.resultados);
        return res.json({ ok: true, ...respuestaConFuente(slug, salida, { tribunal, provincia }), guardadosEnIndice: guardadas, fuente: slug });
      }

      const consulta = q;
      if (!consulta) throw errores.consultaVacia();
      if (slug === 'caba') marcarUsoCaba(); // la cosecha de fondo le deja el sitio a quien está buscando

      const arranque = Date.now();
      const desdeN = Number.isFinite(Number(desde)) && Number(desde) >= 0 ? Number(desde) : 0;
      const pedidoLocal = { modo, excluir, anioDesde, anioHasta, provincia, tribunal, variantes, desde: desdeN,
        rapida: (cuerpo.local === true || cuerpo.soloLocal === true) && cuerpo.rapida === true && desdeN === 0,
        soloConteo: (cuerpo.local === true || cuerpo.soloLocal === true) && cuerpo.soloConteo === true };
      // Esta segunda petición del frontend es únicamente una consulta oficial.
      // /local ya consulta el acervo en paralelo. No se debe sustituir una
      // respuesta oficial fallida por la copia (ni esperar otros 30 segundos).
      const pedirEnVivo = cuerpo.pedirEnVivo === true;

      // Los clientes habituales de /buscar conservan la prioridad del
      // acervo completo de Mendoza. El frontend pide /local por separado y
      // marca pedirEnVivo para que ESTA llamada no duplique esa consulta:
      // así los resultados locales se ven primero y el sitio corre en paralelo.
      // Mendoza: el sitio externo respondió contadores positivos sin fichas y
      // luego HTTP 403. Si nuestra copia tiene resultados, dar prioridad a
      // su total exacto y a su paginación frente al falso cero del sitio.
      // Esto también permite buscar todos los tribunales cuando no se eligió
      // SC/CC/CT; el sitio oficial solo admite un tribunal por solicitud.
      // Si no hay coincidencias en la copia, se conserva el intento vivo.
      if (slug === 'mendoza' && acervoCubre(slug) && !pedirEnVivo && cuerpo.soloLocal !== true && cuerpo.local !== true) {
        const loc = await paginaLocal(slug, consulta, pedidoLocal);
        if (loc && loc.resultados.length) {
          return res.json({
            ok: true, ...respuestaConFuente(slug, loc, { tribunal, provincia }), fuente: slug, ms: Date.now() - arranque,
            avisoFalla: loc.totalParcial
              ? 'Resultados parciales de búsquedas guardadas. El índice completo de Mendoza no respondió a tiempo.'
              : 'Resultados verificados en el acervo completo de Mendoza. La búsqueda oficial en vivo puede estar limitada.',
          });
        }
      }

      // la copia local, a pedido (o para seguir paginando lo que vino de ahí)
      if (cuerpo.soloLocal === true || cuerpo.local === true) {
        const loc = await paginaLocal(slug, consulta, pedidoLocal, { respaldo: cuerpo.local === true && !cuerpo.soloLocal && desdeN > 0 });
        if (!loc) return res.json({ ok: false, codigo: 'SIN_COPIA_LOCAL', fuente: slug });
        return res.json({ ok: true, ...respuestaConFuente(slug, loc, { tribunal, provincia }), ms: Date.now() - arranque });
      }

      let total, totalFuente, siguienteDesde = null, resultados, desdeIndiceLocal = false, avisoFalla = null;
      let siguienteDesdeTribunales = null, tribunalesConsultados = null, tribunalesSinRespuesta = null;
      let origenEnVivo = null;
      let totalParcial = false, revisados = 0, aflojado = false;
      let idsNuevosAcervo = null;
      const parametrosVivo = {
        q: consulta,
        // El sitio de Mendoza distingue búsqueda temática de nombres de
        // litigantes. No mandar una carátula al campo de texto libre:
        // puede devolver cero aun existiendo expedientes con ese nombre.
        ...(slug === 'mendoza' && typeof cuerpo.partes === 'string' && cuerpo.partes.trim()
          ? { partes: cuerpo.partes.trim().slice(0, 200) } : {}),
        pagina: Number(pagina) > 0 ? Number(pagina) : 1,
        // El cursor: la fila del sitio donde sigue esta página. Lo devuelve
        // el pedido anterior como "siguienteDesde" y el frontend lo manda
        // de vuelta tal cual. Numerar las páginas no alcanza cuando el
        // filtro corre de este lado — ver lib/paginarFiltrado.js.
        ...(Number.isFinite(Number(desde)) && Number(desde) >= 0 ? { desde: Number(desde) } : {}),
        // Rango de años. Ojo con el nombre: "desde" de arriba es el CURSOR
        // (una fila del sitio) y esto es un AÑO — dos cosas distintas que
        // se llaman parecido, de ahí "anioDesde". Se filtra en
        // lib/relevancia.js, igual para las seis fuentes.
        ...(anioValido(anioDesde) ? { anioDesde: Number(anioDesde) } : {}),
        ...(anioValido(anioHasta) ? { anioHasta: Number(anioHasta) } : {}),
        // El modo lo entiende cada fuente a su manera: CABA lo resuelve en
        // el propio sitio, Mendoza y SAIJ lo filtran despues. Ver
        // lib/relevancia.js.
        ...(MODOS.has(modo) ? { modo } : {}),
        ...(typeof excluir === 'string' && excluir.trim() ? { excluir: excluir.slice(0, 200) } : {}),
        ...(typeof tribunal === 'string' && /^[A-Za-z0-9_-]{1,30}$/.test(tribunal) ? { tribunal } : {}),
        // Sólo SAIJ: filtra por provincia (las demás fuentes lo ignoran).
        ...(typeof provincia === 'string' && provincia.length <= 60 ? { provincia } : {}),
      };

      // un sitio que no le contesta al servidor: la copia, sin hacer esperar a nadie; de fondo se lo vuelve a probar
      if (!pedirEnVivo && !accesible(slug) && acervoCubre(slug)) {
        sondear(slug, () => buscar(parametrosVivo));
        const loc = await paginaLocal(slug, consulta, pedidoLocal);
        if (loc) return res.json({ ok: true, ...respuestaConFuente(slug, loc, { tribunal, provincia }), ms: Date.now() - arranque });
      }

      try {
        const fueroSeleccionado = pedirEnVivo && slug === 'mendoza' &&
          FUEROS_MENDOZA_ALTERNATIVOS.includes(parametrosVivo.tribunal);
        let resViva;
        if (pedirEnVivo && slug === 'mendoza' && !parametrosVivo.tribunal) {
          resViva = await buscarMendozaTodos(buscar, parametrosVivo, cuerpo.desdeTribunales);
        } else if (fueroSeleccionado && cuerpo.origenSuplente === 'saij') {
          // En las páginas siguientes continuar el cursor del sitio que sí
          // respondió; no volver a pedir el tramo bloqueado de NEO.
          resViva = await buscarFuerosMendozaSaij(parametrosVivo);
        } else {
          try {
            resViva = await buscar(parametrosVivo);
            if (fueroSeleccionado && parametrosVivo.tribunal === 'CF' && !resViva.total) {
              // Familia devuelve cero en NEO incluso para voces habituales.
              // SAIJ puede acreditar documentos de ese fuero.
              const alt = await buscarFuerosMendozaSaij(parametrosVivo);
              if (alt.resultados.length || alt.siguienteDesde !== null) resViva = alt;
            }
          } catch (e) {
            if (fueroSeleccionado && e.codigo === 'INDICE_MZA_FALLA' && /respuesta 403/.test(e.message)) {
              resViva = await buscarFuerosMendozaSaij(parametrosVivo);
            } else throw e;
          }
        }
        ({ total, totalFuente = null, siguienteDesde = null, resultados, totalParcial = false, revisados = 0, aflojado = false,
          siguienteDesdeTribunales = null, tribunalesConsultados = null, tribunalesSinRespuesta = null,
          origenEnVivo = null } = resViva);
        // Verificar novedades contra TODO el acervo antes de guardar las fichas.
        // Que un fallo no esté en la primera página no significa que sea nuevo.
        if (pedirEnVivo) idsNuevosAcervo = idsNuevosRespectoAcervo(resultados);
        sinAcceso.delete(slug);
        // No guardar UUID de SAIJ como si fueran decisiones extraídas del
        // portal NEO: mantener la fuente y la provincia verificadas.
        const deSaij = resultados.filter((r) => r?.fuenteSlug === 'saij');
        const deOrigen = resultados.filter((r) => r?.fuenteSlug !== 'saij');
        if (deOrigen.length) sumarVivos(slug, deOrigen).catch(() => {});
        if (deSaij.length) sumarVivos('saij', deSaij).catch(() => {});
      } catch (e) {
        // El sitio de origen no respondió o cambió de forma —no dejamos a
        // quien busca sin nada: probamos con lo que ya quedó guardado de
        // búsquedas anteriores. Es parcial y puede estar viejo, pero es
        // mejor que un error en pantalla, y el frontend avisa que es local.
        // durante media hora, la copia contesta sin hacer esperar a nadie (ver sondear)
        if (!(e instanceof ErrorApp && e.codigo === 'CONSULTA_VACIA')) sinAcceso.set(slug, Date.now() + SIN_ACCESO_MS);
        if (pedirEnVivo) {
          // No ocultar la causa real detrás de un «no respondió» genérico:
          // la interfaz distingue un timeout transitorio de un 403/404/429.
          const codigo = e instanceof ErrorApp ? e.codigo : 'FUENTE_OFICIAL_NO_DISPONIBLE';
          const mensaje = e instanceof ErrorApp
            ? e.message
            : 'La conexión con el buscador oficial se interrumpió antes de terminar.';
          const estadoOrigen = Number(e?.extra?.estadoOrigen) ||
            Number(/respuesta\s+(4\d\d|5\d\d)/i.exec(String(e?.message || ''))?.[1]) || null;
          const denegacionDefinitiva = [401, 403, 404, 410, 429].includes(estadoOrigen);
          const reintentable = !denegacionDefinitiva && (
            ['TIEMPO_AGOTADO', 'RED_INALCANZABLE', 'INDICE_FUENTE_FALLA', 'INDICE_MZA_FALLA'].includes(codigo) ||
            (estadoOrigen !== null && estadoOrigen >= 500)
          );
          // Diagnóstico reservado a la respuesta de API: no se renderiza en la
          // interfaz. Conserva DNS/TLS/HTTP/forma de respuesta para que la
          // comprobación de las fuentes no reduzca todas las causas a «falló».
          const detalleDiagnostico = sinClave(
            e?.cause?.code || e?.cause?.message || e?.code || e?.message || e?.name || 'error desconocido'
          ).replace(/https?:\/\/[^\s]+/gi, '[URL]').slice(0, 180);
          return res.json({
            ok: false, fuente: slug, enVivo: false,
            codigo, mensaje, reintentable, detalleDiagnostico,
            ...(estadoOrigen ? { estadoOrigen } : {}),
            ms: Date.now() - arranque,
          });
        }
        // la copia local, de a páginas y con su total exacto. El sitio no dijo cuántos tiene:
        // totalFuente va null para que la pantalla no muestre un total de origen inventado.
        const loc = await paginaLocal(slug, consulta, pedidoLocal);
        if (!loc || !loc.resultados.length) throw e instanceof ErrorApp ? e : errores.indiceFuenteFalla(slug, e?.message);
        ({ total, totalFuente, siguienteDesde, resultados, totalParcial, revisados, aflojado, desdeIndiceLocal } = loc);
        avisoFalla = (e instanceof ErrorApp ? e.message : null) || 'El sitio de origen no respondió.';
      }

      // CABA no siempre avisa con un error cuando algo salió mal: a veces
      // devuelve directamente "0 resultados" para una consulta que sí tiene
      // (visto con acentos que el sitio no matchea, ver lib/indiceCaba.js).
      // Antes de creerle el cero, se revisa si el índice local tiene algo.
      if (!pedirEnVivo && slug === 'caba' && total === 0) {
        const loc = await paginaLocal(slug, consulta, pedidoLocal);
        if (loc && loc.resultados.length) {
          ({ total, totalFuente, siguienteDesde, resultados, totalParcial, revisados, aflojado, desdeIndiceLocal } = loc);
          avisoFalla = 'La fuente CABA no devolvió coincidencias; muestro resultados guardados localmente, que pueden estar desactualizados.';
        }
      }

      // Formas equivalentes del término (el anillo del tesauro: "daño moral",
      // "daño extrapatrimonial", "daño inmaterial"…). Cada tribunal escribe una
      // distinta y buscar sólo una deja fallos afuera. Sólo en la primera página:
      // se agregan hasta 10 resultados nuevos por variante, marcados con la forma
      // que los encontró, y no tocan la paginación de la búsqueda principal.
      const listaVariantes = Array.isArray(variantes)
        ? [...new Set(variantes.filter((v) => typeof v === 'string' && v.trim() && v.length <= 100).map((v) => v.trim()))]
            .filter((v) => v.toLowerCase() !== consulta.toLowerCase()).slice(0, 4)
        : [];
      const primeraPagina = !(Number(desde) > 0) && !(Number(pagina) > 1);
      // La actualización oficial debe entregar la primera página sin
      // retrasarse hasta 20 segundos por cuatro variantes adicionales:
      // esos equivalentes ya se buscan juntos en el acervo FTS.
      if (listaVariantes.length && primeraPagina && !desdeIndiceLocal && !pedirEnVivo) {
        const vistos = new Set(resultados.map((r) => r.id));
        const extras = [];
        const tope = new Promise((ok) => setTimeout(ok, 20_000)); // las variantes no demoran la respuesta más que esto
        const tareas = listaVariantes.map(async (v) => {
          try {
            const r = await buscar({
              q: v, pagina: 1, porPagina: 10,
              ...(MODOS.has(modo) ? { modo } : {}),
              ...(excluir ? { excluir: String(excluir) } : {}),
              ...(anioValido(anioDesde) ? { anioDesde: Number(anioDesde) } : {}),
              ...(anioValido(anioHasta) ? { anioHasta: Number(anioHasta) } : {}),
              ...(tribunal ? { tribunal } : {}),
              ...(typeof provincia === 'string' && provincia.length <= 60 ? { provincia } : {}),
            });
            for (const x of (r.resultados || []).slice(0, 10)) {
              if (!x || vistos.has(x.id)) continue;
              vistos.add(x.id);
              extras.push({ ...x, variante: v });
            }
          } catch {
            // una variante que falla no arruina la búsqueda principal
          }
        });
        await Promise.race([Promise.all(tareas), tope]);
        if (extras.length) {
          resultados = resultados.concat(extras);
          total = (total || 0) + extras.length;
        }
      }

      // los que llegan sin texto (CABA, Juristeca, Dialnet) y ya tienen el suyo en el acervo, salen con él:
      // así el pasaje aparece al instante, sin ir a leer el PDF de nuevo
      const sinTexto = resultados.filter((r) => r && !r.sumario);
      if (sinTexto.length) {
        const textos = textosDe(sinTexto.map((r) => r.id));
        // sólo si lo buscado está en lo guardado (que es el principio del fallo); si no, el pasaje sale del PDF
        for (const r of sinTexto) if (textos.has(r.id)) r.sumario = recortarPasaje(textos.get(r.id), consulta, { exigir: true }) || undefined;
      }

      const registrosSaij = resultados.filter((r) => r?.fuenteSlug === 'saij');
      const registrosPortal = resultados.filter((r) => r?.fuenteSlug !== 'saij');
      const guardados = desdeIndiceLocal
        ? (await estadoIndice(slug)).guardados
        : (await Promise.all([
            registrosPortal.length ? upsertRegistros(slug, registrosPortal.map(({ variante, ...r }) => r)) : Promise.resolve(0),
            registrosSaij.length ? upsertRegistros('saij', registrosSaij.map(({ variante, ...r }) => r)) : Promise.resolve(0),
          ])).reduce((a, b) => a + b, 0);

      // lo guardado conserva todos los sumarios; la lista que se muestra, un resultado por fallo (lib/claveFallo.js)
      const unicos = sinRepetidos(slug, resultados);
      const repetidos = resultados.length - unicos.length;
      res.json({
        ok: true,
        ...respuestaConFuente(slug, { total: Math.max(0, total - repetidos), resultados: unicos }, { tribunal, provincia }),
        // Cuando el sitio de origen no sabe hacer el modo pedido, el filtro
        // corre de este lado: "total" es entonces lo verificado, no lo que
        // dice su contador. Ver lib/relevancia.js.
        //
        // "totalFuente" es el contador del propio sitio para esas palabras.
        // Los dos números juntos son lo único que se puede afirmar sin
        // mentir: "N verificados entre los primeros M que se miraron, sobre
        // los totalFuente que dice tener el sitio". Con uno solo, el de
        // arriba se leía como el total y no lo es.
        totalFuente,
        siguienteDesde,
        ...(pedirEnVivo && slug === 'mendoza' && !parametrosVivo.tribunal
          ? { siguienteDesdeTribunales, tribunalesConsultados, tribunalesSinRespuesta } : {}),
        totalParcial,
        revisados,
        aflojado,
        guardadosEnIndice: guardados,
        desdeIndiceLocal,
        enVivo: pedirEnVivo ? !desdeIndiceLocal : undefined,
        ...(pedirEnVivo ? { idsNuevosAcervo } : {}),
        ...(origenEnVivo ? { origenEnVivo } : {}),
        avisoFalla,
        ms: Date.now() - arranque,
      });
    } catch (e) {
      next(e instanceof ErrorApp ? e : errores.indiceFuenteFalla(slug, e?.message));
    }
  };
  router.post(`/indice/${slug}/buscar`, atenderBusqueda);
  // la copia local sola: no le pregunta nada a los sitios oficiales, así que no cuenta para el límite de peticiones (index.js)
  router.post(`/indice/${slug}/local`, (req, res, next) => {
    req.body = { ...(req.body || {}), local: true };
    return atenderBusqueda(req, res, next);
  });

  /**
   * Trae varios documentos y devuelve un pasaje de cada uno.
   *
   * Va en una sola petición y no en una por documento a propósito: el
   * límite de peticiones del servidor es por navegador (40 cada 5 min en
   * index.js), y pedir 20 documentos sueltos lo quemaría en una búsqueda.
   * Acá adentro se descargan de a uno igual, respetando la espera entre
   * pedidos al sitio oficial (esperarTurno, en lib/descargador.js).
   *
   * Un documento que falla no arruina al resto: vuelve con "error" y los
   * demás con su pasaje.
   */
  router.post(`/indice/${slug}/fragmentos`, async (req, res, next) => {
    try {
      const urls = req.body?.urls;
      const q = typeof req.body?.q === 'string' ? req.body.q.trim().slice(0, MAX_CONSULTA) : '';
      if (!q) throw errores.consultaVacia();
      if (!Array.isArray(urls) || !urls.length) {
        return res.json({ ok: true, fragmentos: [] });
      }

      const arranque = Date.now();
      if (slug === 'caba') marcarUsoCaba();
      // Nunca aceptar metadatos de fallos del cliente para persistirlos.
      // La ruta pública solo puede devolver pasajes; la cosecha oficial
      // del servidor realiza su propia verificación de procedencia.
      const pedidas = urls.filter((u) => typeof u === 'string' && u && u.length <= 2048).slice(0, MAX_FRAGMENTOS);
      // Un resultado puede haber aparecido por una variante de tesauro. El
      // pasaje del fallo debe probar también esa forma, no sólo la consulta
      // original; se usa para extraer un fragmento, nunca para persistir datos.
      const variantesPorUrl = new Map();
      for (const r of (Array.isArray(req.body?.registros) ? req.body.registros : []).slice(0, MAX_FRAGMENTOS)) {
        if (typeof r?.url === 'string' && pedidas.includes(r.url) &&
            typeof r.variante === 'string' && r.variante.trim().length <= MAX_CONSULTA)
          variantesPorUrl.set(r.url, r.variante.trim());
      }
      const pasajeVerificado = (texto, url) => {
        const principal = recortarPasaje(texto, q, { exigir: true });
        if (principal) return principal;
        const variante = variantesPorUrl.get(url);
        return variante ? recortarPasaje(texto, variante, { exigir: true }) : '';
      };

      const fragmentos = [];
      let pendientes = [];
      // Si un sitio rechaza un documento de la tanda (401/403), los demás de ese
      // sitio en la MISMA tanda vuelven con el mismo aviso sin reintentar. No se
      // recuerda entre tandas: ahora que Chrome resuelve el desafío de Cloudflare,
      // un 403 puede ser un tropiezo de un momento y no tiene que dejar a todos
      // sin pasajes durante minutos.
      const SITIOS_CERRADOS = new Map(); // host -> { mensaje }
      // los documentos de la tanda se leen en paralelo (la espera de cortesía por sitio la sigue
      // poniendo esperarTurno): uno por uno, cuatro PDF eran doce segundos de pantalla vacía
      const porUrl = new Map();
      const leerUno = async (url, i) => {
        // Los documentos largos (sentencias de la Corte IDH, de varios MB) pueden
        // sumar más de lo que el navegador espera por una tanda (40 s). Pasado el
        // presupuesto se devuelve lo ya leído y se avisa cuáles faltan, para que la
        // pantalla los pida en la tanda siguiente. El primero siempre se procesa.
        if (i > 0 && Date.now() - arranque > PRESUPUESTO_MS) { pendientes.push(url); return; }
        try {
          // Dialnet: lo útil es el resumen del artículo (otra página de la misma ficha).
          if (/^https?:\/\/dialnet\.unirioja\.es\/servlet\/articulo/i.test(url)) {
            const resumen = await resumenDeArticulo(url);
            porUrl.set(url, { url, fragmento: resumen ? pasajeVerificado(resumen, url) : '', error: resumen ? null : 'Dialnet no publica un resumen de este artículo.' });
            return;
          }
          const cerrado = SITIOS_CERRADOS.get(hostDe(url));
          if (cerrado) { porUrl.set(url, { url, fragmento: '', error: cerrado.mensaje }); return; }
          // Pasajes de fondo: sin acción puntual del usuario, se respeta robots.txt (lib/robots.js).
          const doc = await obtenerDocumento(url, { automatico: true });
          porUrl.set(url, { url, fragmento: pasajeVerificado(doc.texto, url), error: null });
        } catch (e) {
          const mensaje = e instanceof ErrorApp ? e.message : 'No se pudo leer este documento.';
          if (e?.codigo === 'RESPUESTA_NO_OK' && [401, 403].includes(e.extra?.estadoOrigen)) {
            SITIOS_CERRADOS.set(hostDe(url), { mensaje });
          }
          porUrl.set(url, { url, fragmento: '', error: mensaje });
        }
      };
      await Promise.all(pedidas.map((u, i) => leerUno(u, i)));
      for (const u of pedidas) if (porUrl.has(u)) fragmentos.push(porUrl.get(u));
      res.json({ ok: true, fragmentos, ...(pendientes.length ? { pendientes } : {}), ms: Date.now() - arranque });
    } catch (e) {
      next(e instanceof ErrorApp ? e : errores.indiceFuenteFalla(slug, e?.message));
    }
  });

  router.get(`/indice/${slug}/estado`, async (_req, res, next) => {
    try {
      res.json({ ok: true, ...(await estadoIndice(slug)) });
    } catch (e) {
      next(e);
    }
  });
}

/** Qué normas se pueden consultar por artículo (ver lib/legislacion.js). */
/**
 * ¿Se pueden pedir propuestas de términos equivalentes?
 *
 * Devuelve un booleano y nada más: nunca la clave ni un fragmento de ella.
 * El frontend lo usa para mostrar o esconder el botón, así que sin esto
 * tendría que ofrecer algo que después falla.
 */
router.get('/tesauro/estado', (_req, res) => {
  res.json({ ok: true, disponible: hayModelo() });
});

/**
 * Propone un anillo de sinonimia para un término: POST /api/tesauro/proponer
 *
 * Devuelve una PROPUESTA, no un cambio: nada entra al tesauro hasta que una
 * abogada lo aprueba y queda escrito en el archivo, con firma y fecha. El
 * modelo acá no busca ni afirma nada sobre ningún fallo — su única salida
 * son términos de búsqueda (ver la nota grande de lib/proponerAnillo.js).
 */
router.post('/tesauro/proponer', requiereSesion, async (req, res, next) => {
  try {
    const termino = String(req.body?.termino || '').trim();
    if (!termino) throw errores.consultaVacia();
    if (termino.length > 120) throw errores.citaDemasiadoLarga();

    const ramas = Array.isArray(req.body?.ramas)
      ? req.body.ramas.filter((x) => typeof x === 'string').slice(0, 60)
      : [];
    const yaEnTesauro = Array.isArray(req.body?.yaEnTesauro)
      ? req.body.yaEnTesauro.filter((x) => typeof x === 'string').slice(0, 200)
      : [];

    if (!hayModelo()) throw errores.modeloNoConfigurado();
    await reservarConsultaIA(req.usuarioId);
    res.json({ ok: true, propuesta: await proponerAnillo(termino, { ramas, yaEnTesauro }) });
  } catch (e) {
    next(e);
  }
});

/**
 * Una serie oficial que el navegador no puede leer directo (hoy, RIPTE):
 * GET /api/series/ripte → { ok, datos: [[fecha, valor], …], fuente }.
 * Ver lib/series.js.
 */
router.get('/series/:clave', async (req, res, next) => {
  try {
    if (!/^[a-z]{2,20}$/.test(req.params.clave)) throw errores.normaDesconocida(req.params.clave);
    const s = await serieOficial(req.params.clave);
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ ok: true, datos: s.datos, fuente: s.fuente, desactualizada: !!s.desactualizada });
  } catch (e) {
    next(e);
  }
});

router.get('/legislacion/normas', (_req, res) => {
  res.json({ ok: true, normas: NORMAS.map((n) => ({ clave: n.clave, nombre: n.nombre, sigla: n.sigla, aviso: n.aviso || null })) });
});

/**
 * El texto oficial de un artículo: GET /api/legislacion/<norma>/<articulo>
 *
 * Es lo que faltaba para cerrar el círculo — un fallo se lee citando
 * artículos, y hasta ahora había que salir a otra pestaña a buscar el texto.
 */
router.get('/legislacion/:norma/:articulo', async (req, res, next) => {
  try {
    // Las claves de norma son cortas y alfanuméricas; el artículo, un número.
    if (!/^[a-z0-9_-]{1,40}$/i.test(req.params.norma) || req.params.articulo.length > 20) {
      throw errores.normaDesconocida(req.params.norma);
    }
    res.json({ ok: true, ...(await articuloDe(req.params.norma, req.params.articulo)) });
  } catch (e) {
    next(e instanceof ErrorApp ? e : errores.indiceFuenteFalla('infoleg', e?.message));
  }
});

/**
 * Si cada buscador oficial le contesta a ESTE servidor, y cuánto tarda.
 *
 * Nació de un problema concreto: SAIJ funciona desde una conexión común
 * pero devuelve 403 al servidor publicado (un datacenter en Brasil), y
 * desde afuera eso se veía como "no aparecen resultados" sin más. Con esta
 * ruta se distingue de un vistazo si el problema es el sitio de origen, la
 * red del servidor, o nuestro código. El frontend, cuando el servidor no
 * llega a SAIJ, repite la consulta desde el navegador de quien busca.
 */
let ultimoEstado = { en: 0, dato: null };
/** Cuántos fallos tiene el acervo propio (lib/acervo.js), por base, y de qué versión. */
router.get('/acervo/estado', (_req, res) => {
  const e = estadoAcervo();
  res.json({ ok: true, activo: e.activo, version: e.version, conteos: e.conteos, importando: e.importando, error: e.error || null,
    lectura: e.lectura || null, errorHilo: e.errorHilo || null, errorCopia: e.errorCopia || null, cosechaCaba: estadoCosechaCaba() });
});

router.get('/fuentes/catalogo', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.json({ ok: true, fuentes: catalogoFuentesIntegradas() });
});

router.get('/fuentes/estado', async (_req, res) => {
  // Cada llamada hace una búsqueda de verdad en cada sitio oficial: se
  // reutiliza el último resultado durante 2 minutos para que esta ruta no
  // sirva para multiplicar pedidos contra terceros.
  if (ultimoEstado.dato && Date.now() - ultimoEstado.en < 120000) {
    return res.json({ ok: true, fuentes: ultimoEstado.dato });
  }
  const fuentes = await Promise.all(
    FUENTES.map(async ({ slug, buscar }) => {
      const arranque = Date.now();
      try {
        const r = await buscar({ q: 'daño', pagina: 1 });
        return { ...informacionFuente(slug), slug, alcanzable: true, estado: 'accesible', resultados: r.resultados?.length || 0, ms: Date.now() - arranque, comprobadoEn: new Date().toISOString() };
      } catch (e) {
        return {
          ...informacionFuente(slug),
          slug,
          alcanzable: false,
          estado: 'error_de_consulta',
          comprobadoEn: new Date().toISOString(),
          codigo: e?.codigo || 'ERROR',
          motivo: e instanceof ErrorApp ? e.message : String(e?.message || e).slice(0, 200),
          ms: Date.now() - arranque,
        };
      }
    })
  );
  ultimoEstado = { en: Date.now(), dato: fuentes };
  res.json({ ok: true, fuentes });
});
