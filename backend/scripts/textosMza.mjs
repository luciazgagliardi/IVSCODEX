/**
 * Baja el texto completo de los fallos de Mendoza que están en la copia
 * (las páginas públicas vertexto.php del Poder Judicial) a
 * acervo/mza/textos.db, comprimido. Retoma donde quedó: lo ya bajado no se
 * vuelve a pedir. El sitio no tiene robots.txt; igual va de a un pedido, con
 * pausa entre uno y otro.
 *
 *   node scripts/textosMza.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { htmlATexto, cuijDe, fechaDe } from '../lib/mzaTextos.js';

const { DatabaseSync } = await import('node:sqlite');
const aqui = path.dirname(fileURLToPath(import.meta.url));
const DIR = process.env.DIR_ACERVO || path.join(aqui, '..', 'acervo');
const PAUSA = Number(process.env.PAUSA_MS || 400);
const UA = 'IVS-CODEX/1.0 (buscador de jurisprudencia; ivscodex.sigillvm.com)';

const p = JSON.parse(fs.readFileSync(path.join(DIR, 'acervo-activo.json'), 'utf8'));
const acervo = new DatabaseSync(path.join(DIR, p.archivo), { readOnly: true });
fs.mkdirSync(path.join(DIR, 'mza'), { recursive: true });
const db = new DatabaseSync(path.join(DIR, 'mza', 'textos.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS textos(
  ide TEXT PRIMARY KEY, url TEXT, tribunal TEXT, fecha TEXT, anio INTEGER, caratula TEXT, materia TEXT,
  magistrados TEXT, cuij TEXT, cuijBase TEXT, sufijo INTEGER, largo INTEGER, texto BLOB, estado INTEGER, intentos INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS textos_cuij ON textos(cuijBase);
CREATE TABLE IF NOT EXISTS ids(id TEXT PRIMARY KEY, ide TEXT);
CREATE INDEX IF NOT EXISTS ids_ide ON ids(ide);`);

// 1. la lista: un renglón por página de texto (varios sumarios comparten el mismo fallo)
const filas = acervo.prepare(`SELECT id, linkFallo, tribunal, fecha, caratula, materia, magistrados FROM fallos
  WHERE fuente = 'mendoza' AND linkFallo LIKE '%vertexto.php?ide=%'`).all();
const insT = db.prepare(`INSERT OR IGNORE INTO textos(ide, url, tribunal, fecha, anio, caratula, materia, magistrados, estado) VALUES(?,?,?,?,?,?,?,?,0)`);
const insI = db.prepare('INSERT OR IGNORE INTO ids(id, ide) VALUES(?, ?)');
db.exec('BEGIN');
for (const f of filas) {
  const ide = /ide=(\d+)/.exec(f.linkFallo)?.[1];
  if (!ide) continue;
  insT.run(ide, f.linkFallo.replace(/^http:/, 'https:'), f.tribunal, f.fecha, fechaDe(f.fecha)?.anio || null, f.caratula, f.materia, f.magistrados);
  insI.run(f.id, ide);
}
db.exec('COMMIT');
acervo.close();

const pendientes = db.prepare('SELECT ide, url FROM textos WHERE estado = 0 AND intentos < 4 ORDER BY anio DESC').all();
console.log(`[textosMza] ${filas.length} sumarios, ${pendientes.length} textos por bajar`);
const guardar = db.prepare('UPDATE textos SET texto = ?, largo = ?, cuij = ?, cuijBase = ?, sufijo = ?, estado = 1 WHERE ide = ?');
const fallo = db.prepare('UPDATE textos SET intentos = intentos + 1, estado = CASE WHEN intentos >= 3 THEN 2 ELSE 0 END WHERE ide = ?');
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

let hechos = 0, errores = 0, seguidos = 0;
for (const { ide, url } of pendientes) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    let html = buf.toString('utf8');
    if (/charset=(iso-8859-1|windows-1252)/i.test(`${r.headers.get('content-type')} ${html.slice(0, 800)}`)) html = new TextDecoder('latin1').decode(buf);
    const texto = htmlATexto(html);
    if (texto.length < 300) throw new Error('texto vacío');
    const c = cuijDe(texto);
    guardar.run(zlib.deflateRawSync(Buffer.from(texto, 'utf8'), { level: 9 }), texto.length, c?.cuij || null, c?.base || null, c?.sufijo ?? null, ide);
    hechos++; seguidos = 0;
  } catch (e) {
    fallo.run(ide); errores++; seguidos++;
    if (seguidos >= 20) { console.log(`[textosMza] 20 errores seguidos (${e.message}): espero 10 min`); await dormir(600000); seguidos = 0; }
  }
  if ((hechos + errores) % 500 === 0) console.log(`[textosMza] ${hechos} bajados, ${errores} errores`);
  await dormir(PAUSA);
}
console.log(`[textosMza] fin: ${hechos} bajados, ${errores} errores`);
db.close();
