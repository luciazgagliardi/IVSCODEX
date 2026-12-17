/**
 * El singular y el plural buscan lo mismo en el acervo: «daño moral» y «daños
 * morales» daban 5.580 y 184 resultados porque la raíz no distinguía plurales.
 *
 *   node --test test/raizPlural.prueba.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { consultaFts } from '../lib/acervoConsulta.js';

const mismo = (a, b) => assert.equal(consultaFts(a), consultaFts(b), `«${a}» y «${b}» deben buscar igual`);

test('el plural y el singular arman la misma consulta', () => {
  mismo('daño moral', 'daños morales');
  mismo('juez', 'jueces');
  mismo('ley', 'leyes');
  mismo('razón', 'razones');
  mismo('contrato de locación', 'contratos de locaciones');
  mismo('derecho', 'derechos');
  mismo('indemnización', 'indemnizaciones');
});

test('las palabras cortas no se mutilan', () => {
  assert.match(consultaFts('mes'), /"mes"\*/);
  assert.match(consultaFts('dos'), /"dos"\*/);
  assert.match(consultaFts('años'), /"anos"\*/);
});

test('la frase exacta no cambia', () => {
  assert.equal(consultaFts('daños morales', 'exacta'), '"danos morales"');
});

test('«arsénico» no trae a los que se llaman Arsenio', () => {
  const q = consultaFts('arsénico');
  assert.equal(q, '"arsenic"*');
  assert.doesNotMatch('arsenio', new RegExp('^' + q.replace(/["*]/g, '')));
  assert.equal(consultaFts('arsénica'), q);
});
