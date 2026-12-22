import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { DomainError } from '../utils/errors.js';

const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const EXT_CONTENT_TYPE_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

export async function ensureStorageDir(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS _sys_files (
      filename TEXT PRIMARY KEY,
      mime_type TEXT NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await fs.mkdir(env.STORAGE_DIR, { recursive: true }).catch(() => {});
}

export async function guardarComprobante(params: {
  partidoId: string;
  inscripcionId: string;
  buffer: Buffer;
  mimeType: string;
  originalName?: string | null;
}): Promise<string> {
  await ensureStorageDir();

  const normalizedMime = params.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  let ext = MIME_EXTENSION_MAP[normalizedMime];

  if (!ext && params.originalName) {
    const rawExt = path.extname(params.originalName).toLowerCase().replace('.', '');
    if (['jpg', 'jpeg', 'png', 'webp', 'pdf'].includes(rawExt)) {
      ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
    }
  }

  if (!ext) {
    throw new DomainError(
      'Formato de comprobante no soportado. Enviá una imagen (JPG/PNG/WEBP) o un PDF.',
      'UNSUPPORTED_MEDIA',
      400
    );
  }

  const contentType = EXT_CONTENT_TYPE_MAP[`.${ext}`] ?? 'application/octet-stream';
  const filename = `${params.partidoId}_${params.inscripcionId}_${Date.now()}.${ext}`;

  // Persistir en PostgreSQL para que en servidores cloud gratuitos (Render Free) nunca se pierdan archivos al reiniciar
  await prisma.$executeRaw`
    INSERT INTO _sys_files (filename, mime_type, data, created_at)
    VALUES (${filename}, ${contentType}, ${params.buffer}, NOW())
    ON CONFLICT (filename) DO UPDATE
      SET mime_type = EXCLUDED.mime_type,
          data = EXCLUDED.data
  `;

  return `/api/comprobantes/${filename}`;
}

export async function leerArchivoComprobante(filename: string): Promise<{
  buffer: Buffer;
  contentType: string;
}> {
  const safeName = path.basename(filename);
  if (safeName !== filename || filename.includes('..')) {
    throw new DomainError('Nombre de archivo inválido', 'INVALID_FILENAME', 400);
  }

  // 1. Buscar primero en PostgreSQL (_sys_files)
  const rows = await prisma.$queryRaw<
    Array<{ mime_type: string; data: Uint8Array | Buffer }>
  >`
    SELECT mime_type, data FROM _sys_files WHERE filename = ${safeName} LIMIT 1
  `;

  if (rows[0]) {
    return {
      buffer: Buffer.from(rows[0].data),
      contentType: rows[0].mime_type,
    };
  }

  // 2. Fallback a disco local (ej. comprobante demo del seed)
  const absolutePath = path.join(env.STORAGE_DIR, safeName);
  try {
    const buffer = await fs.readFile(absolutePath);
    const ext = path.extname(safeName).toLowerCase();
    const contentType = EXT_CONTENT_TYPE_MAP[ext] ?? 'application/octet-stream';
    return { buffer, contentType };
  } catch {
    throw new DomainError('Comprobante no encontrado', 'NOT_FOUND', 404);
  }
}
