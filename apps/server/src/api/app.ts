import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { DomainError } from '../utils/errors.js';
import { leerArchivoComprobante } from '../storage/comprobantes.storage.js';
import { requireAdminAuth } from './middlewares/auth.middleware.js';
import { jugadoresRouter } from '../modules/jugadores/jugadores.routes.js';
import { partidosRouter } from '../modules/partidos/partidos.routes.js';
import { inscripcionesRouter } from '../modules/inscripciones/inscripciones.routes.js';
import { getBotStatus } from '../bot/client.js';

export function createApp() {
  const app = express();

  app.use(
    cors({
      origin: env.CORS_ORIGIN,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'mi-potrero-server',
      timestamp: new Date().toISOString(),
    });
  });

  // Todas las rutas operativas del panel requieren autenticación admin
  app.use('/api/bot', requireAdminAuth);
  app.get('/api/bot/status', (_req, res) => {
    res.json({ data: getBotStatus() });
  });

  app.use('/api/partidos', requireAdminAuth, partidosRouter);
  app.use('/api/inscripciones', requireAdminAuth, inscripcionesRouter);
  app.use('/api/jugadores', requireAdminAuth, jugadoresRouter);

  app.get('/api/comprobantes/:filename', requireAdminAuth, async (req, res, next) => {
    try {
      const { buffer, contentType } = await leerArchivoComprobante(
        req.params.filename
      );
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(buffer);
    } catch (err) {
      next(err);
    }
  });

  // Manejador centralizado de errores
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: 'Datos inválidos en la solicitud',
        code: 'VALIDATION_ERROR',
        details: err.flatten(),
      });
      return;
    }

    if (err instanceof DomainError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
      return;
    }

    console.error('[API Error]', err);
    res.status(500).json({
      error: 'Error interno del servidor',
      code: 'INTERNAL_ERROR',
    });
  });

  return app;
}
