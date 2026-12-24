import { Router } from 'express';
import {
  createPartidoSchema,
  inscribirManualSchema,
  updatePartidoSchema,
} from '@mi-potrero/shared';
import { importarListaManualEnPartido } from '../../bot/handlers/lista-grupo.handler.js';
import { inscribirJugador } from '../inscripciones/inscripciones.service.js';
import {
  actualizarPartido,
  crearPartido,
  finalizarPartido,
  listarPartidos,
  obtenerPartidoActivoDetalle,
  obtenerPartidoDetalle,
} from './partidos.service.js';

export const partidosRouter = Router();

partidosRouter.get('/', async (_req, res, next) => {
  try {
    const partidos = await listarPartidos();
    res.json({ data: partidos });
  } catch (err) {
    next(err);
  }
});

partidosRouter.get('/activo', async (_req, res, next) => {
  try {
    const partido = await obtenerPartidoActivoDetalle();
    res.json({ data: partido });
  } catch (err) {
    next(err);
  }
});

partidosRouter.get('/:id', async (req, res, next) => {
  try {
    const partido = await obtenerPartidoDetalle(req.params.id);
    res.json({ data: partido });
  } catch (err) {
    next(err);
  }
});

partidosRouter.post('/', async (req, res, next) => {
  try {
    const parsed = createPartidoSchema.parse(req.body);
    const partido = await crearPartido(parsed);
    res.status(201).json({ data: partido });
  } catch (err) {
    next(err);
  }
});

partidosRouter.patch('/:id', async (req, res, next) => {
  try {
    const parsed = updatePartidoSchema.parse(req.body);
    const partido = await actualizarPartido(req.params.id, parsed);
    res.json({ data: partido });
  } catch (err) {
    next(err);
  }
});

partidosRouter.post('/:id/finalizar', async (req, res, next) => {
  try {
    const partido = await finalizarPartido(req.params.id);
    res.json({ data: partido });
  } catch (err) {
    next(err);
  }
});

partidosRouter.post('/:id/inscribir', async (req, res, next) => {
  try {
    const parsed = inscribirManualSchema.parse(req.body);
    const resultado = await inscribirJugador({
      partidoId: req.params.id,
      telefono: parsed.telefono,
      nombre: parsed.nombre,
      nombreExplicit: true,
      anotadoPor: 'Admin (Panel)',
    });
    res.status(201).json({ data: resultado });
  } catch (err) {
    next(err);
  }
});

partidosRouter.post('/:id/importar-lista', async (req, res, next) => {
  try {
    const texto = typeof req.body?.texto === 'string' ? req.body.texto : '';
    const data = await importarListaManualEnPartido({
      partidoId: req.params.id,
      texto,
      anotadoPor: 'Mi Potrero',
    });
    res.status(201).json({ data });
  } catch (err) {
    next(err);
  }
});
