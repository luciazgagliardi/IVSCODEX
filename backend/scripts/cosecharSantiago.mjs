/**
 * Cosecha COMPLETA de la jurisprudencia de Santiago del Estero para la copia local.
 *
 * El buscador oficial (http://fallos-sumarios.jussantiago.gov.ar, Prosecretaría
 * de Información Jurídica) publica los sumarios del Superior Tribunal y de las
 * Cámaras de Apelaciones en lo Civil y Comercial, cada uno con su fallo: número,
 * fecha, juez, carátula, votantes, expediente y la sentencia en Word. Pedido
 * «como listado» (show=1) devuelve TODOS los resultados en una sola página
 * (medido el 04/12/2026: «recurso», 5.192 sumarios en 18 MB y 13 s), así que
 * unas pocas palabras amplias recorren la base entera.
 *
 * Queda en <acervo>/cosechas/santiagodelestero.jsonl, que el servidor suma a la
 * copia al arrancar (lib/acervo.js). Un renglón por sumario (tipo «sumario») y
 * uno por fallo (tipo «fallo», con el texto de sus sumarios), con la fuente
 * «santiagodelestero», la base que ya existe en el catálogo.
 *
 *   node scripts/cosecharSantiago.mjs
 *   SALIDA=/tmp/sde.jsonl node scripts/cosecharSantiago.mjs   (a otro archivo)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { DIR_DATOS, USER_AGENT } from '../config.js';

export const ORIGEN_SDE = 'http://fallos-sumarios.jussantiago.gov.ar';
const DIR = path.join(process.env.DIR_ACERVO ? path.resolve(process.env.DIR_ACERVO) : path.join(DIR_DATOS, 'acervo'), 'cosechas');
const SALIDA = process.env.SALIDA || path.join(DIR, 'santiagodelestero.jsonl');
const PAUSA_MS = Math.max(2000, Number(process.env.PAUSA_MS) || 5000);
const PROVINCIA = 'Santiago del Estero';

// Palabras que cubren prácticamente todo sumario; cada consulta trae lo que la anterior no.
const CONSULTAS = (process.env.CONSULTAS || 'que,recurso,de,la,el,sentencia,procede,corresponde,ley,art,derecho,juicio,prueba,penal,civil,laboral,amparo,casacion,apelacion,daños,contrato,trabajo,familia,administrativo,nulidad,competencia,costas,honorarios,plazo').split(',');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" };
export function plano(html) {
  return String(html || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&([a-z]+|#\d+);/gi, (m, e) => ENT[e] ?? (e[0] === '#' ? String.fromCharCode(+e.slice(1)) : m))
    .replace(/\s+/g, ' ').trim();
}

const TRIBUNALES = {
  ST: 'Superior Tribunal de Justicia de Santiago del Estero',
};
export function tribunalDe(cod) {
  const c = String(cod || '').toUpperCase();
  if (TRIBUNALES[c]) return TRIBUNALES[c];
  if (/^CC\d*$/.test(c)) return `Cámara de Apelaciones en lo Civil y Comercial de Santiago del Estero (${c})`;
  return c ? `Poder Judicial de Santiago del Estero (${c})` : 'Poder Judicial de Santiago del Estero';
}

/** Los fallos de un sumario (cada <div class='box-fallos'>). */
export function fallosDe(bloque) {
  const out = [];
  for (const m of bloque.matchAll(/<div class=['"]box-fallos['"]>([\s\S]*?)<\/div>/gi)) {
    const h = m[1], t = plano(h);
    const cab = /\b([A-Z]{2}\d{0,3})\s+(\d{3,6})\s+[A-Z]{1,2}\s+(\d{2})-(\d{2})-(\d{4}),?\s*Juez\s+([^()]+?)\s*\((\w+)\)/.exec(t);
    if (!cab) continue;
    const doc = /href=['"]([^'"]+\.docx?)['"]/i.exec(h)?.[1] || '';
    out.push({
      cod: cab[1], numero: cab[2], fecha: `${cab[3]}/${cab[4]}/${cab[5]}`, juez: cab[6].trim(), voto: cab[7],
      caratula: /CARATULA:\s*(.*?)\s*(?:MAG\. VOTANTES|TRIB\. DE ORIGEN|Expediente N|$)/.exec(t)?.[1]?.trim() || '',
      votantes: /MAG\. VOTANTES\s*(.*?)\s*(?:TRIB\. DE ORIGEN|Expediente N|$)/.exec(t)?.[1]?.trim() || '',
      origen: /TRIB\. DE ORIGEN:\s*(.*?)\s*(?:Expediente N|$)/.exec(t)?.[1]?.trim() || '',
      expediente: /Expediente N[º°o]?\s*([\w.\-/]+)/.exec(t)?.[1] || '',
      doc: doc.replace(/([^:])\/\/+/g, '$1/'),
    });
  }
  return out;
}

/** Los sumarios de una página de resultados «como listado». */
export function sumariosDe(html) {
  const partes = html.split(/<div class=["']fila_portapaples["']>/i).slice(1);
  const out = [];
  for (const p of partes) {
    const z = /Sumario\s+Z(\d+)/i.exec(p)?.[1];
    if (!z) continue;
    const cab = /<div class=["']cabecera_sumario["']>([\s\S]*?)<\/div>/i.exec(p)?.[1] || '';
    const materia = plano(cab.replace(/<span[\s\S]*?<\/span>/i, '')).trim();
    const voces = plano(/<div class=["']cabecera_voces\s*["']>([\s\S]*?)<\/div>/i.exec(p)?.[1] || '')
      .split(/\.\s+/).map((v) => v.replace(/\.$/, '').trim()).filter(Boolean);
    const texto = plano(/<div class=["']sumario["']>([\s\S]*?)<\/div>/i.exec(p)?.[1] || '');
    out.push({ z, materia, voces, texto, fallos: fallosDe(p) });
  }
  return out;
}

const fichaDe = (numero) => `${ORIGEN_SDE}/index5.php?buscar=${numero}&opciones=1&show=2&registros=1`;

/** Un sumario como renglón de la copia. */
export function registroSumario(s) {
  const f = s.fallos[0] || {};
  return {
    id: `sde_z${s.z}`, fuente: 'santiagodelestero', provincia: PROVINCIA, tipo: 'sumario',
    caratula: f.caratula || `Sumario Z${s.z}`, tribunal: tribunalDe(f.cod), fecha: f.fecha || '',
    expediente: f.expediente || '', sumario: s.texto, voces: [s.materia, ...s.voces].filter(Boolean),
    magistrados: f.votantes || f.juez || '', materia: s.materia || '',
    linkFicha: f.numero ? fichaDe(f.numero) : `${ORIGEN_SDE}/index5.php?buscar=Z${s.z}&registros=1`,
    linkFallo: f.doc || '',
  };
}

await fs.mkdir(path.dirname(SALIDA), { recursive: true });
const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function pedir(q) {
  // El sitio está en ISO-8859-1: la consulta va codificada así («daños» con ñ).
  const enc = [...Buffer.from(q, 'latin1')].map((b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, '0')}`)).join('');
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(`${ORIGEN_SDE}/index5.php?buscar=${enc}&registros=1&show=1&enviar=Buscar`, { signal: AbortSignal.timeout(180_000), headers: { 'User-Agent': USER_AGENT } });
      if (!r.ok) throw new Error(`respuesta ${r.status}`);
      return new TextDecoder('latin1').decode(await r.arrayBuffer());
    } catch (e) {
      if (i >= 5) throw e;
      console.warn(`[sde] «${q}»: ${e.message}; reintento`);
      await dormir(20_000 * i);
    }
  }
}

if (process.argv[1] && process.argv[1].endsWith('cosecharSantiago.mjs')) {
  const sumarios = new Map(), fallos = new Map();
  for (const q of CONSULTAS) {
    const html = await pedir(q);
    const total = /Se encontraron\s+(\d+)/.exec(html)?.[1];
    const lista = sumariosDe(html);
    let nuevos = 0;
    for (const s of lista) {
      if (!sumarios.has(s.z)) { sumarios.set(s.z, s); nuevos++; }
      for (const f of s.fallos) {
        const k = f.numero, ya = fallos.get(k);
        if (!ya) fallos.set(k, { ...f, sumarios: [s] });
        else if (!ya.sumarios.some((x) => x.z === s.z)) ya.sumarios.push(s);
      }
    }
    console.log(`[sde] «${q}»: ${total ?? '?'} en el sitio, ${lista.length} leídos, ${nuevos} nuevos; van ${sumarios.size} sumarios y ${fallos.size} fallos`);
    await dormir(PAUSA_MS);
  }
  const renglones = [];
  for (const s of sumarios.values()) renglones.push(registroSumario(s));
  for (const f of fallos.values()) {
    const voces = [...new Set(f.sumarios.flatMap((s) => [s.materia, ...s.voces]).filter(Boolean))];
    renglones.push({
      id: `sde_f${f.numero}`, fuente: 'santiagodelestero', provincia: PROVINCIA, tipo: 'fallo',
      caratula: f.caratula || `Fallo ${f.numero}`, tribunal: tribunalDe(f.cod), fecha: f.fecha, expediente: f.expediente,
      sumario: f.sumarios.map((s) => s.texto).join(' | ').slice(0, 8000), voces,
      magistrados: f.votantes || f.juez, materia: f.sumarios[0]?.materia || '',
      linkFicha: fichaDe(f.numero), linkFallo: f.doc,
    });
  }
  await fs.writeFile(SALIDA, renglones.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`[sde] terminado: ${sumarios.size} sumarios y ${fallos.size} fallos en ${SALIDA}`);
}
