/**
 * Cliente del buscador de jurisprudencia de la SCJM (Mendoza).
 *
 * Replica del lado del servidor el mismo pedido en dos pasos que hace el
 * propio formulario del sitio (funciones/consultar.js):
 *
 *   1. funcion=armarSql + los campos del formulario -> devuelve
 *      "<total>@@<SQL>". Solo se usa el total: es el contador verificable.
 *   2. funcion=buscar + next_p/total/mostrar + LOS MISMOS campos del
 *      formulario -> devuelve el HTML con las fichas ya renderizadas, que
 *      parseamos con jsdom.
 *
 * Desde consultar.js?v=20261104 el formulario oficial ya NO reenvía el SQL
 * en el paso 2 ("Se reenvian los MISMOS filtros del armarSql (sin SQL): el
 * servidor reconstruye la consulta"). Reenviarlo como antes provoca:
 *   - SC: HTTP 200 con "La busqueda vencio..." y ninguna ficha;
 *   - CC/CT: HTTP 403 del Web Application Firewall (Event Type: signature),
 *     porque el SQL de las cámaras coincide con una firma de inyección SQL.
 * Por eso aquí nunca se envía el campo "sql". Ojo: el encabezado "Total de
 * Sumarios Encontrados" del paso 2 repite el "total" que manda el cliente;
 * el contador confiable es el del paso 1.
 *
 * Respeta la misma cortesia que el resto del backend: mismo User-Agent
 * identificable y la misma espera minima entre pedidos al mismo host
 * (esperarTurno, compartida con descargador.js).
 *
 * "libre" vs "partes": el formulario tiene dos campos de texto distintos, y
 * NO son intercambiables. Probado a mano contra el sitio real: pedir
 * "Gomez Municipalidad" por "libre" da 0 resultados —incluso "Ariana Lucia",
 * dos nombres que están uno al lado del otro en un fallo real que sabemos
 * que existe—, aunque cada palabra suelta por separado sí encuentre cosas.
 * "partes" arma otra SQL bien distinta:
 *
 *   (actor LIKE '%Gomez%' OR demandado LIKE '%Gomez%' OR objeto LIKE '%Gomez%')
 *   AND (actor LIKE '%Municipalidad%' OR demandado LIKE '%Municipalidad%' OR objeto LIKE '%Municipalidad%')
 *
 * —cada palabra buscada por separado en las columnas de las partes, todas
 * las palabras exigidas a la vez. Es justo lo que hace falta para buscar por
 * carátula, y encuentra el fallo real sin problema. "libre" en cambio
 * parece buscar sobre otro conjunto de columnas (sumario, voces, tesauro) y
 * ahí SÍ como frase: sirve para buscar un concepto ("responsabilidad del
 * estado"), no un nombre de partes. Por eso buscarMza() manda una cosa u
 * otra según lo que reciba, nunca las dos juntas: mandar "libre" con el
 * mismo texto de una carátula que "partes" ya está confirmando en columnas
 * distintas puede terminar exigiendo (con AND) una coincidencia que no va a
 * pasar por el campo equivocado, y devolver 0 igual.
 */

import { JSDOM, VirtualConsole } from 'jsdom';
import { USER_AGENT, TIMEOUT_MS } from '../config.js';
import { esperarTurno } from './descargador.js';
import { paginarFiltrado } from './paginarFiltrado.js';
import { errores } from './errores.js';
import { cookieDeSesion } from './sesionMza.js';
import { enlaceCompletoMza } from './enlacesMza.js';

const HOST = 'wwwjuri.jus.mendoza.gov.ar';
const URL_CONSULTA = `https://${HOST}/bib/jurisprudencia/funciones/consultar.php`;

/** Pedido POST comun a los dos pasos, con la misma cortesia que el descargador. */
async function pedirConsulta(parametros, cookie = '') {
  await esperarTurno(HOST);

  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(URL_CONSULTA, {
      method: 'POST',
      signal: control.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'text/html, */*;q=0.8',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: parametros.toString(),
    });
    if (!resp.ok) throw errores.indiceMzaFalla(`respuesta ${resp.status}`);
    return { texto: await resp.text(), cookie: cookieDeSesion(resp.headers, cookie) };
  } catch (e) {
    if (e?.name === 'AbortError') throw errores.tiempoAgotado(TIMEOUT_MS);
    if (e?.codigo) throw e; // ya es un ErrorApp
    throw errores.indiceMzaFalla(e?.message);
  } finally {
    clearTimeout(reloj);
  }
}

/**
 * Los campos del formulario, en el mismo orden que leerDatos() del
 * consultar.js oficial. Se mandan IGUALES en los dos pasos.
 */
export function filtrosFormulario({ libre = '', partes = '', tribunal }) {
  return {
    tesauro: '',
    libre,
    materia: '0',
    tribunal,
    expediente: '',
    partes,
    preopinante: '',
    cota: '0',
    fecha: '',
    ubica: '0',
    libro: '',
    fojas: '',
    norma: '0',
    numero: '',
    articulo: '',
    tribu: tribunal,
    competencia: '',
  };
}

/** Paso 1: devuelve cuantas coincidencias hay (el SQL que viene se ignora). */
async function armarSql(filtros) {
  const p = new URLSearchParams({ funcion: 'armarSql', mostrar: '10', ...filtros });

  const { texto: cuerpo, cookie } = await pedirConsulta(p);
  const marca = cuerpo.indexOf('@@');
  if (marca === -1) throw errores.indiceMzaFalla('no devolvió el separador "@@" esperado');

  // El total son los digitos justo antes de "@@": lo que venga antes puede
  // traer avisos propios del PHP del sitio, que no nos interesan.
  const antes = cuerpo.slice(0, marca).match(/(\d+)\s*$/);
  if (!antes) throw errores.indiceMzaFalla('no se encontró el contador de resultados');

  return { total: parseInt(antes[1], 10), cookie };
}

/** Paso 2: con los mismos filtros del paso 1, trae las fichas en HTML. */
async function traerFichas({ filtros, pagina, porPagina, total, cookie }) {
  const p = new URLSearchParams({
    funcion: 'buscar',
    next_p: String(pagina),
    total: String(total),
    mostrar: String(porPagina),
    ...filtros,
  });
  const html = (await pedirConsulta(p, cookie)).texto;
  // El sitio responde 200 con este aviso cuando no puede reconstruir la
  // búsqueda: no es "cero resultados", es una falla de la fuente.
  if (/la busqueda vencio/i.test(html))
    throw errores.indiceMzaFalla('la fuente informó que la búsqueda venció');
  return html;
}

/** Saca el prefijo "Etiqueta: " que el sitio antepone a varios campos. */
function sinEtiqueta(texto) {
  return String(texto || '').replace(/^[^:]+:\s*/, '').trim();
}

/**
 * Convierte el HTML de resultados en registros estructurados.
 *
 * Devuelve una posición por ficha del listado, con null donde la ficha no
 * era aprovechable (sin id). No se compacta la lista porque el cursor de
 * paginación cuenta FILAS DEL SITIO: una ficha descartada ocupó su lugar
 * igual. Ver la nota de traer() en lib/paginarFiltrado.js.
 */
function parsearFichas(html) {
  const consolaMuda = new VirtualConsole();
  consolaMuda.on('jsdomError', () => {});

  let dom;
  try {
    dom = new JSDOM(`<body>${html}</body>`, { virtualConsole: consolaMuda });
  } catch {
    throw errores.indiceMzaFalla('no se pudo leer el HTML de resultados');
  }
  const doc = dom.window.document;

  const registros = [];
  doc.querySelectorAll('.ficha').forEach((ficha) => {
    const texto = (sel) => (ficha.querySelector(sel)?.textContent || '').trim();

    const expteTexto = sinEtiqueta(texto('.expte'));
    const guion = expteTexto.indexOf(' - ');
    const expediente = guion === -1 ? expteTexto : expteTexto.slice(0, guion).trim();
    const caratula = guion === -1 ? '' : expteTexto.slice(guion + 3).trim();

    registros.push({
      id: ficha.id || null,
      materia: texto('.materia'),
      voces: texto('.voces').split(' - ').map((v) => v.trim()).filter(Boolean),
      sumario: texto('.texto'),
      expediente,
      caratula,
      fecha: sinEtiqueta(texto('.fecha')),
      tribunal: sinEtiqueta(texto('.trib')),
      magistrados: sinEtiqueta(texto('.juez')),
      linkFicha: enlaceCompletoMza(ficha.querySelector('.enlace_Salir')?.getAttribute('href') || null),
      linkFallo: enlaceCompletoMza(ficha.querySelector('a.linkfallo')?.getAttribute('href') || null),
    });
  });

  dom.window.close();
  // Una ficha sin id no es aprovechable, pero ocupó un lugar en el listado.
  return registros.map((r) => (r.id ? r : null));
}

/**
 * Busca en el buscador de jurisprudencia del Poder Judicial de Mendoza.
 *
 * tribunal por defecto es "SC" (Suprema Corte), igual que hace el propio
 * sitio cuando no elegís nada en el selector. Los otros códigos que probamos
 * y andan: "CC" (Cámaras en lo Civil, Comercial y Minas) y "CT" (Cámaras del
 * Trabajo). "CF" (Cámara de Familia) existe como opción en el sitio pero
 * devolvió siempre 0 resultados en las pruebas — puede que ese fuero no esté
 * cargado en esta base, o que necesite un parámetro más que no mandamos
 * todavía. Primera instancia queda afuera: el sitio no la expone acá.
 *
 * @param {object} args
 * @param {string} [args.q] texto libre: conceptos, no nombres de partes (ver
 *   la nota de "libre" vs "partes" al principio del archivo).
 * @param {string} [args.partes] nombres de actor/demandado. Si viene esto, se
 *   usa en vez de "q" — son dos campos del sitio con SQL distinta atrás, no
 *   tiene sentido mandar los dos a la vez con el mismo texto.
 */
/**
 * Cuántas fichas se piden de una: es el tamaño de página que se le manda al
 * sitio cuando hay que filtrar de este lado. Sesenta y no veinte porque el
 * filtro descarta, y traer de a veinte obligaría a tres pedidos para llenar
 * una página de resultados.
 */
const FICHAS_POR_TANDA = 60;

/** Cuántas tandas como mucho en un mismo pedido. Ver lib/paginarFiltrado.js. */
const MAX_TANDAS = 3;

/**
 * Deja el texto en una forma que el buscador del Tribunal acepta.
 *
 * Su formulario arma una consulta SQL con lo escrito: un apóstrofe («O'Higgins»)
 * la rompe y el sitio contesta un error sin el separador "@@"; y un texto con
 * forma de SQL («SELECT * …», «--», «;») lo corta el firewall con un 403. Esos
 * signos no sirven para buscar, así que se reemplazan por un espacio: «O'Higgins»
 * se busca como «O Higgins». También se sacan las comillas, que el sitio
 * no entiende como frase (ver lib/relevancia.js).
 */
export function limpiarTextoMza(texto) {
  return String(texto || '')
    .replace(/[‘’‛´`'"“”«»;*\\<>]/g, ' ')
    .replace(/--+|\/\*|\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export async function buscarMza({ q, partes: partesForm, modo = 'todas', excluir = '', tribunal = 'SC', pagina = 1, porPagina = 20, desde = null, anioDesde = null, anioHasta = null }) {
  const partes = limpiarTextoMza(partesForm);
  const libre = partes ? '' : limpiarTextoMza(q);
  if (!libre && !partes) throw errores.consultaVacia();

  // Este buscador SOLO sabe "todas las palabras" (ver lib/relevancia.js: las
  // comillas rompen la consulta en vez de hacer frase, y el OR lo ignora),
  // así que siempre se le manda el texto pelado y los otros modos se
  // resuelven acá con lo que devolvió.
  const filtros = filtrosFormulario({ libre, partes, tribunal });
  const { total, cookie } = await armarSql(filtros);
  if (total <= 0) return { total: 0, totalFuente: 0, siguienteDesde: null, pagina, porPagina, resultados: [] };

  const hayQueFiltrar = modo === 'exacta' || String(excluir || '').trim() || anioDesde || anioHasta;
  const arranque = desde === null ? (Math.max(1, pagina) - 1) * (hayQueFiltrar ? FICHAS_POR_TANDA : porPagina) : Math.max(0, desde);

  if (!hayQueFiltrar) {
    // El sitio hace el trabajo: su paginación ya es la de los resultados.
    const html = await traerFichas({ filtros, pagina: Math.floor(arranque / porPagina) + 1, porPagina, total, cookie });
    const filas = parsearFichas(html);
    // La fuente puede informar coincidencias y devolver una página sin fichas
    // por bloqueo, cambio de HTML o paginación defectuosa. No informar cero.
    if (!filas.length && arranque < total)
      throw errores.indiceMzaFalla('la fuente informó coincidencias pero no devolvió fichas legibles');
    const todos = filas.filter(Boolean);
    const hasta = arranque + filas.length;
    return {
      total,
      totalFuente: total,
      siguienteDesde: hasta < total ? hasta : null,
      pagina,
      porPagina,
      resultados: todos,
    };
  }

  /**
   * Una tanda de fichas que empiece en la fila `offset`.
   *
   * Acá está la parte fea de este sitio: su formulario no toma un offset,
   * toma número de página (next_p) y tamaño (mostrar), y la fila de arranque
   * es (next_p-1)*mostrar. O sea que solo sabe arrancar en múltiplos del
   * tamaño de página. Como el cursor de paginarFiltrado apunta a una fila
   * cualquiera —la siguiente a la última mostrada, que rara vez cae justa—,
   * se pide la página que la contiene y se descartan las fichas de más que
   * vienen antes. Un poco de trabajo al pedo para el sitio, que es el precio
   * de no perder ni repetir resultados.
   */
  const traer = async (offset) => {
    const paginaSitio = Math.floor(offset / FICHAS_POR_TANDA) + 1;
    const sobran = offset % FICHAS_POR_TANDA;
    const html = await traerFichas({ filtros, pagina: paginaSitio, porPagina: FICHAS_POR_TANDA, total, cookie });
    // Se descartan las fichas anteriores al offset pedido: el sitio solo
    // sabe arrancar en múltiplos del tamaño de página.
    const filas = parsearFichas(html);
    if (!filas.length && offset < total)
      throw errores.indiceMzaFalla('la fuente informó coincidencias pero no devolvió fichas legibles');
    return filas.slice(sobran);
  };

  const { resultados, revisados, siguienteDesde, aflojado } = await paginarFiltrado({
    traer, desde: arranque, total, porPagina, q: partes || libre, modo, excluir, anioDesde, anioHasta, maxTandas: MAX_TANDAS,
  });

  return {
    // El sitio no sabe hacer este modo, así que su contador cuenta otra cosa:
    // se informa lo que de verdad quedó después de revisar, no una estimación.
    total: resultados.length,
    // Cuántas encontró el SITIO con esas palabras. Viaja aparte porque
    // "total" de arriba es otra cosa —las que pasaron el filtro entre las
    // que se alcanzó a mirar— y sin este número la pantalla daba a entender
    // que eso era todo lo que existe: 52 donde el sitio tiene 319.
    totalFuente: total,
    // La fila exacta donde sigue la página siguiente. Ver lib/paginarFiltrado.js.
    siguienteDesde,
    // "Parcial" quiere decir que el número de arriba es un PISO, no un
    // total, y eso pasa siempre que quede material sin mirar.
    //
    // Antes esto exigía además que ni se hubiera llenado la página, con el
    // argumento de que una página llena no es una duda sino paginación. El
    // argumento confundía dos cosas: que existan más PÁGINAS de
    // coincidencias buenas es normal, pero que el CONTADOR salga de una
    // muestra hay que decirlo igual. Con 60 filas revisadas de 319, la app
    // mostraba "52 resultados que coinciden de verdad", sin ninguna
    // advertencia, y esos 52 se leían como el total.
    totalParcial: siguienteDesde !== null,
    revisados,
    aflojado,
    pagina,
    porPagina,
    resultados,
  };
}
