/**
 * Lo que se lee del texto completo de los fallos de Mendoza (lib/mzaDatos.js).
 *
 *   GET /api/mza/despues?ids=a,b      otra instancia que resolvió la misma causa (por CUIJ)
 *   GET /api/mza/plenarios            plenarios de la Suprema Corte, con su doctrina
 *   GET /api/mza/tribunales           cómo resuelve cada tribunal (fuero, desde, tema)
 *   GET /api/mza/sentencias           las sentencias de un tribunal detrás de cada porcentaje
 *   GET /api/mza/montos               montos de indemnización por rubro, llevados a hoy
 */
import express from 'express';
import { despuesDe, plenarios, tribunales, sentenciasTribunal, montos, estadoMza } from '../lib/mzaDatos.js';

export const routerMza = express.Router();
const txt = (v, n = 80) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

routerMza.get('/mza/despues', async (req, res, next) => {
  try {
    const ids = txt(req.query.ids, 4000).split(',').map((s) => s.trim()).filter((s) => /^[\w.:-]{1,80}$/.test(s));
    res.set('Cache-Control', 'public, max-age=600');
    res.json({ ok: true, despues: await despuesDe(ids) });
  } catch (e) { next(e); }
});
routerMza.get('/mza/plenarios', async (_req, res, next) => {
  try { res.set('Cache-Control', 'public, max-age=600'); res.json({ ok: true, plenarios: await plenarios() }); } catch (e) { next(e); }
});
routerMza.get('/mza/sentencias', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'public, max-age=600');
    res.json({ ok: true, ...(await sentenciasTribunal({ tribunal: txt(req.query.tribunal, 200), resultado: txt(req.query.resultado, 10),
      fuero: txt(req.query.fuero), desde: Number(req.query.desde) || 0, tema: txt(req.query.tema), pagina: Number(req.query.pagina) || 0 })) });
  } catch (e) { next(e); }
});
routerMza.get('/mza/tribunales', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'public, max-age=600');
    res.json({ ok: true, ...(await tribunales({ fuero: txt(req.query.fuero), desde: Number(req.query.desde) || 0, tema: txt(req.query.tema) })) });
  } catch (e) { next(e); }
});
routerMza.get('/mza/montos', async (req, res, next) => {
  try {
    const q = req.query;
    res.set('Cache-Control', 'public, max-age=600');
    res.json({ ok: true, ...(await montos({ rubro: txt(q.rubro), fuero: txt(q.fuero), incMin: txt(q.incMin, 6), incMax: txt(q.incMax, 6),
      edadMin: txt(q.edadMin, 3), edadMax: txt(q.edadMax, 3), desde: Number(q.desde) || 0, tema: txt(q.tema) })) });
  } catch (e) { next(e); }
});
routerMza.get('/mza/estado', async (_req, res, next) => {
  try { res.json({ ok: true, ...(await estadoMza()) }); } catch (e) { next(e); }
});
