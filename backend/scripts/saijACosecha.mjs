/**
 * Pasa una cosecha de SAIJ (acervo-crudo/saij-{fallos,sumarios}-<SUFIJO>/) al formato de la copia
 * y la deja en acervo/cosechas/saij-<SUFIJO>.jsonl, que el servidor suma al arrancar (lib/acervo.js,
 * sumarCosechasNuevas, que saltea los que ya están). Misma transformación que scripts/armarAcervo.mjs.
 *
 *   SUFIJO=completo node scripts/saijACosecha.mjs
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const CRUDO = path.join(aqui, '..', 'acervo-crudo');
const SUFIJO = process.env.SUFIJO || 'completo';
const SALIDA = path.join(aqui, '..', 'acervo', 'cosechas', `saij-${SUFIJO}.jsonl`);
const TRIB_CORTE = /CORTE SUPREMA DE JUSTICIA DE LA NACI[OÓ]N/i;
const sin = (o) => { for (const k of Object.keys(o)) if (o[k] == null || o[k] === '' || (Array.isArray(o[k]) && !o[k].length)) delete o[k]; return o; };
const caratulaDe = (f) => [f.a, f.d].filter(Boolean).join(' c/ ') + (f.s ? `${f.a || f.d ? ' ' : ''}s/ ${f.s}` : '');

async function leer(tipo) {
  const dir = path.join(CRUDO, `saij-${tipo}-${SUFIJO}`), out = [];
  let archivos = [];
  try { archivos = await fs.readdir(dir); } catch { return out; }
  for (const a of archivos) {
    if (!a.endsWith('.jsonl.gz')) continue;
    for (const l of zlib.gunzipSync(await fs.readFile(path.join(dir, a))).toString('utf8').split('\n')) { if (l) try { out.push(JSON.parse(l)); } catch {} }
  }
  return out;
}

const fichas = await leer('fallos'), sumarios = await leer('sumarios');
const fichaDeSumario = new Map();
for (const f of fichas) for (const n of f.rel || []) if (!fichaDeSumario.has(n)) fichaDeSumario.set(n, f);
const textoDeSumario = new Map(sumarios.map((s) => [s.n, s]));
const vistos = new Set(), lineas = [];
const poner = (r) => { if (!vistos.has(r.id)) { vistos.add(r.id); lineas.push(JSON.stringify(sin(r))); } };
for (const s of sumarios) {
  const f = fichaDeSumario.get(s.n);
  const corte = (f && TRIB_CORTE.test(f.tr)) || (/^A\d/.test(s.n) && s.j === 'Federal');
  poner({ id: `saij_${s.id}`, fuente: 'saij', corte, provincia: s.pr || f?.pr,
    caratula: f ? caratulaDe(f) : s.t, tribunal: f ? f.tr : (corte ? 'Corte Suprema de Justicia de la Nación' : [s.j, s.tt].filter(Boolean).join(' · ')),
    fecha: s.f, expediente: s.ni, sumario: s.x, voces: s.v, magistrados: f?.m, materia: s.t, linkFicha: `https://www.saij.gob.ar/${s.id}`, tipo: 'sumario' });
}
for (const f of fichas) {
  const sum = (f.rel || []).map((n) => textoDeSumario.get(n)).find(Boolean);
  poner({ id: `saij_${f.id}`, fuente: 'saij', corte: TRIB_CORTE.test(f.tr), provincia: f.pr,
    caratula: caratulaDe(f) || '(sin carátula)', tribunal: f.tr, fecha: f.f, expediente: f.n, sumario: sum?.x, voces: sum?.v, magistrados: f.m,
    linkFicha: `https://www.saij.gob.ar/${f.id}`, tipo: 'fallo' });
}
await fs.mkdir(path.dirname(SALIDA), { recursive: true });
await fs.writeFile(`${SALIDA}.tmp`, lineas.join('\n') + '\n');
await fs.rename(`${SALIDA}.tmp`, SALIDA);
console.log(`SAIJ ${SUFIJO}: ${fichas.length} fichas y ${sumarios.length} sumarios → ${lineas.length} registros en ${SALIDA}`);
