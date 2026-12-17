/**
 * El texto completo de los fallos de Mendoza (las páginas vertexto.php del
 * Poder Judicial) y lo que se puede leer de él sin IA: el CUIJ, la instancia,
 * la parte resolutiva y qué se resolvió.
 *
 * Lo usan scripts/textosMza.mjs (que baja los textos a acervo/mza/textos.db)
 * y scripts/analizarMza.mjs (que arma plenarios, cadenas por CUIJ,
 * estadísticas por tribunal y montos de indemnización).
 */
import { decodeHTML } from 'entities';

/** HTML de vertexto.php → texto plano con saltos de línea. */
export function htmlATexto(html) {
  const sinBasura = String(html || '')
    // los saltos de línea del código HTML son espacios (el procesador del tribunal corta renglones en cualquier lado)
    .replace(/[\r\n]+/g, ' ')
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/h\d>|<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHTML(sinBasura)
    .replace(/ /g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** CUIJ del encabezado: { cuij: '13-05721724-8/1', base: '13-05721724-8', sufijo: 1 } */
export function cuijDe(texto) {
  const m = /CUIJ:?\s*(13-\d{8}-\d)(?:\s*\/\s*(\d{1,2}))?/.exec(String(texto || '').slice(0, 3000));
  if (!m) return null;
  return { cuij: m[2] ? `${m[1]}/${m[2]}` : m[1], base: m[1], sufijo: m[2] ? Number(m[2]) : 0 };
}

const plano = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** 3 = Suprema Corte, 2 = Cámara de apelaciones, 1 = primera instancia o instancia única. */
export function instanciaDe(tribunal) {
  const t = plano(tribunal);
  if (/suprema corte/.test(t)) return 3;
  if (/camara/.test(t) && /trabajo/.test(t)) return 1; // en Mendoza la Cámara del Trabajo juzga en única instancia
  if (/camara|apelacion/.test(t)) return 2;
  return 1;
}

/** El fuero, a partir del tribunal y la materia. */
export function fueroDe(tribunal, materia, caratula) {
  const t = plano(`${tribunal} ${materia}`);
  if (/trabajo|laboral|1ct/.test(t)) return 'Laboral';
  if (/penal|crimen|ejecucion penal|garantias/.test(t)) return 'Penal';
  if (/familia/.test(t)) return 'Familia';
  if (/tributar|fiscal/.test(t)) return 'Tributario';
  if (/administrativ|a\.p\.a|accion procesal/.test(t) || /accion procesal administrativa|a\.p\.a/.test(plano(caratula))) return 'Contencioso administrativo';
  if (/civil|comercial|minas|paz|1cc/.test(t)) return 'Civil y comercial';
  return 'Otros';
}

/** La parte resolutiva: lo que sigue al último «RESUELVE» / «FALLA» / «SENTENCIA:». */
export function resolutivo(texto) {
  const t = String(texto || '');
  const re = /\b(R\s?E\s?S\s?U\s?E\s?L\s?V\s?[EO]|F\s?A\s?L\s?L\s?A|DECIDE)\b\s*:?/g;
  let ultimo = -1, m;
  while ((m = re.exec(t))) ultimo = m.index + m[0].length;
  if (ultimo < 0) {
    const s = t.lastIndexOf('SENTENCIA');
    if (s < 0) return '';
    ultimo = s;
  }
  return t.slice(ultimo, ultimo + 2500);
}

/**
 * Qué se resolvió, leído del primer punto del resolutivo:
 *  { sobre: 'recurso' | 'demanda' | null, resultado: 'admite' | 'parcial' | 'rechaza' | null }
 */
export function resultadoDe(texto) {
  const r = plano(resolutivo(texto)).replace(/\s+/g, ' ');
  if (!r) return { sobre: null, resultado: null };
  // el primer punto (I., 1), etc.) suele ser el que decide
  const primero = r.slice(0, 700);
  const sobre = /recurso|apelacion|casacion|inconstitucionalidad|queja/.test(primero) ? 'recurso'
    : /demanda|accion|pretension|reclamo/.test(primero) ? 'demanda' : null;
  let resultado = null;
  if (/(hacer|hace|hago|haciendo) lugar (parcialmente|en forma parcial|de manera parcial)|parcialmente (procedente|admitid|el recurso|la demanda)|admitir parcialmente|acoger parcialmente/.test(primero)) resultado = 'parcial';
  else if (/(no hacer|no ha lugar|no hace) lugar|rechaz|desestim|declarar (formalmente )?(improcedente|inadmisible|desierto)|declarar mal concedid/.test(primero)) resultado = 'rechaza';
  else if (/(hacer|hace|hago|haciendo) lugar|admitir|acoger|revocar|anular|casar la sentencia|declarar procedente/.test(primero)) resultado = 'admite';
  return { sobre, resultado };
}

/** ¿Hubo disidencia? Los apellidos que aparecen cerca de «disidencia». */
export function disidenciaDe(texto) {
  const t = String(texto || '');
  if (!/disidencia/i.test(t)) return null;
  const voto = /(?:en disidencia|voto en disidencia|mi disidencia|disidencia (?:parcial|total))/i.exec(t);
  return voto ? { hay: true } : null;
}

/** Fecha «dd/mm/aaaa» → { anio, mes } */
export function fechaDe(f) {
  const m = /(\d{1,2})[/.-](\d{1,2})[/.-]((?:19|20)\d{2})/.exec(String(f || ''));
  return m ? { dia: Number(m[1]), mes: Number(m[2]), anio: Number(m[3]), iso: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` } : null;
}
