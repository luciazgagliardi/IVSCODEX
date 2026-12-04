// Verifica exclusivamente fixtures sintéticos; no consulta portales ni producción.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const tmp = await mkdtemp(path.join(tmpdir(), 'ivs-preview-seed-'));
process.env.DIR_DATOS = tmp;
process.env.DIR_ACERVO = path.join(tmp, 'acervo');
process.env.DIR_INDICE = path.join(tmp, 'indice');
process.env.DIR_ACERVO_DATOS = fileURLToPath(new URL('../preview-seed/', import.meta.url));
process.env.ACERVO_COPIA_LOCAL = '0';
const manifiesto = JSON.parse(await readFile(path.join(process.env.DIR_ACERVO_DATOS, 'manifiesto.json'), 'utf8'));
assert.equal(manifiesto.origen, 'exclusivamente-sintetico', 'Seed sin procedencia sintética acreditada');
assert.deepEqual(manifiesto.conteos, {mendoza:2,saij:4,scba:2,csjn:2});
for (const nombre of manifiesto.archivos) {
  const { gunzipSync } = await import('node:zlib');
  const contenido = gunzipSync(await readFile(path.join(process.env.DIR_ACERVO_DATOS, nombre))).toString('utf8');
  for (const linea of contenido.split('\n').filter(Boolean)) {
    const r = JSON.parse(linea);
    assert.match(r.id, /^preview_sintetico_(mendoza|saij|scba|csjn)_[12]$/);
    // El índice SAIJ solo expone tipos jurisprudenciales (fallo/sumario).
    // La naturaleza ficticia se acredita por el manifiesto, ID y ausencia de enlaces.
    assert.equal(r.tipo, r.fuente === 'saij' ? 'fallo' : 'sintetico');
    assert.ok(!r.linkFicha && !r.linkFallo);
  }
}
try {
  const { prepararAcervo, buscarPagina, acervoCubre } = await import('../lib/acervo.js');
  const inicio = performance.now();
  const estado = await prepararAcervo({ esperar: true });
  assert.equal(estado.activo, true, estado.error || 'acervo no activo');
  assert.deepEqual(estado.conteos, manifiesto.conteos);
  console.log('Importación local (ms):', Math.round(performance.now() - inicio), 'Conteos técnicos:', JSON.stringify(estado.conteos));
  for (const fuente of ['mendoza','saij','csjn','scba']) {
    assert.ok(acervoCubre(fuente), 'Sin índice: '+fuente);
    for (const q of ['despido','daño moral']) {
      const t = performance.now();
      const r = await buscarPagina(fuente, q, { desde:0, porPagina:20, rapida:true }, { espera:7000, prioridad:9 });
      assert.ok(r && Array.isArray(r.resultados), 'FTS no respondió: '+fuente+' '+q);
      assert.ok(r.resultados.length > 0, 'Consulta de control sin fichas: '+fuente+' '+q);
      assert.ok(r.resultados.every(x=>x.id));
      console.log(JSON.stringify({fuente,q,ms:Math.round(performance.now()-t),fichas:r.resultados.length}));
    }
  }
} finally {
  await rm(tmp,{recursive:true,force:true});
}
