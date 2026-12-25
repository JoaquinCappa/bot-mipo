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
import {
  getBotStatus,
  getDebugEvents,
  refreshGroupsFromWhatsApp,
} from '../bot/client.js';
import { getRecentChatContext } from '../bot/context/chat-context.js';
import { auditarPagosPrivados } from '../bot/jobs/auditar-pagos-privados.job.js';
import {
  getActiveGroupJid,
  listEscalacionesHumanas,
  resolveEscalacionHumana,
  setActiveGroupJid,
  setStoredGeminiApiKey,
} from '../bot/postgres-auth-state.js';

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
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Todas las rutas operativas del panel requieren autenticación admin
  app.use('/api/bot', requireAdminAuth);
  app.get('/api/bot/status', async (_req, res, next) => {
    try {
      res.json({ data: await getBotStatus() });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/bot/ai-key', async (req, res, next) => {
    try {
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : '';
      await setStoredGeminiApiKey(apiKey);
      res.json({ data: await getBotStatus() });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/bot/escalations', async (_req, res, next) => {
    try {
      const escalations = await listEscalacionesHumanas();
      res.json({ data: escalations });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/bot/escalations/:id', async (req, res, next) => {
    try {
      await resolveEscalacionHumana(req.params.id);
      res.json({ data: { ok: true } });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/bot/groups', async (_req, res, next) => {
    try {
      const groups = await refreshGroupsFromWhatsApp();
      const activeGroupJid = env.GRUPO_PERMITIDO_JID || (await getActiveGroupJid());
      res.json({ data: { activeGroupJid, groups } });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/bot/active-group', async (req, res, next) => {
    try {
      const groupJid = typeof req.body?.groupJid === 'string' ? req.body.groupJid.trim() : '';
      if (!groupJid.endsWith('@g.us')) {
        res.status(400).json({ error: 'JID de grupo inválido' });
        return;
      }
      await setActiveGroupJid(groupJid);
      res.json({ data: await getBotStatus() });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/bot/debug', async (_req, res, next) => {
    try {
      const activeGroupJid = env.GRUPO_PERMITIDO_JID || (await getActiveGroupJid());
      const groupContext = activeGroupJid
        ? await getRecentChatContext(activeGroupJid, 30)
        : [];
      res.json({
        data: {
          status: await getBotStatus(),
          activeGroupJid,
          events: getDebugEvents(),
          groupContext,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/bot/auditar-pagos', async (_req, res, next) => {
    try {
      const status = await getBotStatus();
      const resultado = await auditarPagosPrivados({
        notificarAdmin: Boolean(status.connected),
        origin: 'manual',
        ownPhone: status.phoneNumber,
      });
      res.json({ data: resultado });
    } catch (err) {
      next(err);
    }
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
