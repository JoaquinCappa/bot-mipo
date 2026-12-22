import type { NextFunction, Request, Response } from 'express';
import { env } from '../../config/env.js';

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const headerKey = req.header('x-admin-key');
  const authHeader = req.header('authorization');
  const bearerKey = authHeader?.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : undefined;
  const queryKey = typeof req.query.key === 'string' ? req.query.key : undefined;

  const provided = headerKey || bearerKey || queryKey;

  if (!provided || provided !== env.ADMIN_PASSWORD) {
    res.status(401).json({
      error: 'No autorizado. Clave de administrador inválida o ausente.',
      code: 'UNAUTHORIZED',
    });
    return;
  }

  next();
}
