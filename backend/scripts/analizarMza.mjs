/**
 * Lee los textos completos de Mendoza (acervo/mza/textos.db, ver
 * scripts/textosMza.mjs) y arma acervo/mza/analisis.db, que usa
 * lib/mzaDatos.js para:
 *   - qué pasó después con cada fallo (otra instancia con el mismo CUIJ),
 *   - los plenarios de la Suprema Corte,
 *   - cómo resuelve cada tribunal,
 *   - los montos de indemnización por rubro.
 * Todo con reglas sobre el texto, sin IA. Se puede correr las veces que haga
 * falta: rehace analisis.db entero en un archivo nuevo y lo cambia al final.
 *
 *   node scripts/analizarMza.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { instanciaDe, fueroDe, resultadoDe, resolutivo, fechaDe } from '../lib/mzaTextos.js';

const { DatabaseSync } = await import('node:sqlite');
const aqui = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(process.env.DIR_ACERVO || path.join(aqui, '..', 'acervo'), 'mza');
const textos = new DatabaseSync(path.join(DIR, 'textos.db'), { readOnly: true });
const tmp = path.join(DIR, `analisis-${process.pid}.db`);
const db = new DatabaseSync(tmp);
db.exec(`
CREATE TABLE decisiones(ide TEXT PRIMARY KEY, cuijBase TEXT, sufijo INTEGER, instancia INTEGER, fuero TEXT, tribunal TEXT,
  iso TEXT, anio INTEGER, caratula TEXT, url TEXT, sobre TEXT, resultado TEXT, disidencia INTEGER, plenario INTEGER, resuelve TEXT);
CREATE INDEX decisiones_trib ON decisiones(tribunal, resultado);
CREATE INDEX decisiones_cuij ON decisiones(cuijBase);
CREATE TABLE ids(id TEXT PRIMARY KEY, ide TEXT);
CREATE TABLE plenarios(ide TEXT PRIMARY KEY, iso TEXT, caratula TEXT, url TEXT, pregunta TEXT, doctrina TEXT, resolutivo TEXT, votos TEXT);
CREATE TABLE montos(ide TEXT, rubro TEXT, monto REAL, iso TEXT, anio INTEGER, fuero TEXT, tribunal TEXT, caratula TEXT, url TEXT,
  incapacidad REAL, edad INTEGER, contexto TEXT);
CREATE INDEX montos_rubro ON montos(rubro, anio);
CREATE TABLE ipc(mes TEXT PRIMARY KEY, valor REAL);
CREATE TABLE meta(clave TEXT PRIMARY KEY, valor TEXT);
-- índice del texto completo, sin guardar el texto (lo guarda textos.db): para buscar lo que la carátula no dice
CREATE VIRTUAL TABLE fts USING fts5(texto, content='', tokenize='unicode61 remove_diacritics 2');
CREATE TABLE ftsid(rowid INTEGER PRIMARY KEY, ide TEXT UNIQUE);`);

const plano = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/* ---------- montos ---------- */
const RUBROS = [
  ['Daño moral', /dano moral|consecuencias no patrimoniales|dano extrapatrimonial/],
  ['Incapacidad sobreviniente', /incapacidad (sobreviniente|fisica|psicofisica|permanente|parcial|total)|dano fisico|lesion a la integridad|integridad psicofisica/],
  ['Daño psicológico', /dano (psicologico|psiquico)|incapacidad (psiquica|psicologica)/],
  ['Tratamiento psicológico', /tratamiento (psicologico|psiquiatrico|psicoterapeutico)/],
  ['Lucro cesante', /lucro cesante/],
  ['Gastos médicos y de traslado', /gastos (medicos|de farmacia|de traslado|terapeuticos|de asistencia)/],
  ['Daño punitivo', /dano punitivo|multa civil/],
  ['Pérdida de chance', /perdida de (la )?chance/],
  ['Privación de uso', /privacion de(l)? uso/],
  ['Daño emergente', /dano emergente|danos? materiales?|reparacion del (vehiculo|rodado|automotor)/],
  ['Valor vida', /valor vida|perdida de la vida|muerte de/],
];
const OTORGA = /\b(fij|otorg|prosper|admit|conden|reconoc|cuantific|estim|determin|asciend|ascender|correspond|establ|procede|acuerd|liquid)/;
const NO = /honorario|reclam|solicit|pretend|peticion|demand[oóa] por|requer|pide|pidio|tasa de justicia|aporte|caja forense|iva\b|deposit|embarg|astreint|consigna|agravi|se queja|critica|cuestiona|recurrente|apelante|quejos|sostiene que|entiende que|considera(mos)? que|erronea|excesiv|exigu|pago unico|art\. ?11|adicional|ofrec|transac|acuerdo conciliatorio|seguro|poliza|suma asegurada/;
const PLATA = /\$\s?([\d]{1,3}(?:\.\d{3})+|\d{4,})(?:,(\d{1,2}))?/g;
const esDanio = (car, fuero) => /dan|accidente|enfermedad|mala praxis|d\. y p\.|d y p|responsabilidad|siniestro|ley 24\.?557|\bart\b/.test(plano(car)) && /Civil|Laboral/.test(fuero);

// minúsculas y sin tildes, SIN cambiar el largo (así las posiciones sirven para el texto original)
const SIN = { á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u', ü: 'u', Á: 'a', É: 'e', Í: 'i', Ó: 'o', Ú: 'u', Ü: 'u', ñ: 'n', Ñ: 'n' };
const plano1 = (s) => String(s || '').replace(/[áéíóúüÁÉÍÓÚÜñÑ]/g, (c) => SIN[c]).toLowerCase();
const OTRO_RUBRO = new RegExp(RUBROS.map(([, re]) => re.source).join('|'));
const AGREGADO = /total|integral|en conjunto|monto de condena|capital de condena|comprensiv|suma de los rubros/;
const numero = (m) => Number(m[1].replace(/\./g, '')) + (m[2] ? Number(`0.${m[2]}`) : 0);

function montosDe(texto) {
  const lineas = String(texto).split(/\n|(?<=\.)\s+(?=[A-ZÁÉÍÓÚÑ0-9])/);
  const porRubro = new Map();
  for (const l of lineas) {
    if (!/\$/.test(l) || l.length > 1500) continue;
    const p = plano1(l);
    if (NO.test(p) || !OTORGA.test(p)) continue;
    // si la frase pone la plata antes del rubro («$ 5.000 por privación de uso»), sólo vale esa forma
    const plataPrimero = /\$\s?(?:\d{1,3}(?:\.\d{3})+|\d{4,})(?:,\d{1,2})?\)?\s+(?:en concepto de|por|correspondientes? a|al rubro)\b/.test(p);
    for (const [nombre, re] of RUBROS) {
      const rg = new RegExp(re.source, 'g');
      let m;
      while ((m = rg.exec(p))) {
        let monto = null;
        // «$ 300.000 por incapacidad sobreviniente»: la plata viene justo antes del rubro
        const antes = p.slice(Math.max(0, m.index - 60), m.index);
        const ma = /\$\s?([\d]{1,3}(?:\.\d{3})+|\d{4,})(?:,(\d{1,2}))?\)?\s+(?:en concepto de|por|para el rubro|correspondiente(?:s)? a|al rubro)\s*(?:el |la |los |las )?(?:rubro )?$/.exec(antes);
        if (ma) monto = numero(ma);
        else if (!plataPrimero && !AGREGADO.test(p.slice(Math.max(0, m.index - 90), m.index))) {
          // «daño moral ($ 2.000.000)» / «daño moral en la suma de $ 1.200.000»: la plata sigue, cerca y sin otro rubro en el medio
          const tras = p.slice(m.index + m[0].length, m.index + m[0].length + 140);
          const md = /\$\s?([\d]{1,3}(?:\.\d{3})+|\d{4,})(?:,(\d{1,2}))?/.exec(tras);
          if (md) {
            const medio = tras.slice(0, md.index);
            if (!OTRO_RUBRO.test(medio) && !AGREGADO.test(medio) && !/\$/.test(medio)) monto = numero(md);
          }
        }
        if (monto && monto >= 1000 && monto < 5e11) porRubro.set(nombre, { monto, contexto: l.trim().slice(0, 400) });
      }
    }
  }
  return porRubro;
}
function incapacidadDe(texto) {
  const p = plano(texto), cuenta = new Map();
  const re = /incapacidad[^.%]{0,140}?(\d{1,2}(?:[.,]\d{1,2})?)\s?%|(\d{1,2}(?:[.,]\d{1,2})?)\s?%\s?(?:de\s)?(?:incapacidad|de la t\.?o\.?|de la total obrera|de minusvalia)/g;
  let m;
  while ((m = re.exec(p))) { const v = Number((m[1] || m[2]).replace(',', '.')); if (v > 0 && v <= 100) cuenta.set(v, (cuenta.get(v) || 0) + 1); }
  let mejor = null, n = 0;
  for (const [v, c] of cuenta) if (c > n) { mejor = v; n = c; }
  return mejor;
}
function edadDe(texto) {
  const p = plano(texto);
  const m = /(?:edad de|de edad de|contaba con|tenia|tiene|de)\s(\d{1,2})\s(?:anos de edad|anos al momento|anos a la fecha|anos al tiempo)/.exec(p)
    || /(\d{1,2})\sanos de edad/.exec(p);
  const v = m ? Number(m[1]) : null;
  return v && v >= 1 && v <= 99 ? v : null;
}

/* ---------- plenarios ---------- */
function plenarioDe(texto, instancia, caratula) {
  if (instancia !== 3) return null;
  const cab = plano(texto.slice(0, 3000));
  if (!/dictar sentencia plenaria|sentencia plenaria en la causa|tribunal plenario|en pleno,? tomo en consideracion/.test(cab) && !/p\/ plenario|\bplenario\b/.test(plano(caratula))) return null;
  const res = resolutivo(texto);
  const pregunta = /¿[^?]{15,700}\?/.exec(texto)?.[0]?.replace(/\s+/g, ' ') || null;
  // la doctrina va entre comillas en el resolutivo (a veces con «doctrina legal» antes)
  const util = (x) => !/\bc\/|\bp\/|\ben j[°º ]|s\/ |\bexpte/i.test(x) && !/^\s*[“"«]?\s*(resuelve\s*:?\s*)?(([IVX]+|\d+)\s*[.)\-°º]+\s*)?(hacer|rechazar|admitir|imponer|diferir|regular|declarar|revocar|confirmar|desestimar)\b/i.test(x) && !/^\s*resuelve\b/i.test(x);
  const plenariaExplicita = /dictar sentencia plenaria|sentencia plenaria en la causa/.test(cab) || /p\/ plenario/.test(plano(caratula));
  // 1) lo que sigue a «fijar / sentar / establecer (como) doctrina…» en cualquier parte del texto, quedándose con el último
  const fijada = [...texto.matchAll(/(?:fij|sent|establec)\w*\s+(?:como\s+|la\s+siguiente\s+)?doctrina[^“"«]{0,250}[“"«]([^”"»]{100,2500})[”"»]/gi)].map((x) => x[1]).filter(util);
  // 2) si no, lo primero entre comillas del resolutivo
  const comillas = [...res.matchAll(/[“"«]([^”"»]{25,2500})[”"»]/g)].map((x) => x[1]).filter(util);
  // solo la doctrina que la Corte declara fijar: lo demás entre comillas suele ser la norma discutida o el resolutivo de otra instancia
  // entre comillas, solo lo que responde la pregunta del plenario (comparte al menos la mitad de sus palabras de contenido):
  // así no pasan la norma discutida ni el resolutivo de otra instancia
  const palabras = (t) => new Set(plano(t || '').split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !/^(para|como|cual|cuales|debe|deben|esta|este|sobre|entre|desde|hasta|segun|tambien|donde|cuando|porque|pero|sino|sean|sera|ser[aá]n|cada|toda|todo|todos|todas|dicho|dicha)$/.test(w)));
  const responde = (x) => { const q = palabras(pregunta); if (q.size < 3) return false; const w = palabras(x); let c = 0; for (const k of q) if (w.has(k)) c++; return c / q.size >= 0.5; };
  const resp = comillas.filter((x) => x.length >= 100 && responde(x));
  const d = fijada.length ? [null, fijada[fijada.length - 1]] : resp.length ? [null, resp[0]] : null; void plenariaExplicita;
  return { pregunta, doctrina: d ? d[1].replace(/\s+/g, ' ').trim() : null, resolutivo: res.slice(0, 1800).replace(/\s+/g, ' ').trim(), votos: null };
}

/* ---------- recorrido ---------- */
const filas = textos.prepare('SELECT ide, url, tribunal, fecha, anio, caratula, materia, cuijBase, sufijo, texto FROM textos WHERE estado = 1').iterate();
const insD = db.prepare('INSERT INTO decisiones VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
const insFid = db.prepare('INSERT INTO ftsid(ide) VALUES(?)'), insFts = db.prepare('INSERT INTO fts(rowid, texto) VALUES(?, ?)');
const insP = db.prepare('INSERT INTO plenarios VALUES(?,?,?,?,?,?,?,?)');
const insM = db.prepare('INSERT INTO montos VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
let n = 0, nm = 0, np = 0;
db.exec('BEGIN');
for (const f of filas) {
  const texto = zlib.inflateRawSync(f.texto).toString('utf8');
  const inst = instanciaDe(f.tribunal), fuero = fueroDe(f.tribunal, f.materia, f.caratula), fe = fechaDe(f.fecha);
  const { sobre, resultado } = resultadoDe(texto);
  const dis = /en disidencia|voto en disidencia|mi disidencia|disidencia (parcial|total)/i.test(texto) ? 1 : 0;
  const plen = plenarioDe(texto, inst, f.caratula);
  // el comienzo de la parte resolutiva, para mostrar qué se resolvió sin abrir el fallo
  let resuelve = resolutivo(texto).replace(/\s+/g, ' ').trim().slice(0, 420);
  if (resuelve.length === 420) resuelve = resuelve.replace(/\s+\S*$/, '') + '…';
  insD.run(f.ide, f.cuijBase, f.sufijo, inst, fuero, f.tribunal, fe?.iso || null, f.anio, f.caratula, f.url, sobre, resultado, dis, plen ? 1 : 0, resuelve || null);
  insFts.run(Number(insFid.run(f.ide).lastInsertRowid), texto);
  if (plen) { insP.run(f.ide, fe?.iso || null, f.caratula, f.url, plen.pregunta, plen.doctrina, plen.resolutivo, plen.votos); np++; }
  if (fe && fe.anio >= 2017 && esDanio(f.caratula, fuero)) {
    const ms = montosDe(texto);
    if (ms.size) {
      const inc = incapacidadDe(texto), edad = edadDe(texto);
      for (const [rubro, { monto, contexto }] of ms) { insM.run(f.ide, rubro, monto, fe.iso, fe.anio, fuero, f.tribunal, f.caratula, f.url, inc, edad, contexto); nm++; }
    }
  }
  if (++n % 2000 === 0) { db.exec('COMMIT'); db.exec('BEGIN'); console.log(`[analizarMza] ${n} textos`); }
}
db.exec('COMMIT');
db.exec(`ATTACH '${path.join(DIR, 'textos.db').replace(/'/g, "''")}' AS t; INSERT INTO ids SELECT id, ide FROM t.ids; DETACH t;`);

/* ---------- IPC (INDEC, por datos.gob.ar) para llevar los montos a hoy ---------- */
const insIpc = db.prepare('INSERT OR REPLACE INTO ipc VALUES(?, ?)');
let ipcOk = false;
for (let intento = 1; intento <= 3 && !ipcOk; intento++) {
  try {
    const r = await fetch('https://apis.datos.gob.ar/series/api/series/?ids=148.3_INIVELNAL_DICI_M_26&limit=1000&format=json', { signal: AbortSignal.timeout(60000) });
    const j = await r.json();
    for (const [fecha, valor] of j.data || []) if (valor) insIpc.run(String(fecha).slice(0, 7), Number(valor));
    ipcOk = (j.data || []).length > 0;
    console.log(`[analizarMza] IPC: ${(j.data || []).length} meses`);
  } catch (e) { console.warn(`[analizarMza] IPC, intento ${intento}:`, e.message); }
}
// si el INDEC no respondió, se conserva la serie que ya estaba: los montos nunca quedan sin actualizar
if (!ipcOk) {
  const previo = path.join(DIR, 'analisis.db');
  try {
    if (fs.existsSync(previo)) {
      const v = new DatabaseSync(previo, { readOnly: true });
      const filas = v.prepare('SELECT mes, valor FROM ipc').all(); v.close();
      for (const f of filas) insIpc.run(f.mes, f.valor);
      console.log(`[analizarMza] IPC: se conservan ${filas.length} meses del análisis anterior`);
    }
  } catch (e) { console.warn('[analizarMza] IPC previo:', e.message); }
  // y si tampoco había, la copia guardada en el proyecto (datos/ipc.json)
  if (!db.prepare('SELECT count(*) n FROM ipc').get().n) {
    try {
      const guardada = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'datos', 'ipc.json'), 'utf8'));
      for (const [mes, valor] of guardada.serie) insIpc.run(mes, valor);
      console.log(`[analizarMza] IPC: ${guardada.serie.length} meses de la copia guardada (${guardada.descargado})`);
    } catch (e) { console.warn('[analizarMza] IPC guardado:', e.message); }
  }
}

const meta = db.prepare('INSERT INTO meta VALUES(?, ?)');
meta.run('generado', new Date().toISOString());
meta.run('textos', String(n));
db.close();
fs.renameSync(tmp, path.join(DIR, 'analisis.db'));
console.log(`[analizarMza] listo: ${n} textos, ${np} plenarios, ${nm} montos`);
