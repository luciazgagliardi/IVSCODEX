/**
 * El ACERVO: la copia propia y grande de las bases (SAIJ casi entero —sus
 * sumarios con texto y las fichas de sus fallos—, más el respaldo de las
 * demás), para que Buscar siga andando aunque un sitio oficial no responda.
 *
 * Son cientos de miles de fallos: no se cargan en memoria como el respaldo
 * (lib/indice.js). Viven en una base SQLite con índice de texto completo
 * (FTS5, sin acentos), en el disco de datos del servidor, y se consulta ahí.
 *
 * De dónde sale: scripts/cosecharSaij.mjs baja SAIJ por tramos y
 * scripts/armarAcervo.mjs lo junta en tandas comprimidas
 * (acervo-datos/<fuente>-NNN.jsonl.gz + manifiesto.json). Esas tandas viajan
 * con el servidor (rama «acervo» del repositorio, ver el flujo de Azure) y,
 * cuando cambia la versión del manifiesto, se importan a la base al arrancar,
 * de fondo: mientras tanto se sigue usando la base anterior o el respaldo.
 *
 * Si este Node no trae SQLite (node:sqlite, desde Node 22.5), el acervo
 * queda apagado y todo sigue como antes.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { adquirirCandado } from './acervoCandado.js';
import { rutaTemporalImportacion, rutaCopiaLectura, rutaCopiaTemporal } from './acervoArchivos.js';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { DIR_DATOS, DIR_INDICE } from '../config.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
export const DIR_TANDAS = process.env.DIR_ACERVO_DATOS ? path.resolve(process.env.DIR_ACERVO_DATOS) : path.join(aqui, '..', 'acervo-datos');
const DIR_BASE = process.env.DIR_ACERVO ? path.resolve(process.env.DIR_ACERVO) : path.join(DIR_DATOS, 'acervo');
// lo que el propio servidor cosecha (lib/cosechaCaba.js): un renglón por fallo, y se vuelve a sumar en cada versión nueva
const DIR_COSECHAS = path.join(DIR_BASE, 'cosechas');

let sqlite = null, db = null, archivoActivo = null, estado = { activo: false, version: null, conteos: {}, importando: false, error: null };
async function modulo() {
  if (sqlite !== null) return sqlite;
  try {
    const original = process.emitWarning;
    // node:sqlite avisa que es experimental en cada arranque: no hace falta en el registro
    process.emitWarning = (w, ...r) => (String(w).includes('SQLite') ? undefined : original.call(process, w, ...r));
    sqlite = await import('node:sqlite');
    process.emitWarning = original;
  } catch { sqlite = false; }
  return sqlite;
}


function abrir(archivo) {
  const d = new sqlite.DatabaseSync(archivo);
  // No ejecutar DDL al abrir una base compartida: varias instancias pueden
  // arrancar a la vez. El esquema ya lo creó y validó el importador.
  const modo = d.prepare('PRAGMA journal_mode').get()?.journal_mode;
  if (modo !== 'wal') d.exec('PRAGMA journal_mode=WAL');
  d.exec('PRAGMA synchronous=NORMAL');
  return d;
}
const leerManifiesto = () => { try { return JSON.parse(fs.readFileSync(path.join(DIR_TANDAS, 'manifiesto.json'), 'utf8')); } catch { return null; } };

function punteroAcervo() {
  try { return JSON.parse(fs.readFileSync(path.join(DIR_BASE, 'acervo-activo.json'), 'utf8')); }
  catch { return null; }
}
function rutaAcervo(man) {
  const p = punteroAcervo();
  if (man && p?.version === man.version && typeof p.archivo === 'string' &&
      path.basename(p.archivo) === p.archivo && /^acervo-[a-zA-Z0-9._-]+-[a-f0-9-]+\.db$/.test(p.archivo)) {
    const candidato = path.join(DIR_BASE, p.archivo);
    if (fs.existsSync(candidato)) return candidato;
  }
  return path.join(DIR_BASE, 'acervo.db'); // migración desde la base anterior
}
function metadatosValidos(archivo, version) {
  let lectura;
  try {
    lectura = new sqlite.DatabaseSync(archivo, { readOnly: true });
    const integridad = lectura.prepare('PRAGMA quick_check').all();
    if (integridad.length !== 1 || integridad[0].quick_check !== 'ok') return null;
    const meta = lectura.prepare('SELECT clave, valor FROM meta WHERE clave IN (?, ?)').all('version', 'esquema');
    const m = Object.fromEntries(meta.map((x) => [x.clave, x.valor]));
    if (m.version !== version || m.esquema !== ESQUEMA_V) return null;
    return m;
  } catch { return null; }
  finally { try { lectura?.close(); } catch { /* ya cerrada */ } }
}

/** Si otra instancia publicó una versión nueva, cambiar a su archivo inmutable. */
function sincronizarAcervoPublicado() {
  const p = punteroAcervo();
  if (!p || typeof p.archivo !== 'string' || path.basename(p.archivo) !== p.archivo) return;
  const destino = path.join(DIR_BASE, p.archivo);
  if (destino === archivoActivo || !metadatosValidos(destino, p.version)) return;
  const nueva = abrir(destino);
  try { db?.close(); } catch { /* ya cerrada */ }
  db = nueva;
  archivoActivo = destino;
  const meta = db.prepare('SELECT clave, valor FROM meta WHERE clave IN (?, ?)').all('version', 'esquema');
  const valores = Object.fromEntries(meta.map((x) => [x.clave, x.valor]));
  const conteos = JSON.parse(db.prepare("SELECT valor FROM meta WHERE clave = 'conteos'").get()?.valor || '{}');
  estado = { ...estado, activo: true, version: valores.version, esquema: valores.esquema, conteos, importando: false, error: null };
  archivoLectura = null;
  generacion++;
  recordadas.clear();
}

/** Abre la versión publicada del acervo; nunca sustituye un SQLite que otra instancia puede estar leyendo. */
export async function prepararAcervo({ esperar = false } = {}) {
  if (!(await modulo())) { estado.error = 'Este Node no trae SQLite (node:sqlite)'; return estado; }
  await fsp.mkdir(DIR_BASE, { recursive: true });
  const man = leerManifiesto();
  const actual = rutaAcervo(man);
  if (!db && fs.existsSync(actual)) {
    try {
      db = abrir(actual);
      archivoActivo = actual;
      const m = db.prepare('SELECT valor FROM meta WHERE clave = ?');
      const esquema = m.get('esquema')?.valor || null;
      const sirve = esquema === ESQUEMA_V || esquema === '2';
      estado = { ...estado, activo: sirve, esquema, version: sirve ? (m.get('version')?.valor || null) : null, conteos: sirve ? JSON.parse(m.get('conteos')?.valor || '{}') : {} };
      if (sirve && (!man || (man.version === estado.version && esquema === ESQUEMA_V))) {
        const liberar = await adquirirCandado(path.join(DIR_BASE, '.acervo.lock'), { version: estado.version });
        try {
          const rutaActual = rutaAcervo(man);
          if (rutaActual !== archivoActivo && fs.existsSync(rutaActual)) {
            try { db.close(); } catch { /* ya cerrada */ }
            db = abrir(rutaActual); archivoActivo = rutaActual;
            const meta = db.prepare('SELECT valor FROM meta WHERE clave = ?');
            estado = { ...estado, version: meta.get('version')?.valor || null, esquema: meta.get('esquema')?.valor || null,
              conteos: JSON.parse(meta.get('conteos')?.valor || '{}'), activo: true };
          }
          completarAnios();
          await sumarIndiceGuardado();
          await sumarCosechasNuevas();
        } finally { await liberar(); }
      }
      if (esquema === ESQUEMA_V && (!man || man.version === estado.version)) copiarParaLeer();
    } catch (e) { estado.error = e.message; db = null; archivoActivo = null; }
  }
  if (man && (man.version !== estado.version || estado.esquema !== ESQUEMA_V) && !estado.importando) {
    const tarea = importar(man).catch((e) => { estado.error = `importación: ${e.message}`; estado.importando = false; });
    if (esperar) await tarea;
  }
  return estado;
}

/** Comprueba que el volumen persistente puede crear archivos SQLite nuevos.
 * Una base anterior legible no demuestra que el directorio todavía admita
 * escrituras (permisos heredados, cuota llena o montaje de solo lectura).
 */
async function comprobarDirectorioImportacion() {
  await fsp.mkdir(DIR_BASE, { recursive: true, mode: 0o700 });
  try { await fsp.chmod(DIR_BASE, 0o700); } catch (e) {
    // Si el volumen no permite corregir permisos, el test SQLite que sigue
    // devuelve el error real sin tocar la base activa.
    if (!['EPERM', 'EACCES', 'EROFS'].includes(e?.code)) throw e;
  }
  const stat = await fsp.stat(DIR_BASE);
  if (!stat.isDirectory()) throw new Error(`la ruta del acervo no es un directorio: ${DIR_BASE}`);
  let libre = null;
  try {
    const espacio = await fsp.statfs(DIR_BASE);
    libre = Number(espacio.bavail) * Number(espacio.bsize);
  } catch { /* statfs puede no estar disponible en todos los hostings */ }
  const prueba = path.join(DIR_BASE, `.acervo-escritura-${randomUUID()}.db`);
  let temporal;
  try {
    temporal = new sqlite.DatabaseSync(prueba);
    temporal.exec('CREATE TABLE prueba_escritura (id INTEGER PRIMARY KEY)');
    temporal.close();
    temporal = null;
    await fsp.rm(prueba, { force: true });
    return { libre };
  } catch (e) {
    try { temporal?.close(); } catch { /* ya cerrada */ }
    await fsp.rm(prueba, { force: true }).catch(() => {});
    const bytes = Number.isFinite(libre) ? `; espacio libre: ${libre} bytes` : '';
    throw new Error(`SQLite no puede crear una base nueva en ${DIR_BASE}${bytes}: ${e.message}`);
  }
}

/** Un único importador entre todas las instancias de Azure; cada versión se publica en un archivo inmutable. */
async function limpiarTemporalesImportacion() {
  const archivos = await fsp.readdir(DIR_BASE);
  const temporales = archivos.filter((nombre) =>
    /^acervo-[a-zA-Z0-9._-]+-\d+-[a-f0-9-]+\.db\.tmp(?:-(?:wal|shm))?$/.test(nombre));
  for (const nombre of temporales)
    await fsp.rm(path.join(DIR_BASE, nombre), { force: true });
}

/** Un único importador entre todas las instancias de Azure; cada versión se publica en un archivo inmutable. */
async function importar(man) {
  estado.importando = true;
  const t0 = Date.now();
  const liberar = await adquirirCandado(path.join(DIR_BASE, '.acervo.lock'), { version: man.version });
  let temporalEnTrabajo = null;
  try {
    await limpiarTemporalesImportacion();
    // La base anterior puede seguir leyéndose, pero la publicación nueva
    // necesita crear otro archivo en el mismo volumen persistente.
    await comprobarDirectorioImportacion();
    // Otra instancia pudo terminar la misma importación mientras esperábamos el lock.
    const puntero = punteroAcervo();
    const publicada = puntero?.version === man.version && typeof puntero.archivo === 'string' &&
      path.basename(puntero.archivo) === puntero.archivo ? path.join(DIR_BASE, puntero.archivo) : null;
    if (publicada && metadatosValidos(publicada, man.version)) {
      if (db) { try { db.close(); } catch { /* ya cerrada */ } }
      db = abrir(publicada); archivoActivo = publicada;
      const meta = db.prepare('SELECT clave, valor FROM meta WHERE clave IN (?, ?)').all('version', 'esquema');
      const valores = Object.fromEntries(meta.map((x) => [x.clave, x.valor]));
      const conteos = JSON.parse(db.prepare("SELECT valor FROM meta WHERE clave = 'conteos'").get()?.valor || '{}');
      estado = { ...estado, activo: true, esquema: valores.esquema, version: valores.version, conteos, importando: false, error: null };
      archivoLectura = null; generacion++;
      await volverASumarCosechas();
      await sumarIndiceGuardado();
      copiarParaLeer();
      return;
    }

    const nueva = rutaTemporalImportacion(DIR_BASE, man.version);
    temporalEnTrabajo = nueva;
    for (const f of [nueva, `${nueva}-wal`, `${nueva}-shm`]) await fsp.rm(f, { force: true });
    const { conteos } = await new Promise((ok, mal) => {
      const w = new Worker(new URL('./acervoImportar.js', import.meta.url), { workerData: { man, dirTandas: DIR_TANDAS, nueva } });
      let errorWorker = null;
      w.once('message', ok);
      w.once('error', (e) => { errorWorker = e; });
      w.once('exit', (c) => {
        if (errorWorker) mal(errorWorker);
        else if (c) mal(new Error(`el armado terminó con código ${c}`));
      });
    });
    const info = await fsp.stat(nueva);
    if (!info.isFile() || info.size < 4096) throw new Error('SQLite temporal ausente o incompleto');
    if (!metadatosValidos(nueva, man.version)) throw new Error('SQLite temporal no superó la comprobación de integridad');
    if (leerManifiesto()?.version !== man.version) {
      await fsp.rm(nueva, { force: true });
      estado.importando = false;
      return;
    }

    // No se reemplaza acervo.db ni se borran sus archivos WAL/SHM: otra
    // instancia puede seguir leyendo la versión anterior. Se publica un
    // archivo inmutable y luego se cambia el puntero de forma atómica.
    const segura = String(man.version).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
    const destino = path.join(DIR_BASE, `acervo-${segura}-${randomUUID()}.db`);
    await fsp.rename(nueva, destino);
    temporalEnTrabajo = null;
    if (db) { try { db.close(); } catch { /* ya cerrada */ } }
    db = abrir(destino);
    archivoActivo = destino;
    const temporalPuntero = path.join(DIR_BASE, `acervo-activo-${randomUUID()}.tmp`);
    await fsp.writeFile(temporalPuntero, JSON.stringify({ version: man.version, archivo: path.basename(destino) }), { mode: 0o600 });
    await fsp.rename(temporalPuntero, path.join(DIR_BASE, 'acervo-activo.json'));

    archivoLectura = null;
    generacion++;
    estado = { activo: true, esquema: ESQUEMA_V, version: man.version, conteos, importando: false, error: null, segundos: Math.round((Date.now() - t0) / 1000) };
    await volverASumarCosechas();
    await sumarIndiceGuardado();
    copiarParaLeer();
    console.log(`[acervo] versión ${man.version}: ${Object.entries(conteos).map(([k, v]) => `${k} ${v}`).join(', ')} (${estado.segundos} s)`);
  } finally {
    if (temporalEnTrabajo) {
      for (const archivo of [temporalEnTrabajo, `${temporalEnTrabajo}-wal`, `${temporalEnTrabajo}-shm`])
        await fsp.rm(archivo, { force: true }).catch(() => {});
    }
    await liberar();
  }
}

export function estadoAcervo() { return { ...estado }; }

/* ---------- lo cosechado por el servidor ---------- */
const COLUMNAS = 'id,fuente,corte,provincia,caratula,tribunal,fecha,anio,expediente,sumario,voces,magistrados,materia,linkFicha,linkFallo,tipo,marca';
function valores(r) {
  return [r.id, r.fuente, r.corte ? 1 : 0, r.provincia || null, r.caratula || null, r.tribunal || null, r.fecha || null, anioDe(r.fecha),
    r.expediente || null, r.sumario || null, Array.isArray(r.voces) ? r.voces.join(' · ') : (r.voces || null), r.magistrados || null, r.materia || null,
    r.linkFicha || null, r.linkFallo || null, r.tipo || null, `zf${r.fuente}${r.corte ? ' zfcsjn' : ''}`];
}
/* Pone (o actualiza) un fallo en la base abierta, con su índice de texto. */
function poner(r) {
  const v = valores(r);
  // la base anterior (esquema 2) no tiene los magistrados en el índice: sigue sirviendo mientras se arma la nueva
  const mag = ftsConMagistrados(db);
  const cols = `caratula, sumario, voces, marca${mag ? ', magistrados' : ''}`, marcas = mag ? '?, ?, ?, ?, ?' : '?, ?, ?, ?';
  const ya = db.prepare('SELECT rid, caratula, sumario, voces, marca, magistrados FROM fallos WHERE id = ?').get(r.id);
  if (ya) {
    db.prepare(`INSERT INTO fts(fts, rowid, ${cols}) VALUES('delete', ?, ${marcas})`).run(ya.rid, ya.caratula, ya.sumario, ya.voces, ya.marca, ...(mag ? [ya.magistrados] : []));
    db.prepare(`UPDATE fallos SET (${COLUMNAS}) = (${COLUMNAS.split(',').map(() => '?').join(',')}) WHERE rid = ?`).run(...v, ya.rid);
    db.prepare(`INSERT INTO fts(rowid, ${cols}) VALUES(?, ${marcas})`).run(ya.rid, v[4], v[9], v[10], v[16], ...(mag ? [v[11]] : []));
    return false;
  }
  const rid = db.prepare(`INSERT INTO fallos(${COLUMNAS}) VALUES(${COLUMNAS.split(',').map(() => '?').join(',')})`).run(...v).lastInsertRowid;
  db.prepare(`INSERT INTO fts(rowid, ${cols}) VALUES(?, ${marcas})`).run(rid, v[4], v[9], v[10], v[16], ...(mag ? [v[11]] : []));
  estado.conteos[r.fuente] = (estado.conteos[r.fuente] || 0) + 1;
  return true;
}
/**
 * Suma fallos cosechados por el servidor: quedan en disco (cosechas/<fuente>.jsonl,
 * sobreviven a las versiones nuevas del acervo) y, si la base está abierta, ya se buscan.
 */
export async function agregarAlAcervo(registros) {
  const regs = (registros || []).filter((r) => r?.id && r.fuente);
  if (!regs.length) return 0;
  await fsp.mkdir(DIR_COSECHAS, { recursive: true });
  const porFuente = {};
  for (const r of regs) (porFuente[r.fuente] = porFuente[r.fuente] || []).push(JSON.stringify(r));
  for (const [f, lineas] of Object.entries(porFuente)) await fsp.appendFile(path.join(DIR_COSECHAS, `${f.replace(/[^a-z0-9]/g, '')}.jsonl`), lineas.join('\n') + '\n');
  if (!db || !estado.activo || estado.importando) return 0;
  const liberar = await adquirirCandado(path.join(DIR_BASE, '.acervo.lock'), { version: estado.version });
  let nuevos = 0;
  try {
    sincronizarAcervoPublicado();
    if (!db || !estado.activo || estado.importando) return 0;
    db.exec('BEGIN');
    try { for (const r of regs) if (poner(r)) nuevos++; db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  } finally { await liberar(); }
  if (nuevos) programarRefrescoLectura();
  return nuevos;
}
async function volverASumarCosechas() {
  let archivos = [];
  try { archivos = (await fsp.readdir(DIR_COSECHAS)).filter((a) => a.endsWith('.jsonl')); } catch { return; }
  for (const a of archivos) {
    const entrada = readline.createInterface({ input: fs.createReadStream(path.join(DIR_COSECHAS, a)), crlfDelay: Infinity });
    db.exec('BEGIN');
    for await (const l of entrada) { if (!l) continue; try { poner(JSON.parse(l)); } catch { /* renglón roto */ } }
    db.exec('COMMIT');
  }
}
/*
 * Al arrancar con la misma versión de la copia: lo que dejaron las cosechas
 * (cosechas/*.jsonl, ver scripts/cosecharJujuy.mjs y cosecharSantiago.mjs) y
 * todavía no está en la base. Sólo los renglones nuevos, de a 1000 y cediendo
 * el turno, así un reinicio no reescribe lo que ya se sumó.
 */
async function sumarCosechasNuevas() {
  let archivos = [];
  try { archivos = (await fsp.readdir(DIR_COSECHAS)).filter((a) => a.endsWith('.jsonl')); } catch { return; }
  const esta = db.prepare('SELECT 1 FROM fallos WHERE id = ?');
  let total = 0;
  for (const a of archivos) {
    const entrada = readline.createInterface({ input: fs.createReadStream(path.join(DIR_COSECHAS, a)), crlfDelay: Infinity });
    let tanda = [];
    const volcar = async () => {
      if (!tanda.length) return;
      db.exec('BEGIN');
      try { for (const r of tanda) if (poner(r)) total++; db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); console.warn('[acervo] cosechas:', e.message); }
      tanda = [];
      await new Promise((ok) => setImmediate(ok));
    };
    for await (const l of entrada) {
      if (!l) continue;
      let r; try { r = JSON.parse(l); } catch { continue; }
      if (!r?.id || !r.fuente || esta.get(r.id)) continue;
      tanda.push(r);
      if (tanda.length >= 1000) await volcar();
    }
    await volcar();
  }
  if (total) console.log(`[acervo] cosechas: ${total} documentos nuevos sumados a la copia`);
  recontar();
}
/* Cuántos hay de cada base, contados en la base misma. El conteo guardado es el de la última importación:
   sin esto, lo cosechado después (Jujuy, Santiago del Estero) no figuraba, y una base que no figura no se busca en la copia. */
function recontar() {
  try {
    const conteos = Object.fromEntries(db.prepare('SELECT fuente, count(*) AS n FROM fallos GROUP BY fuente').all()
      .filter((f) => f.fuente).map((f) => [f.fuente, Number(f.n)]));
    // como al importar (lib/acervoImportar.js): la Corte Suprema suma sus fallos de SAIJ
    const corte = Number(db.prepare('SELECT count(*) AS n FROM fallos WHERE corte = 1').get()?.n || 0);
    if (corte) conteos.csjn = (conteos.csjn || 0) + corte;
    estado.conteos = conteos;
    db.prepare('INSERT OR REPLACE INTO meta(clave, valor) VALUES(?, ?)').run('conteos', JSON.stringify(conteos));
  } catch (e) { console.warn('[acervo] recontar:', e.message); }
}
/* Los años que no se leyeron al importar (fechas «dd/mm/aaaa - Sentencia»): sin año, el filtro de años no los encuentra. */
function completarAnios() {
  try {
    db.exec("UPDATE fallos SET anio = CAST(substr(fecha, 7, 4) AS INTEGER) WHERE anio IS NULL AND fecha GLOB '[0-3][0-9]/[01][0-9]/[12][0-9][0-9][0-9]*'");
  } catch (e) { console.warn('[acervo] años:', e.message); }
}
/*
 * Lo que guardaron las búsquedas en vivo (lib/indice.js, un JSON por base) entra
 * también al acervo: así la copia local crece de a poco con cada búsqueda que el
 * sitio sí contestó, sin barridos.
 */
const FUENTES_DIRECTAS_ACERVO = new Set([
  'mendoza', 'mendozalegal', 'caba', 'csjn', 'saij', 'dialnet',
  'scba', 'juristeca', 'santafe', 'rionegro', 'corteidh',
  'catamarca', 'jujuy', 'chubut', 'tfn', 'santacruz', 'hudoc',
]);
const FUENTES_PROVINCIALES_DIRECTAS = new Set(['mendoza', 'scba', 'caba', 'santafe', 'rionegro', 'catamarca']);
const VISTAS_SAIJ_ACERVO = new Map(Object.entries(PROVINCIA_DE_BASE)
  .filter(([slug]) => !FUENTES_PROVINCIALES_DIRECTAS.has(slug)));
const BASES_DEL_ACERVO = new Set([...FUENTES_DIRECTAS_ACERVO, ...VISTAS_SAIJ_ACERVO.keys()]);
async function sumarIndiceGuardado() {
  let archivos = [];
  try { archivos = (await fsp.readdir(DIR_INDICE)).filter((a) => a.endsWith('.json')); } catch { return; }
  for (const a of archivos) {
    const fuente = a.replace(/\.json$/, '');
    if (!BASES_DEL_ACERVO.has(fuente)) continue;
    let regs = [];
    try { regs = Object.values(JSON.parse(await fsp.readFile(path.join(DIR_INDICE, a), 'utf8')).registros || {}); } catch { continue; }
    const provinciaVista = VISTAS_SAIJ_ACERVO.get(fuente);
    const origen = provinciaVista ? 'saij' : fuente;
    const esta = db.prepare('SELECT 1 FROM fallos WHERE id = ?');
    const nuevos = regs.filter((r) => r?.id && !esta.get(r.id));
    // Las facetas provinciales conservan su UUID original, pero se almacenan
    // como SAIJ con la provincia verificada: una causa, un registro, sin copias.
    // De a 500, cediendo el turno: al arrancar no se frena al servidor.
    for (let i = 0; i < nuevos.length; i += 500) {
      db.exec('BEGIN');
      try {
        for (const r of nuevos.slice(i, i + 500))
          poner({ ...r, fuente: origen, ...(provinciaVista ? { provincia: provinciaVista } : {}) });
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); console.warn('[acervo] índice guardado:', e.message); break; }
      await new Promise((ok) => setImmediate(ok));
    }
  }
}
/** Suma al acervo lo que trajo una búsqueda en vivo (sólo lo que todavía no estaba). */
export async function sumarVivos(fuente, registros) {
  // Las vistas provinciales devuelven ids SAIJ: jamás guardarlos bajo otra
  // fuente, porque un mismo UUID debe tener un solo registro documental.
  const provincia = PROVINCIA_DE_BASE[fuente];
  const territorial = Boolean(provincia && fuente !== 'mendoza' && fuente !== 'scba' &&
    fuente !== 'caba' && fuente !== 'santafe' && fuente !== 'rionegro' && fuente !== 'catamarca');
  const origen = territorial ? 'saij' : fuente;
  if (!BASES_DEL_ACERVO.has(origen) || !db || !estado.activo) return 0;
  const regs = (registros || []).filter((r) => r?.id && (r.caratula || r.sumario))
    .filter(r => !territorial || /^saij_[A-Za-z0-9-]+$/.test(r.id))
    .map(({ variante, desdeAcervo, procedencia, ...r }) => ({
      ...r, fuente: origen, ...(territorial ? { provincia } : {}),
    }));
  if (!regs.length) return 0;
  const existentes = db.prepare(`SELECT id, provincia FROM fallos WHERE id IN (${regs.map(() => '?').join(',')})`)
    .all(...regs.map(r => r.id));
  const ya = new Set(existentes.map(x => x.id));
  if (territorial) {
    // En SAIJ la búsqueda nacional no siempre trae provincia. Completarla
    // con la faceta comprobada permite encontrar documentos ya cosechados
    // sin volver a insertarlos ni incrementar artificialmente los totales.
    const actualiza = db.prepare("UPDATE fallos SET provincia = ? WHERE id = ? AND (provincia IS NULL OR provincia = '')");
    db.exec('BEGIN');
    try {
      for (const x of existentes) if (!x.provincia) actualiza.run(provincia, x.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  return agregarAlAcervo(regs.filter(r => !ya.has(r.id)));
}

/** El texto guardado de esos fallos (id → sumario), para los resultados en vivo que llegan sin texto. */
export function textosDe(ids) {
  const lista = [...new Set((ids || []).filter(Boolean))].slice(0, 200);
  if (!db || !estado.activo || !lista.length) return new Map();
  try {
    const filas = db.prepare(`SELECT id, sumario FROM fallos WHERE id IN (${lista.map(() => '?').join(',')}) AND sumario IS NOT NULL AND sumario <> ''`).all(...lista);
    return new Map(filas.map((f) => [f.id, f.sumario]));
  } catch { return new Map(); }
}

/**
 * IDs devueltos por una consulta oficial que todavía NO existen en el
 * acervo íntegro. La comparación es sobre toda la base, no únicamente sobre
 * la página local visible. Null significa que SQLite no está disponible:
 * jamás interpretar esa incertidumbre como documentos nuevos.
 * Se ejecuta antes de incorporar los resultados oficiales.
 */
export function idsNuevosRespectoAcervo(registros) {
  if (!db || !estado.activo) return null;
  const ids = [...new Set((registros || []).map((r) => r?.id).filter((id) =>
    typeof id === 'string' && id.length > 0))].slice(0, 200);
  if (!ids.length) return [];
  try {
    const conocidos = new Set(db.prepare(`SELECT id FROM fallos WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids).map((r) => r.id));
    return ids.filter((id) => !conocidos.has(id));
  } catch (e) {
    console.warn('[acervo] comparar ids oficiales:', e.message);
    return null;
  }
}

/** Los ids que ya están en el acervo, de una base (para no volver a pedir su texto). */
export function idsConTexto(fuente) {
  if (!db || !estado.activo) return new Set();
  return new Set(db.prepare("SELECT id FROM fallos WHERE fuente = ? AND sumario IS NOT NULL AND sumario <> ''").all(fuente).map((x) => x.id));
}
/** ¿El acervo tiene esta base? */
export function acervoTiene(fuente) { return Boolean(db && estado.activo && estado.conteos[fuente]); }

import { consultaFts, paginaEn, PROVINCIA_DE_BASE, ESQUEMA, ESQUEMA_V, anioDe, ftsConMagistrados } from './acervoConsulta.js';
import { enlaceCompletoMza } from './enlacesMza.js';
/** Los enlaces relativos que quedaron del listado de Mendoza, completos (ver lib/enlacesMza.js). */
const enlaceCompleto = (l) => (l && !/^https?:\/\//i.test(l) ? enlaceCompletoMza(l) : l);

export { consultaFts, anioDe };

/**
 * Busca en el acervo. fuente: 'saij' (todo SAIJ), 'csjn' (la Corte), u otra
 * base del respaldo. Devuelve registros con la forma de los de la búsqueda
 * en vivo, ordenados por relevancia (BM25, la carátula pesa más).
 */
export function buscarEnAcervo(fuente, q, { modo = 'todas', excluir = '', anioDesde = null, anioHasta = null, provincia = '', variantes = [], tribunal = 'todo', limite = 400 } = {}) {
  if (!acervoTiene(fuente)) return null;
  const principal = String(q || '').trim();
  const consultas = [principal, ...(Array.isArray(variantes) ? variantes : [])
    .filter((v) => typeof v === 'string' && v.trim() && v.trim().length <= 100)
    .map((v) => v.trim())
    .filter((v) => v.toLocaleLowerCase('es') !== principal.toLocaleLowerCase('es'))]
    .filter((v, i, a) => a.findIndex((x) => x.toLocaleLowerCase('es') === v.toLocaleLowerCase('es')) === i)
    .slice(0, 5);
  const expresiones = consultas.map((termino) => consultaFts(termino, modo, excluir)).filter(Boolean);
  if (!expresiones.length) return [];
  const expr = expresiones.length === 1 ? expresiones[0] : expresiones.map((x) => `(${x})`).join(' OR ');
  const donde = ['1 = 1'];
  const args = [`(${expr}) AND marca : zf${String(fuente).replace(/[^a-z0-9]/g, '')}`];
  if (anioDesde) { donde.push('f.anio >= ?'); args.push(Number(anioDesde)); }
  if (anioHasta) { donde.push('f.anio <= ?'); args.push(Number(anioHasta)); }
  if (provincia) { donde.push('f.provincia = ?'); args.push(provincia); }
  const esSaij = fuente === 'saij' || fuente === 'csjn';
  if (esSaij) {
    if (tribunal === 'fallos') donde.push("f.tipo = 'fallo'");
    else if (tribunal === 'sumarios') donde.push("f.tipo = 'sumario'");
    else donde.push("(f.tipo IN ('fallo','sumario') OR f.tipo IS NULL)");
  }
  const priorizaFallos = tribunal !== 'sumarios';
  args.push(Math.min(2000, Math.max(1, limite)));
  try {
    const pesoTipo = priorizaFallos ? "CASE WHEN f.tipo = 'sumario' THEN 1 ELSE 0 END," : '';
    const filas = db.prepare(`SELECT f.* FROM fts JOIN fallos f ON f.rid = fts.rowid WHERE fts MATCH ? AND ${donde.join(' AND ')}
      ORDER BY ${pesoTipo} bm25(fts, 4.0, 1.0, 2.0, 0.0${ftsConMagistrados(db) ? ', 1.0' : ''}), f.rid LIMIT ?`).all(...args);
    // El acervo es una copia de fallos, no una lista de todos sus sumarios.
    // Si la ficha del fallo y tres sumarios describen la misma causa, conservar
    // la primera fila del orden documental (fallo primero) y no mostrar cuatro.
    const vistos = new Set();
    const unicos = filas.filter((f) => {
      const caratula = String(f.caratula || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      const tribunal = String(f.tribunal || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      const fecha = String(f.fecha || '').trim();
      let clave;
      if ((fuente === 'saij' || fuente === 'csjn') && caratula) clave = [caratula, fecha, tribunal].join('|');
      else if (f.linkFallo) clave = 'url|' + String(f.linkFallo).trim();
      else if (caratula) clave = [caratula, fecha, tribunal].join('|');
      else clave = 'id|' + f.id;
      if (vistos.has(clave)) return false;
      vistos.add(clave);
      return true;
    });
    return unicos.map((f) => {
      const r = { id: f.id, caratula: f.caratula, tribunal: f.tribunal, fecha: f.fecha, expediente: f.expediente, sumario: f.sumario,
        voces: f.voces ? f.voces.split(' · ') : undefined, magistrados: f.magistrados, materia: f.materia, linkFicha: enlaceCompleto(f.linkFicha), linkFallo: enlaceCompleto(f.linkFallo), tipo: f.tipo,
        ...(priorizaFallos && f.tipo === 'sumario' ? { esSumarioRespaldo: true } : {}),
        ...(f.tipo === 'fallo' && f.sumario ? { tipoExtracto: 'Sumario asociado; no es el texto íntegro del fallo' } : {}),
        desdeAcervo: true };
      for (const k of Object.keys(r)) if (r[k] == null) delete r[k];
      return r;
    });
  } catch (e) {
    console.warn('[acervo] consulta:', e.message);
    return null;
  }
}


/** ¿Las consultas de la copia ya pueden contestar? (en el servidor publicado, cuando terminó la copia al disco local) */
export function copiaLista() { return !COPIA_PARA_LEER || Boolean(archivoLectura); }

/** ¿Hay algo en el acervo para esta base? */
export function acervoCubre(base) {
  if (!db || !estado.activo) return false;
  if (base === 'csjn') return Boolean(estado.conteos.csjn);
  return Boolean(estado.conteos[base] || (PROVINCIA_DE_BASE[base] && estado.conteos.saij));
}

/*
 * Las páginas de la copia local se piden a un hilo aparte (lib/acervoHilo.js):
 * una búsqueda amplia puede tardar varios segundos, y hecha acá dejaba al
 * servidor sin atender a nadie mientras tanto (con muchas a la vez, colgado).
 * Una consulta que pasa ESPERA_HILO_MS (esperando turno o resolviéndose) se
 * abandona: contesta el sitio en vivo. Si ya hay demasiadas esperando, no se
 * encola una más.
 */
const ESPERA_HILO_MS = 12_000;
const MAX_EN_COLA = 64;
/*
 * En el servidor publicado la base vive en un disco de red (/home, lo único que
 * sobrevive a los reinicios), lento para estas consultas: la misma página tarda
 * diez veces más que en un disco común. Hasta que exista la copia rápida,
 * el hilo de consultas abre /home en modo readOnly y limita la concurrencia;
 * NO se abre una segunda conexión con escritura sobre el disco compartido.
 * Al abrirla se hace una copia en el disco
 * local del servidor (rápido, se borra al reiniciar), de fondo y sin frenar nada
 * (la copia en línea de SQLite, de a pasos), y el hilo de consultas lee de ahí.
 * Lo que traen las búsquedas en vivo sigue entrando a la base de /home: llega a
 * la copia de lectura en el próximo arranque.
 */
const COPIA_PARA_LEER = process.env.ACERVO_COPIA_LOCAL === '1' || Boolean(process.env.WEBSITE_SITE_NAME);
let archivoLectura = null, copiando = false, generacion = 0;
let ultimaCopiaMs = 0, refrescoProgramado = null, cambiosPendientes = false;
const INTERVALO_COPIA_MS = 2 * 60 * 1000;
/**
 * La copia SQLite de /tmp no incluye las altas de las consultas en vivo.
 * Refrescarla en segundo plano, agrupando múltiples escrituras. Nunca hacer
 * una copia por cada página o por cada usuario: la base es grande y Azure
 * comparte disco entre réplicas.
 */
function programarRefrescoLectura() {
  if (!COPIA_PARA_LEER || process.env.ACERVO_SIN_SNAPSHOT === '1' || !db || !estado.activo) return;
  cambiosPendientes = true;
  if (refrescoProgramado) return;
  const retraso = Math.max(15_000, INTERVALO_COPIA_MS - (Date.now() - ultimaCopiaMs));
  refrescoProgramado = setTimeout(async () => {
    refrescoProgramado = null;
    if (copiando || estado.importando) { programarRefrescoLectura(); return; }
    cambiosPendientes = false;
    await copiarParaLeer();
    // Si la escritura continuó durante el backup, necesitará otro snapshot
    // cuando termine la ventana de enfriamiento.
    if (cambiosPendientes) programarRefrescoLectura();
  }, retraso);
  refrescoProgramado.unref?.();
}
async function copiarParaLeer() {
  // Diagnóstico/contingencia: permite servir FTS completo desde /home si
  // /tmp no tiene espacio o la copia tarda demasiado. También lo prueba CI.
  if (process.env.ACERVO_SIN_SNAPSHOT === '1') return;
  if (!COPIA_PARA_LEER || copiando || !db || !sqlite?.backup) return;
  copiando = true;
  const dir = path.join(os.tmpdir(), 'ivs-acervo');
  const versionCopia = estado.version;
  const origenCopia = db;
  const rutaOrigen = archivoActivo;
  const destino = rutaCopiaLectura(dir, versionCopia);
  const temporal = rutaCopiaTemporal(dir, versionCopia);
  try {
    await fsp.mkdir(dir, { recursive: true });
    // No borrar archivos de otros procesos: cada réplica comparte /tmp en el
    // mismo host. El barrido anterior podía eliminar una copia aún en uso.
    const t0 = Date.now();
    await sqlite.backup(origenCopia, temporal, { rate: 2000 });
    // Otra instancia puede publicar una versión nueva mientras corre el backup.
    // Nunca dejar que una copia vieja vuelva a quedar como lectura activa.
    if (versionCopia !== estado.version || origenCopia !== db || rutaOrigen !== archivoActivo) return;
    await fsp.rename(temporal, destino);
    archivoLectura = destino;
    ultimaCopiaMs = Date.now();
    // Los lectores usan la misma ruta del snapshot, pero ahora sus bytes son
    // nuevos. Forzar que reabran SQLite y no reutilicen páginas cacheadas.
    generacion++;
    recordadas.clear();
    console.log(`[acervo] copia de lectura actualizada (${Math.round((Date.now() - t0) / 1000)} s)`);
  } catch (e) {
    estado.errorCopia = e.message;
    console.warn('[acervo] copia de lectura:', e.message);
  } finally {
    await fsp.rm(temporal, { force: true }).catch(() => {});
    copiando = false;
  }
}

/*
 * La cola vive acá y cada hilo recibe de a una consulta: una abandonada mientras
 * esperaba turno no llega a correr. Tantos hilos como procesadores tenga el
 * servidor (hasta tres): una búsqueda pide una página por base, once a la vez.
 */
// Dos lectores permiten servir vistas rápidas mientras otro termina el
// conteo completo. Sobre /home se conserva uno solo por seguridad del disco.
const N_HILOS = Math.max(2, Math.min(3, (os.availableParallelism?.() || os.cpus().length || 1)));
const hilos = [];
const PRIORIDAD_RAPIDA = 9; // la de las primeras páginas (routes/indice.js)
let sec = 0;
const cola = [];
const lectura = () => (estado.lectura = estado.lectura || { hilos: N_HILOS, archivo: null, ultimasMs: [] }); // estado se rehace al importar
function nuevoHilo() {
  const h = { w: new Worker(new URL('./acervoHilo.js', import.meta.url)), enCurso: null };
  h.w.on('message', ({ id, r, error }) => {
    if (error) { console.warn('[acervo] página:', error); estado.errorHilo = error; } else estado.errorHilo = null;
    const t = h.enCurso;
    if (t?.id === id) {
      clearTimeout(t.reloj);
      lectura().ultimasMs = [Date.now() - t.desde, ...lectura().ultimasMs].slice(0, 20);
      t.ok(error ? null : r);
    }
    h.enCurso = null;
    siguiente();
  });
  h.w.on('error', (e) => { console.warn('[acervo] hilo:', e.message); estado.errorHilo = e.message; });
  h.w.on('exit', () => {
    const i = hilos.indexOf(h); if (i >= 0) hilos.splice(i, 1);
    if (h.enCurso) { clearTimeout(h.enCurso.reloj); h.enCurso.ok(null); }
    siguiente();
  });
  hilos.push(h);
  return h;
}
function siguiente() {
  while (cola.length) {
    // Mientras la copia rápida /tmp no esté lista, todavía existe el SQLite
    // íntegro en /home. Consultarlo en un único hilo y SOLO en modo lectura
    // evita el falso "SIN_COPIA_LOCAL" y el total parcial del índice auxiliar.
    // Un único lector limita el impacto en el disco compartido de Azure.
    const maxHilos = COPIA_PARA_LEER && !archivoLectura ? 1 : N_HILOS;
    // Un lector queda siempre libre para las primeras páginas (prioridad 9):
    // los conteos exactos y las páginas profundas llegan a tardar 20 s en el
    // servidor publicado, y sin esta reserva ocupaban todos los lectores y las
    // primeras páginas de las demás fuentes vencían: salía el número y el
    // listado quedaba vacío. Las pesadas usan como mucho (maxHilos - 1).
    const pesadasEnCurso = hilos.filter((h) => h.enCurso && h.enCurso.prioridad < PRIORIDAD_RAPIDA).length;
    const sigue = cola[0];
    if (sigue && sigue.prioridad < PRIORIDAD_RAPIDA && maxHilos > 1 && pesadasEnCurso >= maxHilos - 1) {
      // la que sigue es pesada y ya no hay cupo: buscar una rápida más atrás en la cola
      const i = cola.findIndex((x) => x.prioridad >= PRIORIDAD_RAPIDA);
      if (i < 0) return;
      const rapida = cola.splice(i, 1)[0];
      cola.unshift(rapida);
    }
    const libre = hilos.slice(0, maxHilos).find((h) => !h.enCurso) ||
      (hilos.length < maxHilos ? nuevoHilo() : null);
    if (!libre) return;
    const t = cola.shift();
    libre.enCurso = t;
    t.desde = Date.now();
    libre.w.ref();
    const archivo = archivoLectura || archivoActivo || path.join(DIR_BASE, 'acervo.db');
    lectura().archivo = archivo;
    lectura().modo = archivoLectura ? 'snapshot_local' : 'lectura_persistente_solo_lectura';
    lectura().copiando = copiando;
    libre.w.postMessage({ id: t.id, archivo, version: `${estado.version}|${generacion}|${archivo}`, base: t.base, q: t.q, opciones: t.opciones, copiaPropia: Boolean(archivoLectura) });
  }
  for (const h of hilos) if (!h.enCurso) h.w.unref(); // sin consultas, los hilos no retienen al proceso
}

/**
 * Una página de la copia local para una base, con su total exacto (ver
 * paginaEn en lib/acervoConsulta.js). null si la copia no tiene esa base o si
 * la consulta no terminó a tiempo.
 */
/* Lo ya consultado (10 minutos) y lo que se está consultando: la misma página pedida dos veces se resuelve una sola vez. */
const RECUERDA_MS = 10 * 60 * 1000;
const recordadas = new Map();
const enVuelo = new Map();
export function buscarPagina(base, q, opciones = {}, { espera = ESPERA_HILO_MS, prioridad = 1 } = {}) {
  try { sincronizarAcervoPublicado(); } catch (e) { estado.errorHilo = e.message; }
  if (!acervoCubre(base)) return Promise.resolve(null);
  const clave = JSON.stringify([estado.version, generacion, base, q, opciones]);
  const ya = recordadas.get(clave);
  if (ya && Date.now() - ya.t < RECUERDA_MS) return Promise.resolve(ya.r);
  if (enVuelo.has(clave)) return enVuelo.get(clave);
  if (cola.length >= MAX_EN_COLA) return Promise.resolve(null);
  const promesa = new Promise((ok) => {
    const t = { id: ++sec, base, q, opciones, prioridad, ok: (r) => { if (r) { recordadas.set(clave, { r, t: Date.now() }); if (recordadas.size > 400) recordadas.delete(recordadas.keys().next().value); } ok(r); } };
    // vencida: si todavía esperaba turno, sale de la cola y no corre; si ya corría, su resultado igual queda recordado
    t.reloj = setTimeout(() => {
      const i = cola.indexOf(t);
      if (i >= 0) cola.splice(i, 1);
      t.ok = (r) => { if (r) recordadas.set(clave, { r, t: Date.now() }); };
      ok(null);
    }, espera);
    // primero lo más urgente (la copia es la respuesta); a igual urgencia, por orden de llegada
    const i = cola.findIndex((x) => x.prioridad < prioridad);
    if (i < 0) cola.push(t); else cola.splice(i, 0, t);
    siguiente();
  }).finally(() => enVuelo.delete(clave));
  enVuelo.set(clave, promesa);
  return promesa;
}
