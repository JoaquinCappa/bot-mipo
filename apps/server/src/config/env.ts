import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Cargar .env local de apps/server y fallback a la raíz del monorepo
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

const defaultLocalAppData =
  process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');

export const env = {
  PORT: Number(process.env.PORT || 4000),
  DATABASE_URL:
    process.env.DATABASE_URL ||
    'postgresql://mipotrero:mipotrero_secret@localhost:5433/mi_potrero?schema=public',
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'mipotrero-admin-2026',
  CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',

  ALIAS_PAGO: process.env.ALIAS_PAGO || 'mi.potrero',
  MONTO_SENA: Number(process.env.MONTO_SENA || 3000),
  TITULAR_CUENTA: process.env.TITULAR_CUENTA || 'Mi Potrero Fútbol',
  HORAS_LIMITE_BAJA: Number(process.env.HORAS_LIMITE_BAJA || 24),

  BOT_NAME: process.env.BOT_NAME || 'Fulbi',
  GEMINI_API_KEY: (process.env.GEMINI_API_KEY || '').trim() || null,
  GEMINI_MODEL: (process.env.GEMINI_MODEL || '').trim() || 'gemini-3.5-flash-lite',

  WHATSAPP_ENABLED: process.env.WHATSAPP_ENABLED !== 'false',
  GRUPO_PERMITIDO_JID: (process.env.GRUPO_PERMITIDO_JID || '').trim() || null,
  ADMIN_NOTIFY_PHONE: (process.env.ADMIN_NOTIFY_PHONE || '').trim() || null,

  // Fuera de OneDrive por defecto para evitar bloqueos EBUSY de Windows
  BAILEYS_AUTH_DIR:
    (process.env.BAILEYS_AUTH_DIR || '').trim() ||
    path.join(defaultLocalAppData, 'mi-potrero', 'baileys_auth'),
  STORAGE_DIR:
    (process.env.STORAGE_DIR || '').trim() ||
    path.join(defaultLocalAppData, 'mi-potrero', 'comprobantes'),
};
