/**
 * Las consultas de texto al acervo (lib/acervo.js), sin estado propio: las usa
 * la base abierta del servidor y también el hilo aparte que contesta las
 * páginas de la copia local (lib/acervoHilo.js), para que una búsqueda amplia
 * —«recurso» en SAIJ son 155.000 coincidencias— no frene al servidor entero.
 */

import { enlaceCompletoMza } from './enlacesMza.js';
import { IVSPasajes } from './pasajes.js';
/** Los enlaces relativos que quedaron del listado de Mendoza, completos (ver lib/enlacesMza.js). */
const enlaceCompleto = (l) => (l && !/^https?:\/\//i.test(l) ? enlaceCompletoMza(l) : l);


// cambia cuando cambia la estructura de la base: obliga a reimportar aunque las tandas sean las mismas
export const ESQUEMA_V = '3'; // 3: los magistrados (y los autores de Dialnet) también en el índice de texto
export const ESQUEMA = `
CREATE TABLE IF NOT EXISTS fallos(
  rid INTEGER PRIMARY KEY, id TEXT UNIQUE, fuente TEXT, corte INTEGER DEFAULT 0, provincia TEXT,
  caratula TEXT, tribunal TEXT, fecha TEXT, anio INTEGER, expediente TEXT, sumario TEXT, voces TEXT,
  magistrados TEXT, materia TEXT, linkFicha TEXT, linkFallo TEXT, tipo TEXT, marca TEXT);
CREATE INDEX IF NOT EXISTS fallos_fuente ON fallos(fuente, anio);
CREATE INDEX IF NOT EXISTS fallos_corte ON fallos(corte, anio);
-- «marca»: la base como palabra del índice (zfsaij, zfcsjn…), así el filtro por base lo hace el propio índice
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(caratula, sumario, voces, marca, magistrados, content='fallos', content_rowid='rid', tokenize='unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS meta(clave TEXT PRIMARY KEY, valor TEXT);
`;

/** El año de una fecha: «27/07/2026 - Sentencia», «2026-07-27», «julio de 2026». */
export function anioDe(fecha) {
  const t = String(fecha || '');
  const dmy = /\b\d{1,2}[/.-]\d{1,2}[/.-]((?:18|19|20)\d{2})\b/.exec(t) || /\b((?:18|19|20)\d{2})-\d{2}-\d{2}\b/.exec(t);
  if (dmy) return Number(dmy[1]);
  const sueltos = t.match(/\b(?:18|19|20)\d{2}\b/g);
  return sueltos ? Number(sueltos[sueltos.length - 1]) : null;
}

/** ¿El índice de esta base ya tiene la columna de magistrados (esquema 3)? Una base anterior sigue sirviendo mientras se arma la nueva. */
const conMagistrados = new WeakMap();
export function ftsConMagistrados(db) {
  if (!conMagistrados.has(db)) {
    let si = true;
    try { db.prepare('SELECT magistrados FROM fts LIMIT 0').all(); } catch { si = false; }
    conMagistrados.set(db, si);
  }
  return conMagistrados.get(db);
}

/* La consulta de FTS5: cada palabra por su raíz («indemniz*»), en el modo pedido. */
const VACIAS = new Set('de del la las el los un una unos unas y e o u en al a ante con sin por para que se su sus lo le les es son como mas sobre entre desde hasta segun contra ni no'.split(' '));
const plano = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function terminos(s) { return plano(s).split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 2 && !VACIAS.has(w)); }
// En frase exacta no se pueden quitar conectores: «contaminación del suelo»
// no equivale a la secuencia «contaminación suelo». FTS5 debe recibir todos
// los tokens, en orden, para que la frase consultada exista literalmente.
function terminosDeFrase(s) { return plano(s).split(/[^a-z0-9ñ]+/).filter(Boolean); }
/*
 * El plural baja al singular ANTES de armar el prefijo. Sin esto, «daños
 * morales» buscaba «danos*» y «morales*», que no alcanzan a «daño» ni «moral»:
 * 184 resultados contra 5.580 de «daño moral», para lo mismo.
 * jueces→juez, morales→moral, razones→razon, daños→daño.
 */
function singular(w) {
  if (w.length <= 3) return w;
  if (/ces$/.test(w)) return w.slice(0, -3) + 'z';
  if (/[lnrdjzy]es$/.test(w) && w.length > 5 || /yes$/.test(w) && w.length > 4) return w.slice(0, -2);
  if (/[^s]s$/.test(w) && w.length > 4) return w.slice(0, -1);
  return w;
}
/*
 * De las palabras largas se quita sólo la vocal final (género: «arsénico»,
 * «arsénica»). Antes se cortaban dos letras y «arsénico» buscaba «arseni*»,
 * que trae a todos los que se llaman Arsenio: en Mendoza eran 10 de 11
 * resultados. El plural ya lo resolvió singular().
 */
const raiz = (w) => { const s = singular(w); return s.length > 7 && /[aeo]$/.test(s) ? s.slice(0, -1) : s; };
/*
 * Nombres de magistrados. Buscar «aida kemelmajer» tiene que traer los fallos
 * que firmó, aunque la ficha diga sólo «Kemelmajer Romano Bohm»: si cada
 * palabra buscada es un apellido que figura entre los magistrados (o un nombre
 * de pila), también vale el apellido en el campo de los magistrados.
 * «derecho romano» no: «derecho» no es un apellido de nadie.
 */
const NOMBRES_DE_PILA = new Set(('aida ada adela adriana alberto alejandra alejandro alicia ana andrea angel angela antonio armando beatriz carlos carmen carolina cecilia claudia cristina daniel daniela david diana diego eduardo elena elsa enrique ernesto estela eugenia eva federico fernanda fernando francisco gabriel gabriela graciela guillermo gustavo hector horacio hugo ines irma isabel jaime javier jorge jose josefina juan julia julio laura leonardo lidia lorena lucia luis manuel marcela marcelo marcos maria mariana mario marta martin miguel monica nelly norma oscar pablo patricia pedro rafael raul ricardo roberto rodolfo rosa ruben sandra santiago sergio silvia susana teresa tomas valeria veronica victor').split(' '));
const NO_SON_APELLIDOS = new Set(['autor', 'autores', 'dres', 'dras', 'doctor', 'doctora', 'juez', 'jueza', 'ministro', 'ministra', 'conjuez', 'presidente', 'vocal', 'firmado']);
/** Los apellidos de los magistrados de una base abierta (se calculan una vez por base). */
const apellidosDe = new WeakMap();
export function apellidos(db) {
  if (apellidosDe.has(db)) return apellidosDe.get(db);
  const set = new Set();
  try {
    for (const { magistrados } of db.prepare("SELECT DISTINCT magistrados FROM fallos WHERE magistrados IS NOT NULL AND magistrados <> ''").iterate())
      for (const w of plano(magistrados).split(/[^a-z0-9ñ]+/)) if (w.length >= 3 && !VACIAS.has(w) && !NO_SON_APELLIDOS.has(w)) set.add(w);
  } catch { /* base sin esa columna */ }
  apellidosDe.set(db, set);
  return set;
}
export function consultaFts(q, modo = 'todas', excluir = '', apellidosConocidos = null) {
  const ts = modo === 'exacta' ? terminosDeFrase(q) : terminos(q);
  if (!ts.length) return null;
  let expr;
  if (modo === 'exacta') expr = `"${ts.join(' ')}"`;
  else expr = ts.map((w) => `"${raiz(w)}"*`).join(modo === 'alguna' ? ' OR ' : ' AND ');
  // La expansión por apellido es útil en búsquedas normales, pero rompería
  // el contrato de frase exacta al añadir coincidencias que sólo están en
  // el campo «magistrados».
  if (modo !== 'exacta' && apellidosConocidos && ts.length <= 5) {
    const deApellido = ts.filter((w) => apellidosConocidos.has(w) && !NOMBRES_DE_PILA.has(w));
    if (deApellido.length && ts.every((w) => apellidosConocidos.has(w) || NOMBRES_DE_PILA.has(w)))
      expr = `(${expr}) OR (magistrados : (${deApellido.map((w) => `"${w}"`).join(' OR ')}))`;
  }
  const fuera = terminos(excluir);
  if (fuera.length) expr = `(${expr}) NOT (${fuera.map((w) => `"${raiz(w)}"*`).join(' OR ')})`;
  return expr;
}

/*
 * Qué parte del acervo responde por cada base del buscador. Las provinciales
 * suman lo que SAIJ publica de su provincia (los tribunales locales que SAIJ
 * recoge); la Corte es lo de SAIJ marcado como de la Corte.
 */
export const PROVINCIA_DE_BASE = {
  mendoza: 'Mendoza', scba: 'Buenos Aires', caba: 'Ciudad Autónoma de Buenos Aires',
  santafe: 'Santa Fe', rionegro: 'Río Negro', catamarca: 'Catamarca',
  cordoba: 'Córdoba', entrerrios: 'Entre Ríos', neuquen: 'Neuquén',
  tucuman: 'Tucumán', chaco: 'Chaco', corrientes: 'Corrientes',
  buenosaires: 'Buenos Aires', caba_saij: 'Ciudad Autónoma de Buenos Aires',
  catamarca_saij: 'Catamarca', chubut_saij: 'Chubut', formosa: 'Formosa',
  jujuy_saij: 'Jujuy', lapampa: 'La Pampa', larioja: 'La Rioja',
  mendoza_saij: 'Mendoza', misiones: 'Misiones', rionegro_saij: 'Río Negro',
  salta: 'Salta', sanjuan: 'San Juan', sanluis: 'San Luis',
  santacruz_saij: 'Santa Cruz', santafe_saij: 'Santa Fe',
  santiagodelestero: 'Santiago del Estero', tierradelfuego: 'Tierra del Fuego'
};
/* El selector de tribunal de Mendoza (SC, CC, CT), por el nombre del tribunal que trae cada ficha. */
/*
 * Las opciones de tribunal de cada base (las mismas del buscador), como
 * condición sobre el nombre del tribunal guardado. Una opción que falte acá
 * no filtra nada y devuelve el mismo número que «Todos los tribunales»: así
 * pasaba con la Cámara de Familia de Mendoza (CF).
 */
const TU = "upper(coalesce(f.tribunal, ''))";
const TRIBUNAL_DE = {
  mendoza: { SC: `${TU} LIKE '%SUPREMA%'`, CC: `${TU} LIKE '%CIVIL%'`, CT: `${TU} LIKE '%TRABAJO%'`, CF: `${TU} LIKE '%MARA%FAMILIA%'` },
  rionegro: { STJ: `(${TU} LIKE '%SUPERIOR%' OR ${TU} LIKE 'STJ%')`, CJ: `NOT (${TU} LIKE '%SUPERIOR%' OR ${TU} LIKE 'STJ%')` },
};
/* Chubut separa sentencias y sumarios: en el acervo es el tipo del renglón. */
const TIPO_CHUBUT = { sentencias: ['fallo', 'sentencia'], fallos: ['fallo', 'sentencia'], sumarios: ['sumario'] };
/* Los «tipos» de SAIJ (sumarios, fallos, doctrina…): lo que el acervo guarda de SAIJ es sólo jurisprudencia, en sumarios y fallos. */
const TIPO_SAIJ = { sumarios: ['sumario'], fallos: ['fallo'], todo: ['sumario', 'fallo'] };

/**
 * Una página de resultados de una base, con el total EXACTO de coincidencias
 * (no una muestra) y el cursor de la siguiente: la posición en la lista
 * ordenada por relevancia. El orden es estable (relevancia y, a igualdad, el
 * número de fila), así que pasar de página no repite ni saltea nada. Donde se
 * juntan dos orígenes (Mendoza y lo de SAIJ de Mendoza), los duplicados exactos
 * —la misma carátula, fecha y texto— cuentan una sola vez.
 */
/*
 * Filtro por instancia para las bases que no tienen tribunales propios (los de
 * Mendoza, por ejemplo): se deduce del nombre del tribunal. LIKE de SQLite no
 * distingue mayúsculas sólo en ASCII, por eso «%mara%» en vez de «cámara».
 */
const T = "coalesce(f.tribunal, '')";
// Los códigos de la SCBA (JUBA): «CC0002 AZ» Cámara Civil y Comercial, «TC0001» Casación, «TT0001» Tribunal del Trabajo
const COD = (pre) => pre.map((p) => `${T} GLOB '${p}[0-9][0-9][0-9]*'`).join(' OR ');
const ES_CAMARA = `(${T} LIKE '%mara%' OR ${T} LIKE '%casaci%' OR ${T} LIKE '%apelaci%' OR ${COD(['CC', 'CP', 'CA', 'CL', 'CG', 'TC'])})`;
const ES_CORTE = `(${COD(['SC'])} OR ${T} LIKE '%corte%' OR ${T} LIKE '%suprema%' OR ${T} LIKE '%superior tribunal%' OR ${T} LIKE '%tribunal superior%' OR ${T} LIKE 'stj%' OR ${T} LIKE 'tsj%')`;
const ES_PRIMERA = `(${COD(['TT', 'TF', 'TO', 'TR', 'JC', 'JL', 'JF', 'JP', 'JG', 'JU'])} OR ${T} LIKE '%juzgado%' OR ${T} LIKE '%juez%' OR ${T} LIKE '%primera instancia%' OR ${T} LIKE '%1ra%' OR ${T} LIKE '%instancia%nica%' OR ${T} LIKE '%tribunal oral%' OR ${T} LIKE '%tribunal de juicio%' OR ${T} LIKE '%colegiado%' OR ${T} LIKE '%tribunal de familia%' OR ${T} LIKE '%tribunal del trabajo%' OR ${T} LIKE '%tribunal de trabajo%' OR ${T} LIKE '%tribunal en lo criminal%')`;
export const INSTANCIAS = {
  corte: `(${ES_CORTE} AND NOT ${ES_CAMARA})`,
  camara: ES_CAMARA,
  primera: `(${ES_PRIMERA} AND NOT ${ES_CAMARA} AND NOT ${ES_CORTE})`,
};

/* Un fallo con varios sumarios es un solo resultado. Si el sumario de la fila elegida no tiene lo
   buscado y el de otra fila del mismo fallo sí, se muestra ése: es el pasaje que lo hizo aparecer. */
function tieneLoBuscado(texto, q, modo) {
  try { return Boolean(texto) && IVSPasajes.coincidencias(String(texto), q, { modo, tope: 1 }).length > 0; } catch { return false; }
}
function conMejorSumario(r, mejor, q, modo) {
  if (!mejor || mejor === r.sumario || tieneLoBuscado(r.sumario, q, modo) || !tieneLoBuscado(mejor, q, modo)) return r;
  return { ...r, sumario: mejor, tipoExtracto: 'Sumario de este fallo' };
}

export function paginaEn(db, base, q, { modo = 'todas', excluir = '', anioDesde = null, anioHasta = null, provincia = '', tribunal = '', variantes = [], desde = 0, porPagina = 20, rapida = false, soloConteo = false, sumarios = false, instancia = '' } = {}) {
  const mag = ftsConMagistrados(db);
  // Calcular todos los apellidos obliga a recorrer la tabla completa (cientos
  // de miles de filas). No hacerlo en cada primera búsqueda temática de cada
  // hilo: sólo se necesita para expandir consultas con un nombre de pila.
  // La búsqueda normal sigue incluyendo magistrados en FTS5.
  const ts = terminos(q);
  const tieneNombreDePila = ts.length <= 5 && ts.some((w) => NOMBRES_DE_PILA.has(w));
  const principal = consultaFts(q, modo, excluir, mag && tieneNombreDePila ? apellidos(db) : null);
  if (!principal) return { total: 0, resultados: [], siguienteDesde: null };

  // La búsqueda local debe conservar las mismas formas equivalentes que la
  // consulta en vivo, cualquiera sea la fuente. Si se omiten, una caída del
  // origen reduce la cobertura justo cuando entra en juego el acervo.
  // Un único MATCH combinado mantiene total, ranking, deduplicación y cursor
  // coherentes; concatenar páginas de búsquedas distintas rompería todo eso.
  const equivalentes = Array.isArray(variantes)
    ? [...new Set(variantes.filter((v) => typeof v === 'string' && v.trim().length <= 100 && v.trim())
      .map((v) => v.trim()).filter((v) => v.toLowerCase() !== String(q).trim().toLowerCase()))].slice(0, 4)
    : [];
  const expresiones = [principal, ...equivalentes.map((v) => consultaFts(v, modo, excluir, null)).filter(Boolean)];
  const expr = expresiones.length === 1 ? principal : expresiones.map((x) => `(${x})`).join(' OR ');
  const prov = PROVINCIA_DE_BASE[base];
  const junta = Boolean(prov && base !== 'saij');
  // SAIJ publica el mismo sumario con más de un id, y Mendoza o la SCBA un renglón por sumario de cada fallo: se cuenta una sola vez
  // el filtro de tipo (sumarios / fallos / doctrina…) de SAIJ: la copia no tiene doctrina, legislación ni dictámenes, y no debe contestar con otra cosa
  // «Sumarios»: cada sumario es un resultado propio, también los varios de un mismo fallo (ver la clave, más abajo)
  if (sumarios && (base === 'saij' || base === 'csjn')) tribunal = 'sumarios';
  if ((base === 'saij' || base === 'csjn') && !tribunal) tribunal = 'todo'; // fallos primero; sumarios de respaldo
  const tiposSaij = (base === 'saij' || base === 'csjn') && tribunal ? TIPO_SAIJ[tribunal] || (tribunal in { doctrina: 1, legislacion: 1, dictamenes: 1 } ? [] : null) : null;
  if (tiposSaij && !tiposSaij.length) return { total: 0, resultados: [], siguienteDesde: null };
  const marcas = base === 'csjn' ? ['csjn'] : [base, ...(junta ? ['saij'] : [])];
  const priorizaFallos = !sumarios && (base === 'saij' || base === 'csjn' || junta) && (!tribunal || tribunal === 'todo');
  const args = [`(${expr}) AND (${marcas.map((m) => `marca : zf${m}`).join(' OR ')})`];
  const donde = [];
  if (base === 'csjn') donde.push("(f.corte = 1 OR f.fuente = 'csjn')");
  else if (junta) { donde.push("(f.fuente = ? OR (f.fuente = 'saij' AND f.provincia = ?))"); args.push(base, prov); }
  else { donde.push('f.fuente = ?'); args.push(base); }
  if (anioDesde) { donde.push('f.anio >= ?'); args.push(Number(anioDesde)); }
  if (anioHasta) { donde.push('f.anio <= ?'); args.push(Number(anioHasta)); }
  if (provincia) { donde.push('f.provincia = ?'); args.push(provincia); }
  if (tiposSaij) {
    if (tribunal === 'todo') {
      // Las filas antiguas sin tipo siguen consultables mientras se renueva el acervo.
      donde.push(`(f.tipo IN (${tiposSaij.map(() => '?').join(',')}) OR f.tipo IS NULL)`);
      args.push(...tiposSaij);
    } else {
      donde.push(`f.tipo IN (${tiposSaij.map(() => '?').join(',')})`);
      args.push(...tiposSaij);
    }
  }
  const trib = TRIBUNAL_DE[base]?.[tribunal];
  // Aplicar el tribunal a TODO el conjunto, también a los fallos mendocinos de SAIJ.
  // Sin esta condición, SAIJ eludía el filtro SC/CC/CT y contaminaba los resultados.
  // Un tribunal no informado no permite atribuir el fallo a un fuero específico.
  if (trib) donde.push(trib);
  if (base === 'chubut' && TIPO_CHUBUT[tribunal]) {
    donde.push(`coalesce(f.tipo, '') IN (${TIPO_CHUBUT[tribunal].map(() => '?').join(',')})`);
    args.push(...TIPO_CHUBUT[tribunal]);
  }
  // Instancia (Corte, Cámaras, primera instancia), deducida del nombre del tribunal; ver INSTANCIAS
  if (INSTANCIAS[instancia]) donde.push(INSTANCIAS[instancia]);
  const contenido = "coalesce(lower(trim(f.caratula)), '') || '|' || coalesce(f.fecha, '') || '|' || substr(coalesce(f.sumario, f.id), 1, 80)";
  if (sumarios) {
    // Sólo renglones con sumario propio: no las sentencias completas ni las fichas de fallo de SAIJ (que repiten su sumario).
    donde.push("f.sumario IS NOT NULL AND length(trim(f.sumario)) > 40 AND coalesce(f.tipo, '') NOT IN ('fallo', 'sentencia')");
  }
  const porFallo = "lower(trim(f.caratula)) || '|' || coalesce(f.fecha, '') || '|' || coalesce(lower(trim(f.tribunal)), '')";
  let clave = `CASE WHEN f.fuente <> 'saij' AND coalesce(nullif(trim(f.linkFallo), ''), nullif(trim(f.linkFicha), '')) IS NOT NULL THEN coalesce(nullif(trim(f.linkFallo), ''), trim(f.linkFicha))
    WHEN coalesce(trim(f.caratula), '') <> '' THEN ${porFallo} ELSE ${contenido} END`;
  // Con «sumarios» se agrupan sólo los repetidos de verdad (SAIJ publica el mismo sumario con más de un id), no los sumarios distintos de un fallo.
  if (sumarios) clave = contenido;
  // El total exacto de fallos únicos no necesita calcular BM25, ordenar
  // todos los resultados ni devolver sus textos. Es la segunda fase de
  // búsqueda: se cuenta sobre TODO el acervo, nunca sobre 20 fichas.
  if (soloConteo) {
    const r = db.prepare(`SELECT count(DISTINCT ${clave}) AS n
      FROM fts JOIN fallos f ON f.rid = fts.rowid
      WHERE fts MATCH ? AND ${donde.join(' AND ')}`).get(...args);
    return { total: Number(r?.n || 0), resultados: [],
      totalPendiente: false, soloConteo: true, siguienteDesde: null };
  }

  // Dos fases: la vista rápida muestra fallos reales sin el costoso
  // count(*) OVER() + GROUP BY + orden global. El total EXACTO se calcula
  // luego, en otra petición. Nunca anunciar el tamaño de la muestra como total.
  if (rapida && Number(desde) === 0) {
    const n = Math.min(100, Math.max(1, Number(porPagina) || 20));
    // Se explora un pequeño lote por FTS5. LIMIT evita recorrer cientos de
    // miles de coincidencias sólo para mostrar las primeras fichas.
    const pesoTipo = priorizaFallos ? "CASE WHEN f.tipo = 'sumario' THEN 1 ELSE 0 END," : '';
    const candidatos = db.prepare(`SELECT f.*, ${clave} AS claveRapida
      FROM fts JOIN fallos f ON f.rid = fts.rowid
      WHERE fts MATCH ? AND ${donde.join(' AND ')}
      ORDER BY ${pesoTipo} bm25(fts, 4.0, 1.0, 2.0, 0.0${mag ? ', 1.0' : ''}), f.rid
      LIMIT ?`).all(...args, Math.max(120, n * 6));
    const vistos = new Set(), filas = [];
    for (const f of candidatos) {
      if (vistos.has(f.claveRapida)) continue;
      vistos.add(f.claveRapida);
      filas.push(f);
      if (filas.length >= n) break;
    }
    // el sumario del mismo fallo que tiene lo buscado, entre los candidatos ya leídos
    const hermanos = new Map();
    if (!sumarios) for (const f of candidatos) if (f.sumario && tieneLoBuscado(f.sumario, q, modo) && !hermanos.has(f.claveRapida)) hermanos.set(f.claveRapida, f.sumario);
    const resultados = filas.map((f) => {
      const r = { id: f.id, caratula: f.caratula, tribunal: f.tribunal, fecha: f.fecha,
        expediente: f.expediente, sumario: f.sumario,
        voces: f.voces ? f.voces.split(' · ') : undefined,
        magistrados: f.magistrados, materia: f.materia,
        linkFicha: enlaceCompleto(f.linkFicha), linkFallo: enlaceCompleto(f.linkFallo), tipo: f.tipo,
        ...(priorizaFallos && f.tipo === 'sumario' ? { esSumarioRespaldo: true } : {}),
        ...(f.tipo === 'fallo' && f.sumario ? { tipoExtracto: 'Sumario asociado; no es el texto íntegro del fallo' } : {}),
        desdeAcervo: true };
      for (const k of Object.keys(r)) if (r[k] == null) delete r[k];
      return conMejorSumario(r, hermanos.get(f.claveRapida), q, modo);
    });
    return { total: null, totalPendiente: true, resultados, siguienteDesde: null };
  }

  // MATERIALIZED: bm25() sólo vale dentro de la consulta al índice, y así SQLite no la «aplana» hacia afuera.
  // Una fila por clave: la de mejor relevancia (SQLite devuelve con min() la fila de ese mínimo).
  // la clave de «el mismo resultado» (lib/claveFallo.js): un resultado por fallo. Un fallo con varios sumarios es UN resultado
  // (se muestra el de mejor coincidencia); el enlace manda donde cada fallo tiene el suyo, y en SAIJ (cuyos enlaces son uno por sumario) la carátula, la fecha y el tribunal.

  const coinciden = `SELECT f.rid AS rid, f.tipo AS tipo, bm25(fts, 4.0, 1.0, 2.0, 0.0${mag ? ', 1.0' : ''}) AS rel, ${clave} AS clave
    FROM fts JOIN fallos f ON f.rid = fts.rowid WHERE fts MATCH ? AND ${donde.join(' AND ')}`;
  const unicos = priorizaFallos
    ? `WITH m AS MATERIALIZED (${coinciden}), ordenados AS (
        SELECT rid, rel, tipo, clave,
          row_number() OVER (PARTITION BY clave
            ORDER BY CASE WHEN tipo = 'sumario' THEN 1 ELSE 0 END, rel, rid) AS rn,
          first_value(rid) OVER (PARTITION BY clave ORDER BY rel, rid) AS mejor
        FROM m
      ), u AS (
        SELECT rid, rel, CASE WHEN tipo = 'sumario' THEN 1 ELSE 0 END AS prioridad, mejor
        FROM ordenados WHERE rn = 1
      )`
    : `WITH m AS MATERIALIZED (${coinciden}), u AS (
        SELECT rid, min(rel) AS rel, 0 AS prioridad, rid AS mejor FROM m GROUP BY clave
      )`;
  const pos = Math.max(0, Number(desde) || 0), n = Math.min(100, Math.max(1, Number(porPagina) || 20));
  // el total sale de la misma pasada (count() OVER), sin recorrer el índice dos veces
  const filas = db.prepare(`${unicos} SELECT f.*, count(*) OVER () AS total_, (SELECT g.sumario FROM fallos g WHERE g.rid = u.mejor) AS sumarioMejor_
    FROM u JOIN fallos f ON f.rid = u.rid ORDER BY u.prioridad, u.rel, u.rid LIMIT ? OFFSET ?`).all(...args, n, pos);
  const total = filas.length ? filas[0].total_ : db.prepare(`${unicos} SELECT count(*) AS n FROM u`).get(...args).n;
  const resultados = filas.map((f) => {
    const r = { id: f.id, caratula: f.caratula, tribunal: f.tribunal, fecha: f.fecha, expediente: f.expediente, sumario: f.sumario,
      voces: f.voces ? f.voces.split(' · ') : undefined, magistrados: f.magistrados, materia: f.materia, linkFicha: enlaceCompleto(f.linkFicha), linkFallo: enlaceCompleto(f.linkFallo), tipo: f.tipo,
      ...(priorizaFallos && f.tipo === 'sumario' ? { esSumarioRespaldo: true } : {}),
      ...(f.tipo === 'fallo' && f.sumario ? { tipoExtracto: 'Sumario asociado; no es el texto íntegro del fallo' } : {}),
      desdeAcervo: true };
    for (const k of Object.keys(r)) if (r[k] == null) delete r[k];
    return sumarios ? r : conMejorSumario(r, f.sumarioMejor_, q, modo);
  });
  return { total, resultados, siguienteDesde: pos + filas.length < total ? pos + filas.length : null };
}
