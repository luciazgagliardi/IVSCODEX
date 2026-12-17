/**
 * Cosecha COMPLETA del Sistema de Jurisprudencia de Jujuy para la copia local.
 *
 * El buscador oficial (lib/indiceJujuy.js) devuelve el total de cada consulta
 * y deja paginar hasta el final. Con palabras muy generales en modo «alguna»
 * casi todo documento coincide, así que recorriendo unas pocas consultas
 * amplias se trae el catálogo entero. Cada documento entra una sola vez (por
 * su id) en <acervo>/cosechas/jujuy.jsonl, que el servidor vuelve a sumar a la
 * copia cada vez que arranca (lib/acervo.js, volverASumarCosechas).
 *
 * Cortesía: un pedido por vez por tanda y PAUSA_MS entre pedidos (1,2 s por
 * defecto); si el sitio corta, espera y reintenta. Medido el 04/12/2026: la
 * consulta amplia (381.199 documentos) tarda unos 13 s por página de 100, así
 * que se puede repartir en TANDAS que recorren tramos distintos de páginas, cada
 * una con su archivo (jujuy-<n>.jsonl) y su avance (jujuy-<n>-avance.json).
 *
 *   node scripts/cosecharJujuy.mjs                 (una sola tanda)
 *   TANDA=2 TANDAS=3 node scripts/cosecharJujuy.mjs (la segunda de tres)
 *   SONDEO=1 node scripts/cosecharJujuy.mjs        (sólo muestra el total de cada consulta)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { DIR_DATOS, USER_AGENT } from '../config.js';
import { ORIGEN_JUJUY, registroDe } from '../lib/indiceJujuy.js';

const DIR = path.join(process.env.DIR_ACERVO ? path.resolve(process.env.DIR_ACERVO) : path.join(DIR_DATOS, 'acervo'), 'cosechas');
const TANDAS = Math.max(1, Number(process.env.TANDAS) || 1);
const TANDA = Math.min(TANDAS, Math.max(1, Number(process.env.TANDA) || 1));
const SUFIJO = TANDAS > 1 ? `-${TANDA}` : '';
const ARCHIVO = path.join(DIR, `jujuy${SUFIJO}.jsonl`);
const AVANCE = path.join(DIR, `jujuy${SUFIJO}-avance.json`);
const PAUSA_MS = Math.max(800, Number(process.env.PAUSA_MS) || 1200);
const URL_BUSQUEDA = `${ORIGEN_JUJUY}/endpoints/jurisprudencia/search/documentos`;

// Palabras que aparecen en casi todo sumario o sentencia; se piden en modo «alguna».
// Medido el 04/12/2026: esta consulta da 381.199 documentos, más que cualquier otra
// combinación probada («que» sola, 379.565; «sentencia» sola, 227.274), así que
// alcanza con recorrerla entera. EXTRA=1 suma otras tres consultas de repaso.
const CONSULTAS = [
  ['sentencia', 'recurso', 'demanda', 'causa', 'autos', 'expediente', 'resolución', 'juicio', 'tribunal', 'derecho'],
  ...(process.env.EXTRA ? [
    ['ley', 'artículo', 'código', 'prueba', 'parte', 'actor', 'demandado', 'daños', 'contrato', 'trabajo'],
    ['procede', 'corresponde', 'rechaza', 'admite', 'confirma', 'revoca', 'nulidad', 'apelación', 'costas', 'honorarios'],
    ['que'],
  ] : []),
];

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const leer = async (f, def) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return def; } };

async function pedir(palabras, pagina, limite) {
  for (let intento = 1; ; intento++) {
    try {
      const r = await fetch(`${URL_BUSQUEDA}?offset=${pagina}&limit=${limite}`, {
        method: 'POST', signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({ palabras, filtroPalabras: 1 }),
        headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/json', Accept: 'application/json', Referer: `${ORIGEN_JUJUY}/public/buscador` },
      });
      if (!r.ok) throw new Error(`respuesta ${r.status}`);
      const d = await r.json();
      if (!Array.isArray(d?.response) || typeof d.results !== 'number') throw new Error('forma inesperada');
      return d;
    } catch (e) {
      if (intento >= 8) throw e;
      const espera = Math.min(300_000, 5000 * 2 ** intento);
      console.warn(`[jujuy] pág. ${pagina}: ${e.message}; reintento en ${Math.round(espera / 1000)} s`);
      await dormir(espera);
    }
  }
}

await fs.mkdir(DIR, { recursive: true });

if (process.env.SONDEO) {
  for (const p of CONSULTAS) { const d = await pedir(p, 1, 5); console.log(d.results, p.join(' ')); await dormir(PAUSA_MS); }
  process.exit(0);
}

// Qué tamaño de página acepta el sitio (el buscador usa 20; se prueba 100).
let LIMITE = 100;
{ const d = await pedir(CONSULTAS[0], 1, 100); if (d.response.length < Math.min(100, d.results)) LIMITE = 20; }
console.log(`[jujuy] de a ${LIMITE} por pedido`);

const ya = new Set();
try {
  for (const l of (await fs.readFile(ARCHIVO, 'utf8')).split('\n')) { if (!l) continue; try { ya.add(JSON.parse(l).id); } catch { /* renglón roto */ } }
} catch { /* todavía no hay archivo */ }
// El tramo de páginas de esta tanda, por consulta (se calcula con el total de cada una).
async function tramo(palabras) {
  const d = await pedir(palabras, 1, LIMITE);
  const paginas = Math.ceil(d.results / LIMITE);
  const porTanda = Math.ceil(paginas / TANDAS);
  return { desde: (TANDA - 1) * porTanda + 1, hasta: Math.min(paginas, TANDA * porTanda) };
}
const avance = await leer(AVANCE, { consulta: 0, pagina: 0 });
console.log(`[jujuy] ya había ${ya.size}; sigue en la consulta ${avance.consulta + 1}, página ${avance.pagina}`);

for (; avance.consulta < CONSULTAS.length; avance.consulta++, avance.pagina = 0) {
  const palabras = CONSULTAS[avance.consulta];
  const { desde, hasta } = await tramo(palabras);
  if (avance.pagina < desde) avance.pagina = desde;
  console.log(`[jujuy] tanda ${TANDA}/${TANDAS}, consulta ${avance.consulta + 1}: páginas ${desde} a ${hasta}`);
  for (;;) {
    if (avance.pagina > hasta) break;
    const d = await pedir(palabras, avance.pagina, LIMITE);
    const nuevos = d.response.map(registroDe).filter((r) => r && !ya.has(r.id)).map((r) => ({ ...r, fuente: 'jujuy' }));
    if (nuevos.length) {
      await fs.appendFile(ARCHIVO, nuevos.map((r) => JSON.stringify(r)).join('\n') + '\n');
      for (const r of nuevos) ya.add(r.id);
    }
    const fin = !d.response.length || avance.pagina * LIMITE >= d.results || avance.pagina >= hasta;
    if (avance.pagina % 20 === 0 || fin) console.log(`[jujuy] tanda ${TANDA}, consulta ${avance.consulta + 1}: pág. ${avance.pagina} (hasta ${hasta}); en este archivo ${ya.size}`);
    avance.pagina++;
    await fs.writeFile(AVANCE, JSON.stringify(avance));
    if (fin) break;
    await dormir(PAUSA_MS);
  }
}
await fs.writeFile(AVANCE, JSON.stringify(avance));
await fs.writeFile(path.join(DIR, `jujuy${SUFIJO}-terminado`), new Date().toISOString());
console.log(`[jujuy] terminado: ${ya.size} documentos en ${ARCHIVO}`);
