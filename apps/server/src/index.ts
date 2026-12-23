import { env } from './config/env.js';
import { prisma } from './db/prisma.js';
import { ensureStorageDir } from './storage/comprobantes.storage.js';
import { createApp } from './api/app.js';
import { startWhatsAppBot } from './bot/client.js';

// Evitar que timeouts transitorios de WebSocket en Baileys tumben el proceso en la nube
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [UnhandledRejection] Capturado sin detener el servidor:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('⚠️ [UncaughtException] Capturado:', err);
});

async function bootstrap() {
  // Levantar el puerto HTTP primero para responder /api/health inmediatamente en Render
  const app = createApp();
  app.listen(env.PORT, '0.0.0.0', () => {
    console.log(`🚀 [API Express] Escuchando en 0.0.0.0:${env.PORT}`);
    console.log(`☁️  [Persistencia] Sesión WhatsApp y comprobantes respaldados en PostgreSQL.`);
  });

  await prisma.$connect();
  await ensureStorageDir();
  console.log('✅ [PostgreSQL] Conectado correctamente a la base de datos.');

  startWhatsAppBot().catch((err) => {
    console.error('⚠️ [Baileys] Error iniciando el bot de WhatsApp:', err);
  });
}

bootstrap().catch((err) => {
  console.error('❌ Error fatal al iniciar Mi Potrero Server:', err);
  process.exit(1);
});
