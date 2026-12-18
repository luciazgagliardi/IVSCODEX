// Arranque exclusivo de la preview; no usar en producción.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { access } from 'node:fs/promises';

export function configuracionPreview(env) {
  const site=String(env.IVS_PREVIEW_SITE||"");
  if (!/^ivscodex-2-preview(?:-[a-z0-9]+)*$/.test(site) || String(env.WEBSITE_SITE_NAME||"").toLowerCase()!==site)
    throw new Error("Preview: se requiere una aplicación Azure independiente con nombre ivscodex-2-preview*");
  if (env.WEBSITE_SLOT_NAME && String(env.WEBSITE_SLOT_NAME).toLowerCase()!=="production")
    throw new Error("Preview: no usar un slot de despliegue");
  for (const key of ["RELE_URL","RELE_CLAVE","SCRAPER_API_KEY","ANTHROPIC_API_KEY","ADMIN_TOKEN","AZURE_WEBAPP_PUBLISH_PROFILE"])
    if (env[key]) throw new Error("Preview: no se admite configuración heredada: "+key);
  const root="/home/ivscodex-2-preview-data";
  const fixed={IVS_PREVIEW:"1",DIR_DATOS:root,DIR_CACHE:root+"/cache",DIR_INDICE:root+"/indice",DIR_OCR_CACHE:root+"/ocr-cache",DIR_USUARIOS:root+"/usuarios",DIR_ACERVO:root+"/acervo",DIR_ACERVO_DATOS:fileURLToPath(new URL("./preview-seed/", import.meta.url)),COSECHA_CABA:"0",CORPUS_CORTEIDH:"0",PERMITIR_RED_PRIVADA:"false",PERMITIR_CUALQUIER_DOMINIO:"false",CORS_ORIGENES:""};
  for(const [key,value] of Object.entries(fixed)) if(env[key] && env[key]!==value) throw new Error("Preview: configuración incompatible: "+key);
  return fixed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  Object.assign(process.env, configuracionPreview(process.env));
  // La aplicación no puede rescatar cuentas ni índices de la carpeta empaquetada.
  for (const dir of ['usuarios', 'indice', 'ocr-cache', 'cache', 'acervo-datos']) {
    try { await access(new URL('./'+dir, import.meta.url)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    throw new Error('Preview: datos de runtime empaquetados: '+dir);
  }
  // El índice inicial procede exclusivamente de respaldos versionados del paquete.
  await access(new URL('./preview-seed/manifiesto.json', import.meta.url));
  // Importación dinámica: config.js lee el entorno al cargar el módulo.
  await import('./index.js');
}
