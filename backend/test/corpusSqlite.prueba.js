import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ESQUEMA, anioDe, paginaEn, coincideTribunal } from '../lib/acervoConsulta.js';
import { analizar } from '../lib/vocabulario.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const corpus = JSON.parse(fs.readFileSync(path.join(root, 'docs/ivscodex-2.0/04-corpus-recuperacion-v1.json'), 'utf8'));
const registros = corpus.documentos.map(d => ({
  ...d, texto: fs.readFileSync(path.resolve(root, d.fuente.fixturePath), 'utf8'),
}));
const baseDe = jurisdiccion => {
  if (jurisdiccion === 'Mendoza') return 'mendoza';
  if (jurisdiccion === 'Ciudad Autónoma de Buenos Aires') return 'caba';
  throw new Error('Falta mapear fuente de ' + jurisdiccion);
};
function tribunalDe(filtros) {
  if (baseDe(filtros.jurisdiccion) !== 'mendoza') return '';
  const t = filtros.tribunal.toUpperCase();
  if (t.includes('SUPREMA')) return 'SC';
  if (t.includes('CIVIL')) return 'CC';
  if (t.includes('TRABAJO')) return 'CT';
  throw new Error('Falta mapear tribunal ' + filtros.tribunal);
}
function cargar(agrupado) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(ESQUEMA);
    const ins = db.prepare('INSERT INTO fallos(id,fuente,provincia,caratula,tribunal,fecha,anio,expediente,sumario,tipo,marca) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    for (const r of registros) {
      const fuente = agrupado ? 'ivscodex2corpus' : baseDe(r.jurisdiccion);
      ins.run(r.id, fuente, r.jurisdiccion, r.caratula, r.tribunal, r.fecha, anioDe(r.fecha), r.expediente, r.texto, 'fallo', 'zf' + fuente);
    }
    db.exec("INSERT INTO fts(fts) VALUES('rebuild')");
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
function evaluar(ids, caso) {
  const esperados = new Set(caso.positivos.map(p => p.documentoId));
  const negativos = new Set(caso.negativos.map(p => p.documentoId));
  const vistos = new Set(ids);
  assert.equal(vistos.size, ids.length, 'IDs duplicados');
  assert.ok(ids.every(id => esperados.has(id) || negativos.has(id)), 'ID sin etiqueta');
  return {
    recuperados: ids,
    omitidos: [...esperados].filter(id => !vistos.has(id)),
    negativosRecuperados: ids.filter(id => negativos.has(id)),
  };
}
function consultar(db, base, q, opciones, validarFiltros = () => {}) {
  const o = { modo: 'todas', ...opciones };
  const completa = paginaEn(db, base, q, { ...o, porPagina: 100 });
  const conteo = paginaEn(db, base, q, { ...o, soloConteo: true });
  assert.equal(conteo.total, completa.total, 'el conteo debe coincidir con la recuperación');
  assert.equal(completa.resultados.length, completa.total, 'corpus pequeño: todos los documentos caben en una página');
  const ids = completa.resultados.map(r => r.id);
  const paginados = [];
  let desde = 0;
  for (let n = 0; ; n++) {
    assert.ok(n <= registros.length, 'cursor no termina');
    const p = paginaEn(db, base, q, { ...o, porPagina: 1, desde });
    assert.equal(p.total, completa.total);
    for (const r of p.resultados) {
      validarFiltros(r);
      paginados.push(r.id);
    }
    if (p.siguienteDesde === null) break;
    assert.ok(p.siguienteDesde > desde, 'cursor debe avanzar');
    desde = p.siguienteDesde;
  }
  assert.deepEqual(paginados, ids, 'paginación debe conservar orden y conjunto');
  const rapida = paginaEn(db, base, q, { ...o, porPagina: 2, rapida: true });
  assert.deepEqual(rapida.resultados.map(r => r.id), ids.slice(0, 2), 'vista rápida debe coincidir con la primera página estable');
  return ids;
}

test('recuperación documental real FTS5: corpus, variantes, jurisdicción y paginación', t => {
  const sinFiltros = cargar(true);
  let conFiltros;
  try {
    conFiltros = cargar(false);
    // Regresiones observadas en los logs de 1ec5c0a. No se cambian etiquetas:
    // se exige recuperar el positivo ya anotado con el filtro operativo.
    const regresiones = new Map([
      ['caída en vereda municipal y responsabilidad estatal por falta de mantenimiento', 'mza-scjm-ureta-responsabilidad-municipal-2026-08-19'],
      ['cómo se calcula la base de honorarios del abogado en una causa de alimentos definitivos', 'mza-scjm-codina-honorarios-alimentos-2026-08-12'],
      ['plan de ahorro Chevrolet La Segunda seguro cuotas restitución proceso de consumo privación de uso', 'mza-mendoza-garay-plan-ahorro-2026-09-15'],
    ]);
    const comprobadas = new Set();
    let total = 0;
    for (const caso of corpus.casos) {
      assert.equal(caso.aptoParaMetricas, false);
      const base = baseDe(caso.filtros.jurisdiccion);
      const tribunal = tribunalDe(caso.filtros);
      const validar = r => {
        const d = registros.find(d => d.id === r.id);
        assert.ok(d);
        assert.equal(d.jurisdiccion, caso.filtros.jurisdiccion);
        assert.ok(coincideTribunal(base, r, tribunal));
        assert.equal(r.tipo, 'fallo');
      };
      for (const [i, q] of [caso.consulta, ...caso.variantesConsulta].entries()) {
        const variantes = analizar(q).variantes.map(v => v.consulta).filter(v => v.length <= 100);
        const fts = evaluar(consultar(sinFiltros, 'ivscodex2corpus', q, {}), caso);
        const ftsExpandido = evaluar(consultar(sinFiltros, 'ivscodex2corpus', q, { variantes }), caso);
        const ftsFiltrado = evaluar(consultar(conFiltros, base, q, { tribunal }, validar), caso);
        const ftsFiltradoExpandido = evaluar(consultar(conFiltros, base, q, { tribunal, variantes }, validar), caso);
        if (regresiones.has(q)) {
          assert.ok(ftsFiltrado.recuperados.includes(regresiones.get(q)), 'regresión morfológica: ' + q);
          assert.deepEqual(ftsFiltrado.negativosRecuperados, [], 'el filtro operativo no debe añadir negativos en esta regresión');
          comprobadas.add(q);
        }
        t.diagnostic(JSON.stringify({ caso: caso.id, consulta: q, variante: i > 0, fts, ftsExpandido,
          ftsFiltrado, ftsFiltradoExpandido, variantesVerificadas: variantes, filtroOperativo: { base, tribunal }, aptoParaMetricas: false }));
        total++;
      }
    }
    assert.equal(total, corpus.casos.reduce((n, c) => n + 1 + c.variantesConsulta.length, 0));
    assert.equal(comprobadas.size, regresiones.size);
  } finally {
    conFiltros?.close();
    sinFiltros.close();
  }
});
