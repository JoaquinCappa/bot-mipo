import { env } from './config/env.js';
import { prisma } from './db/prisma.js';
import { ensureStorageDir } from './storage/comprobantes.storage.js';
import { createApp } from './api/app.js';
import { startWhatsAppBot } from './bot/client.js';

async function bootstrap() {
  await ensureStorageDir();
  await prisma.$connect();
  console.log('✅ [PostgreSQL] Conectado correctamente a la base de datos.');

  const app = createApp();
  app.listen(env.PORT, () => {
    console.log(`🚀 [API Express] Escuchando en http://localhost:${env.PORT}`);
    console.log(`☁️  [Persistencia] Sesión WhatsApp y comprobantes respaldados en PostgreSQL.`);
  });

  startWhatsAppBot().catch((err) => {
    console.error('⚠️ [Baileys] Error iniciando el bot de WhatsApp:', err);
  });
}

bootstrap().catch((err) => {
  console.error('❌ Error fatal al iniciar Mi Potrero Server:', err);
  process.exit(1);
});
