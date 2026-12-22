import { Router } from 'express';
import { reviewPagoSchema } from '@mi-potrero/shared';
import {
  darDeBajaInscripcion,
  revisarPagoInscripcion,
} from './inscripciones.service.js';

export const inscripcionesRouter = Router();

inscripcionesRouter.patch('/:id/pago', async (req, res, next) => {
  try {
    const parsed = reviewPagoSchema.parse(req.body);
    const inscripcion = await revisarPagoInscripcion(req.params.id, parsed);
    res.json({ data: inscripcion });
  } catch (err) {
    next(err);
  }
});

inscripcionesRouter.post('/:id/baja', async (req, res, next) => {
  try {
    const sinPenalidad = Boolean(req.body?.sinPenalidad);
    const resultado = await darDeBajaInscripcion({
      inscripcionId: req.params.id,
      forzarSinPenalidad: sinPenalidad,
    });
    res.json({ data: resultado });
  } catch (err) {
    next(err);
  }
});
