/**
 * Configuracion central del servidor.
 *
 * Todo lo que puede cambiar entre tu maquina y un servidor real vive aca.
 * Los valores se leen de variables de entorno y, si no existen, se usa un
 * default sensato para desarrollo local.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));

/** Raiz del proyecto (una carpeta arriba de /backend, donde vive frontend/). */
export const RAIZ = path.resolve(aqui, '..');

/** Carpeta de archivos estaticos que sirve el backend (hermana de /backend). */
export const DIR_PUBLICO = path.join(RAIZ, 'frontend');

/**
 * Donde va lo que TIENE que sobrevivir a un despliegue.
 *
 * El problema, medido y no supuesto: hasta ahora todo el estado de runtime
 * —cuentas, indice, cache— se guardaba dentro de la carpeta del propio
 * codigo. En App Service, publicar reemplaza esa carpeta entera, asi que
 * cada vez que se subia un cambio se borraba todo. Comprobado el 4/9/2026:
 * el indice tenia 813 registros por la manana y quedo en 238 despues de
 * tres publicaciones. Lo grave no era el indice —eso se vuelve a juntar—
 * sino las CUENTAS: cada publicacion borraba los usuarios registrados y
 * todo lo que tuvieran guardado.
 *
 * En App Service, /home es almacenamiento persistente de verdad y vive
 * fuera de lo que el despliegue reemplaza. Se detecta por las variables
 * que la propia plataforma define; en cualquier otro lado (tu maquina,
 * otro hosting) se sigue usando la carpeta de siempre, asi que no cambia
 * nada para desarrollo local.
 *
 * Se puede forzar con DIR_DATOS si algun dia el hosting es otro.
 */
const enAppService = Boolean(process.env.WEBSITE_INSTANCE_ID || process.env.WEBSITE_SITE_NAME);
export const DIR_DATOS = process.env.DIR_DATOS
  ? path.resolve(process.env.DIR_DATOS)
  : (enAppService ? '/home/datos' : aqui);

/** True cuando los datos NO estan junto al codigo (o sea, sobreviven). */
export const DATOS_PERSISTEN = DIR_DATOS !== aqui;

/** Carpeta donde se guarda el cache en disco (propia de este backend). */
export const DIR_CACHE = process.env.DIR_CACHE
  ? path.resolve(process.env.DIR_CACHE)
  : path.join(DIR_DATOS, 'cache');

/**
 * Carpeta donde vive el indice propio (la "copia guardada" de lo que se fue
 * buscando en los indexadores, ej. lib/indiceMza.js). A diferencia de
 * DIR_CACHE, esto no vence: es la base incremental del robot.
 */
export const DIR_INDICE = process.env.DIR_INDICE
  ? path.resolve(process.env.DIR_INDICE)
  : path.join(DIR_DATOS, 'indice');

/**
 * Carpeta donde Tesseract guarda el modelo del idioma que descarga la
 * primera vez que se usa el OCR (unos 3-4 MB). Sin esto, la libreria lo
 * tira suelto en el directorio desde donde se arranca el proceso — ni
 * organizado ni obviamente en un lugar escribible en todos los hostings.
 */
export const DIR_OCR_CACHE = process.env.DIR_OCR_CACHE
  ? path.resolve(process.env.DIR_OCR_CACHE)
  : path.join(DIR_DATOS, 'ocr-cache');

/** Carpeta donde viven las cuentas de usuario y sus sesiones. Nunca al repo. */
export const DIR_USUARIOS = process.env.DIR_USUARIOS
  ? path.resolve(process.env.DIR_USUARIOS)
  : path.join(DIR_DATOS, 'usuarios');

/** Puerto del servidor HTTP. */
export const PUERTO = Number(process.env.PORT || 3000);

/**
 * Origenes permitidos para CORS.
 *
 * Si abris index.html desde el propio servidor (http://localhost:3000) no
 * hace falta CORS porque es el mismo origen. Esta lista existe para cuando
 * abris el frontend desde otro puerto, por ejemplo Live Server de VS Code
 * en el 5500, o desde un dominio distinto.
 *
 * Se define con CORS_ORIGENES separando por comas. El valor "*" habilita
 * cualquier origen: comodo para probar, desaconsejado si lo publicas.
 */
const ORIGENES_CORS_BASE = (
  process.env.CORS_ORIGENES ||
  'http://localhost:3000,http://127.0.0.1:3000,http://localhost:5500,http://127.0.0.1:5500'
).split(',').map((s) => s.trim()).filter(Boolean);

// El frontend público se publica en GitHub Pages y consulta este backend
// cross-origin. No depender de que una variable manual de Azure recuerde
// incluirlo: si falta, todos los buscadores parecen «caídos» en el navegador
// aunque la API responda perfectamente desde curl o desde GitHub Actions.
const ORIGENES_CORS_PUBLICOS = ['https://luciazgagliardi.github.io'];
export const CORS_ORIGENES = [...new Set([...ORIGENES_CORS_BASE, ...ORIGENES_CORS_PUBLICOS])];

/** Milisegundos maximos que esperamos a que el sitio de origen responda. */
export const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 25000);

/**
 * Relevo para sitios que le niegan la conexión al datacenter publicado.
 *
 * El TSJ de CABA (www.tsjbaires.gov.ar) está detrás de Cloudflare, que le
 * responde 403 a las IP de los centros de datos (Azure): por eso, en el
 * sitio publicado, sus PDF no se pueden leer y los resultados de CABA salen
 * sin pasaje. Una conexión doméstica o un Worker de Cloudflare sí pasan.
 * RELE_URL es la dirección de un Worker propio (ver relay/cloudflare-worker.js)
 * y RELE_CLAVE la clave compartida con él, para que nadie más lo use.
 * Sin RELE_URL no cambia nada.
 */
export const RELE_URL = process.env.RELE_URL || '';
export const RELE_CLAVE = process.env.RELE_CLAVE || '';

/** API key del proxy usado por el buscador del TSJ CABA. */
export const SCRAPER_API_KEY = process.env.SCRAPER_API_KEY || '';

/**
 * API key de Anthropic, para proponer anillos nuevos del tesauro de
 * sinonimia (ver lib/proponerAnillo.js).
 *
 * Sin esto configurado no se rompe nada: la busqueda y el tesauro andan
 * igual, y lo unico que no aparece es el boton que pide una propuesta.
 * Va SOLO aca, del lado del servidor: el frontend es un archivo publico
 * que cualquiera puede leer entero, y una clave ahi seria una cuenta
 * ajena gastando plata de la duena del proyecto.
 */
export const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';

/**
 * Si es false, apaga el OCR de PDFs escaneados (ver lib/ocr.js) sin tocar
 * código: sirve para un plan de hosting chico donde renderizar páginas y
 * correr Tesseract sale muy caro en CPU/memoria.
 */
export const OCR_HABILITADO =
  String(process.env.OCR_HABILITADO ?? 'true').toLowerCase() !== 'false';

/**
 * Cuantas paginas como mucho se procesan con OCR en un mismo pedido.
 *
 * El default es bajo a proposito, medido en vivo contra el plan de Azure
 * publicado: 6 paginas tardaron 170 segundos (~28s/pagina) — esta CPU
 * compartida es aproximadamente 11 veces mas lenta que una notebook comun
 * para este trabajo. Un expediente de 20 paginas con ese ritmo tardaria
 * unos 9 minutos y la plataforma cortaria la conexion sola bastante antes
 * de terminar (ver OCR_TIMEOUT_MS). Un escaneo de una sentencia puntual
 * son pocas paginas, asi que no debería hacer falta subir esto salvo en
 * un hosting con mas CPU.
 */
export const OCR_MAX_PAGINAS = Number(process.env.OCR_MAX_PAGINAS || 6);

/**
 * Milisegundos maximos que se espera al OCR completo (todas las paginas)
 * antes de abandonar con un error prolijo. Aparte de TIMEOUT_MS —que es
 * solo para la descarga— porque el OCR en si mismo puede tardar mucho mas
 * que cualquier otro pedido de esta API, sobre todo en un plan de hosting
 * con poca CPU (ver la nota de OCR_MAX_PAGINAS). Puesto bien por debajo de
 * donde Azure App Service corta las conexiones inactivas (unos 230s) para
 * que sea este codigo el que responda con un error claro, y no la
 * plataforma cortando la conexion en silencio.
 */
export const OCR_TIMEOUT_MS = Number(process.env.OCR_TIMEOUT_MS || 180000);

/** Tamano maximo de descarga en bytes. Por defecto 25 MB. */
export const MAX_BYTES = Number(process.env.MAX_BYTES || 25 * 1024 * 1024);

/** Cantidad maxima de redirecciones que seguimos a mano. */
export const MAX_REDIRECCIONES = Number(process.env.MAX_REDIRECCIONES || 5);

/** Horas que dura una entrada del cache antes de volver a pedir el documento. */
export const CACHE_HORAS = Number(process.env.CACHE_HORAS || 24);

/** Milisegundos minimos entre dos pedidos al mismo host de origen. */
export const ESPERA_POR_HOST_MS = Number(process.env.ESPERA_POR_HOST_MS || 1500);

/**
 * Cuantas peticiones acepta la API por navegador y cada cuanto se reinicia
 * la cuenta. El limite existe para no castigar a los servidores oficiales.
 *
 * Es configurable porque el numero razonable depende del uso: una persona
 * buscando a mano no llega ni cerca de 40, pero una pagina de resultados que
 * completa los pasajes de a tandas gasta varias por busqueda, y una prueba
 * automatica contra el servidor local necesita muchisimas mas.
 */
export const LIMITE_PETICIONES = Number(process.env.LIMITE_PETICIONES || 120);
export const LIMITE_VENTANA_MS = Number(process.env.LIMITE_VENTANA_MS || 5 * 60 * 1000);
/** Por IP y por fuente oficial, en la misma ventana: cada búsqueda en todas las
 * bases hace hasta ~5 pedidos a una fuente (variantes, conteo, páginas). */
export const LIMITE_BUSQUEDAS_POR_FUENTE = Number(process.env.LIMITE_BUSQUEDAS_POR_FUENTE || 60);
/** Fragmentos (pasajes) de una fuente: hasta ~15 por búsqueda. */
export const LIMITE_FRAGMENTOS_POR_FUENTE = Number(process.env.LIMITE_FRAGMENTOS_POR_FUENTE || 300);

/**
 * Lo mismo, pero solo para el verificador de citas (POST /api/verificar-cita).
 *
 * Necesita un limite propio porque cada pedido no es una cuenta local: es
 * hasta dos busquedas de verdad contra buscadores oficiales, con su espera
 * de cortesia entre pedidos. Sin esto, alguien pegando citas en bucle le
 * manda a esos sitios mucho mas trafico del que este proyecto se permite.
 *
 * El numero es mas alto que el del OCR (6) porque verificar una cita es
 * barato para NUESTRO servidor —parsear texto y esperar una respuesta— y
 * mas bajo que el general (120) porque el costo lo paga un tercero. Treinta
 * cada quince minutos alcanza para revisar la jurisprudencia de un escrito
 * entero de una sentada, que es el caso de uso real.
 */
export const LIMITE_CITAS = Number(process.env.LIMITE_CITAS || 30);
export const LIMITE_CITAS_VENTANA_MS = Number(process.env.LIMITE_CITAS_VENTANA_MS || 15 * 60 * 1000);

/**
 * User-Agent con el que nos presentamos.
 *
 * Identificarse es buena practica y buena educacion: si un organismo ve
 * trafico raro, tiene a quien escribirle en vez de bloquear a ciegas.
 * Cambia el mail por el tuyo antes de usarlo fuera de tu maquina.
 */
export const USER_AGENT =
  process.env.USER_AGENT ||
  'JurisEtDeJure/1.0 (extractor personal de sentencias; contacto: cambiar@tu-mail.com)';

/**
 * Si es true, el proxy acepta cualquier dominio publico en vez de limitarse
 * a la lista de abajo. Las protecciones contra IPs privadas siguen activas
 * igual: eso no se puede apagar.
 */
export const PERMITIR_CUALQUIER_DOMINIO =
  String(process.env.PERMITIR_CUALQUIER_DOMINIO || 'false').toLowerCase() === 'true';

/**
 * Solo para las pruebas automaticas: habilita descargar de 127.0.0.1.
 * Nunca lo pongas en true en un servidor de verdad.
 */
export const PERMITIR_RED_PRIVADA =
  String(process.env.PERMITIR_RED_PRIVADA || 'false').toLowerCase() === 'true';

/**
 * Dominios de los que aceptamos descargar.
 *
 * Se compara contra el host final, ya resueltas las redirecciones, y acepta
 * subdominios: "csjn.gov.ar" habilita tambien "sjconsulta.csjn.gov.ar".
 *
 * Son las mismas fuentes oficiales del catalogo de Juris et de jure.
 */
export const DOMINIOS_PERMITIDOS = [
  // Mendoza
  'jus.mendoza.gov.ar',
  'jusmendoza.gob.ar',
  'mpfmza.jus.mendoza.gov.ar',
  'mpfmza.gob.ar',
  'boletinoficial.mendoza.gov.ar',
  'boe.mendoza.gov.ar',
  'legislaturamendoza.gov.ar',
  'senadomendoza.gob.ar',
  'mendoza.gov.ar',
  'mendoza.gob.ar',
  'tribunaldecuentas.mendoza.gov.ar',
  'irrigacion.gov.ar',
  'colabogmza.com.ar',
  'jusdeleste.com.ar',
  'magistradosmza.com.ar',
  'mendozalegal.com',
  'uncuyo.edu.ar',
  'bdigital.uncu.edu.ar',

  // Nacional y federal
  'csjn.gov.ar',
  'csjn.gob.ar',
  'pjn.gov.ar',
  'cij.gov.ar',
  'saij.gob.ar',
  'infoleg.gob.ar',
  'boletinoficial.gob.ar',
  'argentina.gob.ar',
  'mpf.gob.ar',
  'mpd.gov.ar',
  'consejomagistratura.gov.ar',
  'justicia.ar',
  'electoral.gob.ar',
  'trabajo.gob.ar',

  // Provincias
  'scba.gov.ar',
  'justiciacordoba.gob.ar',
  'justiciasantafe.gov.ar',
  'juscatamarca.gob.ar',
  'jussanjuan.gov.ar',
  'justiciasanluis.gov.ar',
  'jusneuquen.gov.ar',
  'jusrionegro.gov.ar',
  'jussantiago.gov.ar',
  'jusbaires.gob.ar',
  // Sitios oficiales de bases que ya se consultan (sin ellos el Lector no abría
  // sus documentos ni se podía verificar el pasaje: en Jujuy, de 20 fallos de
  // Cámara se mostraban 2).
  'justiciajujuy.gov.ar',
  'justiciacatamarca.gob.ar',
  'juschubut.gov.ar',
  'jussantacruz.gob.ar',
  'jussantiago.gov.ar',
  'api.tsj-sc.inteligencialegal.com.ar', // proveedor del buscador del TSJ de Santa Cruz
  'jurisprudencia-tfn.ar',
  'jurisprudenciatfn.mecon.gob.ar',
  'tsjbaires.gob.ar',
  'tsjbaires.gov.ar',

  // Internacional
  'corteidh.or.cr',
  'oas.org',
  'echr.coe.int',
  'coe.int',
  'ohchr.org',
  'icj-cij.org',
  'icc-cpi.int',
  'legal-tools.org',
  'curia.europa.eu',
  'europa.eu',
  'refworld.org',
  'tprmercosur.org',
  'worldlii.org',
  'poderjudicial.es',
  'tribunalconstitucional.es',
  'corteconstitucional.gov.co',
  'scjn.gob.mx',
  'stf.jus.br',
  'stj.jus.br',
  'pjud.cl',
  'poderjudicial.gub.uy',
  'tc.gob.pe',
  'supremecourt.gov',
  'courtlistener.com',
  'uncitral.un.org',
  'un.org',

  // Doctrina de acceso libre
  'pensamientopenal.com.ar',
  'diariojudicial.com',
  'scielo.org.ar',
  'dialnet.unirioja.es', // buscador propio, ver lib/indiceDialnet.js
  'sedici.unlp.edu.ar',
];
