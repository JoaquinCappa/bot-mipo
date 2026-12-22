import { Router } from 'express';
import {
  ETIQUETA_JUGADOR,
  FORMATO_JUEGO,
  updateJugadorSchema,
  type EtiquetaJugador,
  type FormatoJuego,
} from '@mi-potrero/shared';
import {
  actualizarJugador,
  listarJugadores,
} from './jugadores.service.js';

export const jugadoresRouter = Router();

jugadoresRouter.get('/', async (req, res, next) => {
  try {
    const formatoRaw = typeof req.query.formato === 'string' ? req.query.formato : undefined;
    const etiquetaRaw = typeof req.query.etiqueta === 'string' ? req.query.etiqueta : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const confiabilidadMin =
      typeof req.query.confiabilidadMin === 'string' && req.query.confiabilidadMin !== ''
        ? Number(req.query.confiabilidadMin)
        : undefined;

    const formato = FORMATO_JUEGO.includes(formatoRaw as FormatoJuego)
      ? (formatoRaw as FormatoJuego)
      : undefined;

    const etiqueta = ETIQUETA_JUGADOR.includes(etiquetaRaw as EtiquetaJugador)
      ? (etiquetaRaw as EtiquetaJugador)
      : undefined;

    const jugadores = await listarJugadores({
      formato,
      etiqueta,
      confiabilidadMin,
      search,
    });

    res.json({ data: jugadores });
  } catch (err) {
    next(err);
  }
});

jugadoresRouter.patch('/:id', async (req, res, next) => {
  try {
    const parsed = updateJugadorSchema.parse(req.body);
    const jugador = await actualizarJugador(req.params.id, parsed);
    res.json({ data: jugador });
  } catch (err) {
    next(err);
  }
});
