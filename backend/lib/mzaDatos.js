/**
 * Lo que se sacó del texto completo de los fallos de Mendoza
 * (acervo/mza/analisis.db, ver scripts/analizarMza.mjs), listo para la web:
 * qué pasó después con un fallo, los plenarios de la Suprema Corte, cómo
 * resuelve cada tribunal y los montos de indemnización por rubro.
 *
 * La base se abre sólo para leer y se vuelve a abrir cuando el análisis la
 * reemplaza por una nueva.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIR_DATOS } from '../config.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(process.env.DIR_ACERVO ? path.resolve(process.env.DIR_ACERVO) : path.join(DIR_DATOS, 'acervo'), 'mza');
const ARCHIVO = path.join(DIR, 'analisis.db');
const CURADOS = path.join(aqui, '..', 'datos', 'plenariosMza.json');

let sqlite = null, db = null, abierta = 0;
async function base() {
  if (sqlite === null) { try { sqlite = await import('node:sqlite'); } catch { sqlite = false; } }
  if (!sqlite) return null;
  let mtime = 0;
  try { mtime = fs.statSync(ARCHIVO).mtimeMs; } catch { return null; }
  if (!db || mtime !== abierta) {
    try { db?.close(); } catch { /* ya cerrada */ }
    db = new sqlite.DatabaseSync(ARCHIVO, { readOnly: true });
    abierta = mtime;
    ipcCache = null;
  }
  return db;
}

/* ---------- qué pasó después ---------- */
const NOMBRE_RESULTADO = {
  recurso: { admite: 'hizo lugar al recurso', parcial: 'hizo lugar en parte al recurso', rechaza: 'rechazó el recurso' },
  demanda: { admite: 'hizo lugar a la demanda', parcial: 'hizo lugar en parte a la demanda', rechaza: 'rechazó la demanda' },
};
export async function despuesDe(ids) {
  const d = await base();
  if (!d) return {};
  const lista = [...new Set(ids)].slice(0, 60);
  if (!lista.length) return {};
  const filas = d.prepare(`SELECT i.id, x.* FROM ids i JOIN decisiones x ON x.ide = i.ide WHERE i.id IN (${lista.map(() => '?').join(',')})`).all(...lista);
  const otras = d.prepare('SELECT * FROM decisiones WHERE cuijBase = ? AND ide <> ? AND instancia > ? AND (iso IS NULL OR ? IS NULL OR iso >= ?) ORDER BY iso');
  const out = {};
  for (const f of filas) {
    if (!f.cuijBase) continue;
    const sig = otras.all(f.cuijBase, f.ide, f.instancia, f.iso, f.iso).map((o) => ({
      tribunal: o.tribunal, fecha: o.iso, instancia: o.instancia, url: o.url, caratula: o.caratula,
      resultado: o.resultado, texto: NOMBRE_RESULTADO[o.sobre]?.[o.resultado] || null,
    }));
    if (sig.length) out[f.id] = sig;
  }
  return out;
}

/* ---------- plenarios ---------- */
function curados() { try { return JSON.parse(fs.readFileSync(CURADOS, 'utf8')); } catch { return []; } }
export async function plenarios() {
  const lista = curados();
  const d = await base();
  const conocidos = new Set(lista.map((p) => p.ide).filter(Boolean));
  const detectados = d ? d.prepare('SELECT ide, iso, caratula, url, pregunta, doctrina, votos FROM plenarios ORDER BY iso DESC').all() : [];
  // un mismo plenario puede aparecer en varias resoluciones (la sentencia plenaria y las que la aplican después en la causa):
  // se agrupan por la pregunta y queda la que tiene la doctrina o, si ninguna la tiene, la primera
  const porPregunta = new Map();
  for (const p of detectados) {
    if (conocidos.has(p.ide) || (!p.doctrina && !p.pregunta)) continue;
    const k = p.pregunta ? p.pregunta.toLowerCase().replace(/[^a-z0-9áéíóúñü]+/g, ' ').trim().slice(0, 160) : p.ide;
    const ya = porPregunta.get(k);
    if (!ya || (p.doctrina && !ya.doctrina) || (!!p.doctrina === !!ya.doctrina && String(p.iso || '') < String(ya.iso || ''))) porPregunta.set(k, p);
  }
  for (const p of porPregunta.values()) lista.push({ ...p, vigente: null });
  return lista.sort((a, b) => String(b.iso || '').localeCompare(String(a.iso || '')));
}


/* ---------- palabra en la carátula ----------
   Las carátulas están en mayúsculas, casi siempre sin tildes y con abreviaturas («D. Y P.»). Se compara sin tildes
   ni mayúsculas, palabra por palabra (todas tienen que estar), y con los sinónimos que usan los propios expedientes. */
const SIN_TILDE = [['á','A'],['é','E'],['í','I'],['ó','O'],['ú','U'],['ü','U'],['ñ','N'],['Á','A'],['É','E'],['Í','I'],['Ó','O'],['Ú','U'],['Ü','U'],['Ñ','N']];
function caratulaSql() {
  let e = 'upper(caratula)';
  for (const [x, y] of SIN_TILDE) e = `replace(${e}, '${x}', '${y}')`;
  for (const c of ['.', ',', '(', ')', '/', '-', ';', ':', '°', 'º']) e = `replace(${e}, '${c}', ' ')`;
  return `(' ' || ${e} || ' ')`;
}
const plano = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ');
const VACIAS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'E', 'EN', 'POR', 'CON', 'PARA', 'A', 'AL', 'O', 'U', 'P', 'C', 'S']);
const SINONIMOS = [
  [/^(DANO|DANOS|PERJUICIO|PERJUICIOS)$/, ['%DANO%', '%PERJUICIO%', '% D  Y P %', '% D Y P %', '% DYP %']],
  [/^(ART|ARTS)$/, ['% ART %', '%RIESGOS DEL TRABAJO%', '%ASEGURADORA DE RIESGOS%']],
  [/^(PRAXIS|MALAPRAXIS)$/, ['%PRAXIS%', '%RESPONSABILIDAD MEDICA%', '%RESPONSABILIDAD PROFESIONAL%']],
  [/^(TRANSITO|ACCIDENTE|ACCIDENTES)$/, null],
];
function filtroTema(tema) {
  const palabras = plano(String(tema).slice(0, 80)).replace(/\bMALA\s+PRAXIS\b/g, 'PRAXIS').split(/\s+/).filter((w) => w && !VACIAS.has(w)).slice(0, 6);
  if (!palabras.length) return null;
  const col = caratulaSql(), partes = [], args = [];
  for (let w of palabras) {
    const sin = SINONIMOS.find(([re, pats]) => pats && re.test(w));
    if (!sin && w.length > 4 && w.endsWith('S')) w = w.slice(0, -1);   // plurales: despidos → despido
    const pats = sin ? sin[1] : [w.length <= 3 ? `% ${w} %` : `%${w}%`];
    partes.push('(' + pats.map(() => `${col} LIKE ?`).join(' OR ') + ')');
    args.push(...pats);
  }
  return { sql: partes.join(' AND '), args };
}

/* Si la carátula casi nunca nombra el tema (mala praxis, por ejemplo, figura como «daños y perjuicios» contra una clínica),
   se busca además en el texto completo de los fallos (índice fts de analizarMza). Si la carátula ya trae bastantes,
   alcanza con ella: así una palabra común no suma todos los fallos que solo la mencionan de pasada. */
function ftsConsulta(tema) {
  const p = plano(String(tema).slice(0, 80)).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!p || p.length < 3) return null;
  const alt = [`"${p}"`];
  if (/praxis/.test(p)) alt.push('"responsabilidad medica"', '"responsabilidad profesional"', '"praxis medica"', '"mala praxis"');
  if (/^danos?( y perjuicios)?$/.test(p)) alt.push('"danos y perjuicios"');
  return [...new Set(alt)].join(' OR ');
}
let conFts = null;
function temaWhere(d, tema) {
  const ft = filtroTema(tema);
  if (!ft) return null;
  if (conFts === null || conFts.d !== d) { let ok = false; try { d.prepare('SELECT 1 FROM ftsid LIMIT 1').get(); ok = true; } catch { ok = false; } conFts = { d, ok }; }
  const q = ftsConsulta(tema);
  const nCar = d.prepare(`SELECT count(*) n FROM decisiones WHERE ${ft.sql}`).get(...ft.args).n;
  if (nCar >= 30 || !q || !conFts.ok) return { ...ft, enTexto: false };
  return { sql: `(${ft.sql} OR ide IN (SELECT ide FROM ftsid WHERE rowid IN (SELECT rowid FROM fts WHERE fts MATCH ?)))`, args: [...ft.args, q], enTexto: true };
}

/* ---------- cómo resuelve cada tribunal ---------- */
const FUEROS = ['Civil y comercial', 'Laboral', 'Penal', 'Familia', 'Contencioso administrativo', 'Tributario', 'Otros'];
export async function tribunales({ fuero = '', desde = 0, tema = '' } = {}) {
  const d = await base();
  if (!d) return { filas: [] };
  const where = ['resultado IS NOT NULL'], a = [];
  if (FUEROS.includes(fuero)) { where.push('fuero = ?'); a.push(fuero); }
  if (Number(desde) > 1900) { where.push('anio >= ?'); a.push(Number(desde)); }
  const ft = tema ? temaWhere(d, tema) : null;
  if (ft) { where.push(ft.sql); a.push(...ft.args); }
  // sin filtros, un tribunal entra con 15 sentencias; filtrando, con 5 (y se marca como orientativo si son menos de 15)
  const minimo = (ft || FUEROS.includes(fuero) || Number(desde) > 1900) ? 5 : 15;
  const filas = d.prepare(`SELECT tribunal, instancia, count(*) n,
      sum(resultado = 'admite') admite, sum(resultado = 'parcial') parcial, sum(resultado = 'rechaza') rechaza,
      sum(disidencia) disidencias, sum(sobre = 'recurso') recursos, min(anio) desde, max(anio) hasta
    FROM decisiones WHERE ${where.join(' AND ')} GROUP BY tribunal HAVING n >= ${minimo} ORDER BY instancia DESC, n DESC`).all(...a);
  // solo los fueros que tienen sentencias leídas, para no ofrecer opciones que siempre dan vacío
  const fueros = d.prepare(`SELECT fuero, count(*) n FROM decisiones WHERE resultado IS NOT NULL AND fuero IS NOT NULL AND fuero != 'Otros'
    GROUP BY fuero HAVING n >= 15 ORDER BY n DESC`).all().map((f) => f.fuero);
  return { filas, fueros, enTexto: !!ft?.enTexto };
}

/* Las sentencias que hay detrás de cada porcentaje: un tribunal, un resultado y los mismos filtros de la vista. */
export async function sentenciasTribunal({ tribunal = '', resultado = '', fuero = '', desde = 0, tema = '', pagina = 0 } = {}) {
  const d = await base();
  if (!d || !tribunal) return { total: 0, filas: [] };
  const where = ['tribunal = ?', 'resultado IS NOT NULL'], a = [String(tribunal).slice(0, 200)];
  if (['admite', 'parcial', 'rechaza'].includes(resultado)) { where.push('resultado = ?'); a.push(resultado); }
  if (FUEROS.includes(fuero)) { where.push('fuero = ?'); a.push(fuero); }
  if (Number(desde) > 1900) { where.push('anio >= ?'); a.push(Number(desde)); }
  const ft = tema ? temaWhere(d, tema) : null;
  if (ft) { where.push(ft.sql); a.push(...ft.args); }
  const total = d.prepare(`SELECT count(*) n FROM decisiones WHERE ${where.join(' AND ')}`).get(...a).n;
  let col = 'resuelve';
  try { d.prepare('SELECT resuelve FROM decisiones LIMIT 1').get(); } catch { col = 'NULL'; }
  const desdeFila = Math.max(0, Math.min(Number(pagina) || 0, 200)) * 40;
  const filas = d.prepare(`SELECT ide, iso, caratula, url, sobre, resultado, disidencia, ${col} resuelve FROM decisiones
    WHERE ${where.join(' AND ')} ORDER BY iso DESC LIMIT 40 OFFSET ${desdeFila}`).all(...a);
  return { total, filas };
}

/* ---------- montos ---------- */
let ipcCache = null;
function ipc(d) {
  if (ipcCache) return ipcCache;
  const filas = d.prepare('SELECT mes, valor FROM ipc ORDER BY mes').all();
  ipcCache = { mapa: new Map(filas.map((f) => [f.mes, f.valor])), ultimo: filas[filas.length - 1] || null };
  return ipcCache;
}
export const RUBROS = ['Daño moral', 'Incapacidad sobreviniente', 'Daño psicológico', 'Tratamiento psicológico', 'Lucro cesante',
  'Gastos médicos y de traslado', 'Daño punitivo', 'Pérdida de chance', 'Privación de uso', 'Daño emergente', 'Valor vida'];
const percentil = (v, p) => { if (!v.length) return null; const i = (v.length - 1) * p, b = Math.floor(i); return v[b] + (v[Math.min(b + 1, v.length - 1)] - v[b]) * (i - b); };

export async function montos({ rubro = '', fuero = '', incMin = null, incMax = null, edadMin = null, edadMax = null, desde = 0, tema = '' } = {}) {
  const d = await base();
  if (!d) return { filas: [], rubros: RUBROS };
  const where = ['1 = 1'], a = [];
  if (RUBROS.includes(rubro)) { where.push('rubro = ?'); a.push(rubro); }
  if (fuero === 'Laboral' || fuero === 'Civil y comercial') { where.push('fuero = ?'); a.push(fuero); }
  const num = (x) => (x === '' || x == null || Number.isNaN(Number(x)) ? null : Number(x));
  if (num(incMin) != null) { where.push('incapacidad >= ?'); a.push(num(incMin)); }
  if (num(incMax) != null) { where.push('incapacidad <= ?'); a.push(num(incMax)); }
  if (num(edadMin) != null) { where.push('edad >= ?'); a.push(num(edadMin)); }
  if (num(edadMax) != null) { where.push('edad <= ?'); a.push(num(edadMax)); }
  if (num(desde) > 1900) { where.push('anio >= ?'); a.push(num(desde)); }
  const ft = tema ? temaWhere(d, tema) : null;
  if (ft) { where.push(ft.sql); a.push(...ft.args); }
  const filas = d.prepare(`SELECT ide, rubro, monto, iso, anio, fuero, tribunal, caratula, url, incapacidad, edad, contexto FROM montos
    WHERE ${where.join(' AND ')} ORDER BY iso DESC LIMIT 2000`).all(...a);
  const { mapa, ultimo } = ipc(d);
  for (const f of filas) {
    const base = mapa.get(String(f.iso).slice(0, 7));
    f.montoHoy = base && ultimo ? Math.round(f.monto * ultimo.valor / base) : null;
  }
  const hoy = filas.map((f) => f.montoHoy).filter((x) => x != null).sort((x, y) => x - y);
  return {
    rubros: RUBROS, enTexto: !!ft?.enTexto, total: filas.length, ipcHasta: ultimo?.mes || null,
    resumen: hoy.length ? { n: hoy.length, mediana: Math.round(percentil(hoy, 0.5)), p25: Math.round(percentil(hoy, 0.25)), p75: Math.round(percentil(hoy, 0.75)) } : null,
    filas: filas.slice(0, 300),
  };
}

export async function estadoMza() {
  const d = await base();
  if (!d) return { listo: false };
  const m = Object.fromEntries(d.prepare('SELECT clave, valor FROM meta').all().map((x) => [x.clave, x.valor]));
  return { listo: true, ...m };
}
