import { Router } from 'express';
import {
  createPartidoSchema,
  inscribirManualSchema,
  updatePartidoSchema,
} from '@mi-potrero/shared';
import { prisma } from '../../db/prisma.js';
import { parsearListaNumeradaGrupo } from '../../bot/handlers/lista-grupo.handler.js';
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
    });
    res.status(201).json({ data: resultado });
  } catch (err) {
    next(err);
  }
});

partidosRouter.post('/:id/importar-lista', async (req, res, next) => {
  try {
    const texto = typeof req.body?.texto === 'string' ? req.body.texto : '';
    const parsed = parsearListaNumeradaGrupo(texto);
    const nombres =
      parsed.ocupados.length > 0
        ? parsed.ocupados.map((o) => o.nombre)
        : texto
            .split(/\r?\n/)
            .map((l: string) => l.replace(/^\s*\d{1,2}[\.\-\)\:]\s*/, '').trim())
            .filter((l: string) => l.length >= 2 && !/^(?:libre|disponible)$/i.test(l));

    let cargados = 0;
    for (let i = 0; i < nombres.length; i++) {
      const nom = nombres[i]!;
      const crm = await prisma.jugador.findFirst({
        where: { nombre: { equals: nom, mode: 'insensitive' } },
      });
      await inscribirJugador({
        partidoId: req.params.id,
        telefono: crm ? crm.telefono : `invitado_${Date.now()}_${i + 1}`,
        whatsappLid: crm?.whatsapp_lid ?? null,
        nombre: crm ? crm.nombre : nom,
        nombreExplicit: true,
      });
      cargados++;
    }

    const partido = await obtenerPartidoDetalle(req.params.id);
    res.status(201).json({ data: { cargados, partido } });
  } catch (err) {
    next(err);
  }
});
