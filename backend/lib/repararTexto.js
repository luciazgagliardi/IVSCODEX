// Arregla errores de codificación que traen algunas fuentes oficiales y que un
// abogado ve como faltas en el fallo: la «ü» que llega como «³» (antig³edad),
// la «ñ» que se pierde (Santiago del Estero: «dao moral», «aos»), la «Ñ»
// mayúscula en medio de una palabra en minúscula (CompaÑía) y la raya que
// llega como «?» («?v. fs. 5/10?»). Sólo toca casos que no pueden ser texto
// legítimo; las direcciones, los identificadores y los números no se tocan.

const PALABRAS_SIN_ENIE = [
  // [palabra sin ñ (en minúscula), con ñ]
  ['dao', 'daño'], ['daos', 'daños'], ['aos', 'años'], ['ao', 'año'],
  ['seor', 'señor'], ['seora', 'señora'], ['seores', 'señores'], ['seoras', 'señoras'],
  ['nio', 'niño'], ['nios', 'niños'], ['nia', 'niña'], ['nias', 'niñas'],
  ['compaa', 'compañía'], ['compaia', 'compañía'], ['compaias', 'compañías'],
  ['desempeo', 'desempeño'], ['diseo', 'diseño'], ['pequeo', 'pequeño'],
  ['dueo', 'dueño'], ['duea', 'dueña'], ['sealar', 'señalar'], ['seal', 'señal'],
  ['seala', 'señala'], ['sealado', 'señalado'], ['sealada', 'señalada'],
  ['enseanza', 'enseñanza'], ['espaol', 'español'], ['espaola', 'española'],
  ['cumpleaos', 'cumpleaños'], ['antigedad', 'antigüedad'],
];
const MAPA = new Map(PALABRAS_SIN_ENIE);
const RE_PALABRAS = new RegExp(`(?<![\\p{L}\\d])(${PALABRAS_SIN_ENIE.map(([a]) => a).join('|')})(?![\\p{L}\\d])`, 'giu');

function conMayusculas(original, arreglo) {
  if (original === original.toUpperCase()) return arreglo.toUpperCase();
  if (original[0] === original[0].toUpperCase()) return arreglo[0].toUpperCase() + arreglo.slice(1);
  return arreglo;
}

export function repararTexto(s) {
  if (typeof s !== 'string' || s.length < 2) return s;
  let t = s;
  // «antig³edad», «ling³ística»: el «³» entre dos letras es una «ü»
  if (t.includes('³')) t = t.replace(/(\p{L})³(\p{L})/gu, (_, a, b) => a + (a === a.toUpperCase() && b === b.toUpperCase() ? 'Ü' : 'ü') + b);
  // «CompaÑía»: una Ñ mayúscula entre minúsculas
  if (/[ÑÁÉÍÓÚ]/.test(t)) t = t.replace(/(\p{Ll})([ÑÁÉÍÓÚ])(\p{Ll})/gu, (_, a, b, c) => a + b.toLowerCase() + c);
  // la raya convertida en «?»: « ?v. fs.» (un ? que abre) y «$ 11.000.?)» (tras un punto)
  if (t.includes('?')) {
    t = t.replace(/(^|[\s(])\?(?=\p{L})/gu, '$1—');
    t = t.replace(/(\p{L}|\d)\.\?(?=[\s).,;]|$)/gu, '$1.—');
    t = t.replace(/(\d)\?(?=[).,;])/gu, (m, d, i, todo) => (todo.lastIndexOf('¿', i) > todo.lastIndexOf('.', i - 1) ? m : d + '—'));
  }
  // palabras a las que les falta la ñ
  if (RE_PALABRAS.test(t)) {
    RE_PALABRAS.lastIndex = 0;
    // «Dao» con mayúscula inicial y sola puede ser un apellido: se deja
    t = t.replace(RE_PALABRAS, (m) => (m === 'Dao' || m === 'Nio' || m === 'Nia' ? m : conMayusculas(m, MAPA.get(m.toLowerCase()))));
  }
  RE_PALABRAS.lastIndex = 0;
  return t;
}

const NO_TOCAR = /^(url|urls|link|links|href|id|ide|ids|slug|fuente|clave|cuij|hash|codigo|tipo|uf|enlace|enlaces|archivo|ruta|origen|token|clave_?api|correo|email)$/i;

// Repara en profundidad las cadenas de una respuesta JSON, sin tocar claves de
// identificación ni direcciones (todo lo que empiece con http).
export function repararRespuesta(v, clave = '', prof = 0) {
  if (prof > 8) return v;
  if (typeof v === 'string') {
    if (NO_TOCAR.test(clave) || /^https?:\/\//i.test(v) || /^url/i.test(clave)) return v;
    return repararTexto(v);
  }
  if (Array.isArray(v)) return v.map((x) => repararRespuesta(x, clave, prof + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = repararRespuesta(v[k], k, prof + 1);
    return o;
  }
  return v;
}

// Middleware: aplica la reparación a lo que devuelven las rutas de búsqueda y del Lector.
export function middlewareReparar(req, res, next) {
  const json = res.json.bind(res);
  res.json = (cuerpo) => {
    try { return json(repararRespuesta(cuerpo)); } catch { return json(cuerpo); }
  };
  next();
}
