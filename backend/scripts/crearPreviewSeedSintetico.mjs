// Datos exclusivamente sintéticos para el smoke de Azure Preview.
// No importa respaldos, cosechas, cuentas ni jurisprudencia real.
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const destino = process.env.DIR_ACERVO_DATOS;
if (!destino || !path.isAbsolute(destino) || !destino.includes('preview-seed'))
  throw new Error('Se requiere DIR_ACERVO_DATOS absoluto y exclusivo de preview-seed');
const fuentes = ['mendoza', 'saij', 'scba'];
const temas = ['despido', 'daño moral'];
const archivos = [], conteos = {}, hashes = {};
await fs.mkdir(destino, { recursive: true });
if ((await fs.readdir(destino)).length) throw new Error('preview-seed debe estar vacío');
for (const fuente of fuentes) {
  const registros = temas.map((tema, i) => ({
    id: `preview_sintetico_${fuente}_${i + 1}`,
    fuente, corte: false,
    caratula: `Caso ficticio ${i + 1} — ${fuente}`,
    tribunal: 'Tribunal ficticio (dato de prueba)',
    fecha: '2020-01-01',
    expediente: `TEST-${fuente}-${i + 1}`,
    sumario: `Documento sintético de prueba sobre ${tema}. No representa jurisprudencia ni una sentencia real.`,
    voces: [tema],
    tipo: fuente === 'saij' ? 'fallo' : 'sintetico'
  }));
  conteos[fuente] = registros.length;
  const nombre = `${fuente}-001.jsonl.gz`;
  const bytes = zlib.gzipSync(registros.map(r => JSON.stringify(r)).join('\n'), { level: 9, mtime: 0 });
  await fs.writeFile(path.join(destino, nombre), bytes);
  archivos.push(nombre);
  hashes[nombre] = crypto.createHash('sha256').update(bytes).digest('hex');
}
// CSJN usa registros SAIJ marcados con corte=true en el índice.
const csjn = temas.map((tema, i) => ({
  id: `preview_sintetico_csjn_${i + 1}`,
  fuente: 'saij', corte: true,
  caratula: `Caso ficticio CSJN ${i + 1}`,
  tribunal: 'Tribunal ficticio (dato de prueba)',
  fecha: '2020-01-01', expediente: `TEST-CSJN-${i + 1}`,
  sumario: `Documento sintético de prueba sobre ${tema}. No representa jurisprudencia ni una sentencia real.`,
  voces: [tema], tipo: 'fallo'
}));
const saij = 'saij-001.jsonl.gz';
const anteriores = zlib.gunzipSync(await fs.readFile(path.join(destino, saij))).toString('utf8');
const bytes = zlib.gzipSync(anteriores + '\n' + csjn.map(r => JSON.stringify(r)).join('\n'), { level: 9, mtime: 0 });
await fs.writeFile(path.join(destino, saij), bytes);
hashes[saij] = crypto.createHash('sha256').update(bytes).digest('hex');
conteos.saij += csjn.length;
conteos.csjn = csjn.length;
const manifiesto = {
  version: 'preview-sintetico-v1',
  generado: '2020-01-01T00:00:00.000Z',
  archivos, conteos,
  origen: 'exclusivamente-sintetico',
  integridad: { algoritmo: 'sha256', archivos: hashes }
};
await fs.writeFile(path.join(destino, 'manifiesto.json'), JSON.stringify(manifiesto, null, 1));
console.log('Seed sintético aislado:', JSON.stringify(conteos));
