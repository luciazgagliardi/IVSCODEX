/**
 * Fixtures sintéticos de preview. No lee respaldos, cosechas ni acervo publicado.
 * El corpus sirve para smoke técnico, no para evaluar relevancia jurídica.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const salida = process.env.DIR_ACERVO_DATOS
  ? path.resolve(process.env.DIR_ACERVO_DATOS)
  : path.join(raiz, 'preview-seed');
if (!salida.startsWith(path.join(raiz, 'preview-seed'))) {
  throw new Error('Fixtures: salida fuera de preview-seed');
}
const fuentes = [
  { fuente: 'mendoza', tribunal: 'Tribunal ficticio de Mendoza' },
  { fuente: 'scba', tribunal: 'Tribunal ficticio de Buenos Aires' },
  { fuente: 'saij', tribunal: 'Tribunal ficticio nacional' },
  { fuente: 'saij', tribunal: 'Corte Suprema ficticia', corte: true },
];
const terminos = ['despido', 'daño moral'];
const porFuente = new Map();
for (const [i, base] of fuentes.entries()) {
  for (const [j, termino] of terminos.entries()) {
    const registro = {
      id: `preview_sintetico_${i}_${j}`,
      fuente: base.fuente,
      corte: Boolean(base.corte),
      caratula: `Caso sintético ${i}-${j} sobre ${termino}`,
      tribunal: base.tribunal,
      fecha: '2020-01-01',
      expediente: `PREVIEW-${i}-${j}`,
      sumario: `Registro de prueba artificial sobre ${termino}. No representa un fallo ni una doctrina judicial.`,
      tipo: 'fallo',
    };
    const lista = porFuente.get(base.fuente) || [];
    lista.push(registro);
    porFuente.set(base.fuente, lista);
  }
}
await fs.rm(salida, { recursive: true, force: true });
await fs.mkdir(salida, { recursive: true });
const archivos = [], conteos = {}, hashes = {};
const hash = crypto.createHash('sha256');
for (const [fuente, registros] of [...porFuente].sort(([a],[b]) => a.localeCompare(b))) {
  registros.sort((a,b) => a.id.localeCompare(b.id));
  const nombre = `${fuente}-001.jsonl.gz`;
  const cuerpo = registros.map(r => JSON.stringify(r)).join('\n');
  const gz = zlib.gzipSync(Buffer.from(cuerpo), { level: 9, mtime: 0 });
  await fs.writeFile(path.join(salida, nombre), gz);
  archivos.push(nombre);
  conteos[fuente] = registros.length;
  conteos.csjn = (conteos.csjn || 0) + registros.filter(r => r.corte).length;
  hashes[nombre] = crypto.createHash('sha256').update(gz).digest('hex');
  hash.update(cuerpo);
}
const manifiesto = {
  version: 'preview-fixtures-' + hash.digest('hex').slice(0, 12),
  generado: '2000-01-01T00:00:00.000Z',
  archivos, conteos,
  integridad: { algoritmo: 'sha256', archivos: hashes },
  naturaleza: 'sintetico-no-juridico',
};
await fs.writeFile(path.join(salida, 'manifiesto.json'), JSON.stringify(manifiesto, null, 1));
console.log('Fixtures sintéticos creados:', JSON.stringify(conteos));
