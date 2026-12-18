import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configuracionPreview } from '../preview-start.mjs';

const base = { IVS_PREVIEW_SITE: 'ivscodex-2-preview-qa', WEBSITE_SITE_NAME: 'ivscodex-2-preview-qa' };
test('preview separa cuentas, índice y tandas y desactiva cosechas', () => {
  const config = configuracionPreview(base);
  for (const key of ['DIR_DATOS','DIR_CACHE','DIR_INDICE','DIR_USUARIOS','DIR_ACERVO']) {
    assert.match(config[key], /^\/home\/ivscodex-2-preview-data(?:\/|$)/);
  }
  assert.equal(config.DIR_ACERVO_DATOS, new URL('../preview-seed/', import.meta.url).pathname);
  assert.equal(config.COSECHA_CABA, '0');
  assert.equal(config.CORPUS_CORTEIDH, '0');
  assert.equal(config.IVS_PREVIEW, '1');
});
for (const override of [
  { WEBSITE_SITE_NAME: 'IURIS' }, { IVS_PREVIEW_SITE: 'IURIS' },
  { WEBSITE_SLOT_NAME: 'staging' }, { DIR_DATOS: '/home/datos' },
  { DIR_ACERVO_DATOS: '/home/datos/acervo' }, { DIR_USUARIOS: '/home/datos/usuarios' }, { SCRAPER_API_KEY: 'dummy' },
  { RELE_URL: 'dummy' }, { RELE_CLAVE: 'dummy' }, { ANTHROPIC_API_KEY: 'dummy' },
  { ADMIN_TOKEN: 'dummy' }, { AZURE_WEBAPP_PUBLISH_PROFILE: 'dummy' },
  { COSECHA_CABA: '1' }, { CORPUS_CORTEIDH: '1' },
  { CORS_ORIGENES: '*' }, { PERMITIR_RED_PRIVADA: 'true' }
]) test('preview rechaza configuración incompatible: '+Object.keys(override)[0], () => {
  assert.throws(() => configuracionPreview({...base,...override}), /Preview:/);
});
test('frontend preview usa únicamente API del mismo origen', () => {
  const html = readFileSync(new URL('../../frontend/index.html', import.meta.url), 'utf8');
  const resolver = html.slice(html.indexOf('function detectarServidor(){'),html.indexOf('function detectarServidor(){')+500);
  assert.ok(resolver.includes('var candidatos=["/api"];'));
  assert.doesNotMatch(html, /iuris-cvehbxasbkbwccas\.brazilsouth-01\.azurewebsites\.net/i);
  assert.doesNotMatch(html.match(/connect-src[^;]+;/)?.[0] || '', /localhost:3000|azurewebsites\.net/i);
});
