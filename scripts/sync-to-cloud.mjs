import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

const rootDir = process.cwd();
const cloudEnvPath = path.join(rootDir, '.env.cloud');

const cloudVars = dotenv.parse(await fs.readFile(cloudEnvPath, 'utf-8'));
const cloudDatabaseUrl =
  cloudVars.DATABASE_URL ||
  cloudVars.POSTGRES_URL ||
  cloudVars.DATABASE_URL_UNPOOLED;

if (!cloudDatabaseUrl) {
  console.error('❌ No se encontró DATABASE_URL en .env.cloud');
  process.exit(1);
}

console.log('🚀 1/3 Aplicando migraciones Prisma en Neon Cloud PostgreSQL...');
execFileSync(
  process.execPath,
  [
    path.join(rootDir, 'node_modules/prisma/build/index.js'),
    'migrate',
    'deploy',
    '--schema=apps/server/prisma/schema.prisma',
  ],
  {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: cloudDatabaseUrl,
    },
  }
);

const localVars = dotenv.parse(
  await fs.readFile(path.join(rootDir, 'apps/server/.env'), 'utf-8')
);
const localDb = new PrismaClient({
  datasources: { db: { url: localVars.DATABASE_URL } },
});
const cloudDb = new PrismaClient({
  datasources: { db: { url: cloudDatabaseUrl } },
});

try {
  console.log('🔄 2/3 Creando tablas de sesión WhatsApp y archivos en Neon Cloud...');
  await cloudDb.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS _sys_kv_store (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await cloudDb.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS _sys_files (
      filename TEXT PRIMARY KEY,
      mime_type TEXT NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  console.log('📦 3/3 Sincronizando jugadores, partidos, comprobantes y sesión WhatsApp hacia Neon Cloud...');

  const jugadores = await localDb.jugador.findMany();
  for (const j of jugadores) {
    await cloudDb.jugador.upsert({
      where: { id: j.id },
      create: j,
      update: {
        telefono: j.telefono,
        whatsapp_lid: j.whatsapp_lid,
        nombre: j.nombre,
        formato: j.formato,
        asistencias: j.asistencias,
        bajas_tardias: j.bajas_tardias,
        etiqueta: j.etiqueta,
      },
    });
  }

  const partidos = await localDb.partido.findMany();
  for (const p of partidos) {
    await cloudDb.partido.upsert({
      where: { id: p.id },
      create: p,
      update: {
        fecha_hora: p.fecha_hora,
        cancha: p.cancha,
        formato: p.formato,
        cupos: p.cupos,
        costo_turno: p.costo_turno,
        precio_jugador: p.precio_jugador,
        estado: p.estado,
      },
    });
  }

  const inscripciones = await localDb.inscripcion.findMany();
  for (const i of inscripciones) {
    await cloudDb.inscripcion.upsert({
      where: { id: i.id },
      create: i,
      update: {
        estado_pago: i.estado_pago,
        comprobante_url: i.comprobante_url,
        activa: i.activa,
        baja_at: i.baja_at,
        fue_baja_tardia: i.fue_baja_tardia,
      },
    });
  }

  // Subir también el PDF demo si está en disco local para que funcione en la nube
  const localAppData = process.env.LOCALAPPDATA || '';
  const demoPdfPath = path.join(localAppData, 'mi-potrero', 'comprobantes', 'demo_comprobante_lucas.pdf');
  try {
    const pdfBuf = await fs.readFile(demoPdfPath);
    await cloudDb.$executeRaw`
      INSERT INTO _sys_files (filename, mime_type, data, created_at)
      VALUES ('demo_comprobante_lucas.pdf', 'application/pdf', ${pdfBuf}, NOW())
      ON CONFLICT (filename) DO UPDATE SET data = EXCLUDED.data
    `;
  } catch {
    // Ignorar si no existe el archivo demo
  }

  // Copiar archivos de _sys_files locales si hubiera
  const localFiles = await localDb.$queryRaw`SELECT filename, mime_type, data FROM _sys_files`;

  for (const f of localFiles) {
    await cloudDb.$executeRaw`
      INSERT INTO _sys_files (filename, mime_type, data, created_at)
      VALUES (${f.filename}, ${f.mime_type}, ${Buffer.from(f.data)}, NOW())
      ON CONFLICT (filename) DO UPDATE SET data = EXCLUDED.data
    `;
  }

  // Copiar sesión de WhatsApp (_sys_kv_store)
  const kvRows = await localDb.$queryRaw`SELECT key, value FROM _sys_kv_store`;

  for (const kv of kvRows) {
    await cloudDb.$executeRaw`
      INSERT INTO _sys_kv_store (key, value, updated_at)
      VALUES (${kv.key}, ${kv.value}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `;
  }

  console.log(
    `✅ Cloud Sync completo: ${jugadores.length} jugadores, ${partidos.length} partidos, ${inscripciones.length} inscripciones y ${kvRows.length} claves de sesión WhatsApp en Neon.`
  );
} finally {
  await localDb.$disconnect();
  await cloudDb.$disconnect();
}
