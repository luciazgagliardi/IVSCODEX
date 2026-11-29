import test from 'node:test';
import assert from 'node:assert/strict';
import { buscarPorArticulo } from '../routes/indice.js';

test('una forma fallida y otra sin coincidencias no producen un cero confirmado', async () => {
  const pedidos = [];
  const salida = await buscarPorArticulo({
    slug: 'mendoza',
    art: '1741',
    buscar: async ({ q }) => {
      pedidos.push(q);
      if (q === 'art 1741') throw new Error('respuesta 403');
      return { total: 0, resultados: [], siguienteDesde: null };
    },
  });

  assert.deepEqual(pedidos, ['art 1741', '1741']);
  assert.equal(salida.total, 0);
  assert.equal(salida.totalParcial, true);
  assert.equal(salida.revisados, 0);
  assert.match(salida.porArticulo.formas[0].error, /403/);
  assert.equal(salida.porArticulo.formas[1].encontrados, 0);
});

test('la unión por artículo deduplica fichas y conserva la marca de cita numérica', async () => {
  const pedidos = [];
  const salida = await buscarPorArticulo({
    slug: 'mendoza',
    art: '1741',
    buscar: async ({ q }) => {
      pedidos.push(q);
      if (q === 'art 1741') {
        return { resultados: [{ id: 'fallo-1', caratula: 'Pérez', citaElNumero: false }] };
      }
      return {
        total: 25,
        siguienteDesde: 20,
        resultados: [
          { id: 'fallo-1', caratula: 'Pérez' },
          { id: 'fallo-2', caratula: 'Gómez' },
        ],
      };
    },
  });

  assert.deepEqual(pedidos, ['art 1741', '1741']);
  assert.equal(salida.total, 2);
  assert.equal(salida.revisados, 3);
  assert.equal(salida.totalParcial, true);
  assert.deepEqual(salida.resultados.map((x) => x.id), ['fallo-1', 'fallo-2']);
  assert.ok(salida.resultados.every((x) => x.citaElNumero === true));
});

test('si todas las formas terminan correctamente sin resultados ni cursor, el cero sí es auténtico', async () => {
  const salida = await buscarPorArticulo({
    slug: 'mendoza',
    art: '1741',
    buscar: async () => ({ total: 0, resultados: [], siguienteDesde: null, totalParcial: false }),
  });

  assert.equal(salida.total, 0);
  assert.equal(salida.totalParcial, false);
  assert.equal(salida.porArticulo.formas.length, 2);
  assert.ok(salida.porArticulo.formas.every((forma) => forma.error === undefined));
});

test('si fallan todas las formas de una búsqueda por artículo, devuelve un error y no cero', async () => {
  await assert.rejects(
    buscarPorArticulo({
      slug: 'mendoza',
      art: '1741',
      buscar: async () => { throw new Error('ECONNRESET'); },
    }),
    (error) => error instanceof Error && Boolean(error.codigo),
  );
});

test('total declarado mayor que el lote sin cursor conserva parcialidad por forma y unión', async () => {
  const salida = await buscarPorArticulo({
    slug: 'mendoza',
    art: '1741',
    buscar: async ({ q }) => q === 'art 1741'
      ? { total: 18, resultados: [{ id: 'fallo-1', caratula: 'Pérez' }], siguienteDesde: null }
      : { total: 0, resultados: [], siguienteDesde: null },
  });

  assert.equal(salida.total, 1);
  assert.equal(salida.totalParcial, true);
  assert.equal(salida.revisados, 1);
  assert.equal(salida.porArticulo.formas[0].total, 18);
  assert.equal(salida.porArticulo.formas[0].totalParcial, true);
  assert.equal(salida.porArticulo.formas[1].totalParcial, false);
});

test('un total cero declarado con resultados no vacíos no genera parcialidad falsa', async () => {
  const salida = await buscarPorArticulo({
    slug: 'mendoza',
    art: '1741',
    buscar: async ({ q }) => q === 'art 1741'
      ? { total: 0, resultados: [{ id: 'fallo-1' }], siguienteDesde: null }
      : { total: 0, resultados: [], siguienteDesde: null },
  });

  assert.equal(salida.total, 1);
  assert.equal(salida.totalParcial, false);
  assert.ok(salida.porArticulo.formas.every(f => f.totalParcial === false));
});

test('una respuesta estructurada ok:false no confirma ausencia de jurisprudencia', async () => {
  const salida = await buscarPorArticulo({
    slug: 'mendoza',
    art: '1741',
    buscar: async ({ q }) => q === 'art 1741'
      ? { ok: false, mensaje: 'Acceso denegado', total: 0, resultados: [] }
      : { ok: true, total: 0, resultados: [], siguienteDesde: null },
  });

  assert.equal(salida.total, 0);
  assert.equal(salida.totalParcial, true);
  assert.match(salida.porArticulo.formas[0].error, /Acceso denegado/);
  assert.equal(salida.porArticulo.formas[1].totalParcial, false);
});

test('si todas las formas devuelven ok:false, la búsqueda falla en lugar de devolver cero', async () => {
  await assert.rejects(
    buscarPorArticulo({
      slug: 'mendoza',
      art: '1741',
      buscar: async () => ({ ok: false, mensaje: 'Fuente inaccesible', resultados: [] }),
    }),
    (error) => error instanceof Error && Boolean(error.codigo),
  );
});

test('una respuesta sin lista de resultados no se interpreta como cero confirmado', async () => {
  const salida = await buscarPorArticulo({
    slug: 'mendoza',
    art: '1741',
    buscar: async ({ q }) => q === 'art 1741'
      ? { ok: true, total: 0 }
      : { ok: true, total: 0, resultados: [], siguienteDesde: null },
  });

  assert.equal(salida.total, 0);
  assert.equal(salida.totalParcial, true);
  assert.match(salida.porArticulo.formas[0].error, /resultados ausentes/);
  assert.equal(salida.porArticulo.formas[1].totalParcial, false);
});

test('si todas las respuestas tienen resultados malformados, se informa fallo de fuente', async () => {
  await assert.rejects(
    buscarPorArticulo({
      slug: 'mendoza',
      art: '1741',
      buscar: async () => ({ ok: true, total: 0, resultados: {} }),
    }),
    (error) => error instanceof Error && Boolean(error.codigo),
  );
});


test('fichas sin identificador se descartan sin anunciar cobertura completa', async () => {
  const salida = await buscarPorArticulo({
    slug: 'mendoza',
    art: '1741',
    buscar: async ({ q }) => q === 'art 1741'
      ? { total: 2, resultados: [{ id: 'fallo-1' }, { caratula: 'Ficha incompleta' }], siguienteDesde: null }
      : { total: 0, resultados: [], siguienteDesde: null },
  });

  assert.equal(salida.total, 1);
  assert.equal(salida.revisados, 2);
  assert.equal(salida.totalParcial, true);
  assert.equal(salida.porArticulo.formas[0].totalParcial, true);
  assert.equal(salida.porArticulo.formas[1].totalParcial, false);
  assert.deepEqual(salida.resultados.map((x) => x.id), ['fallo-1']);
});
