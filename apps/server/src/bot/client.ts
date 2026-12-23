import {
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeWASocket,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';
import type { BotStatusDTO } from '@mi-potrero/shared';
import { env } from '../config/env.js';
import { registerWhatsAppSender } from '../modules/notifications/whatsapp.notifier.js';
import { normalizarTelefono } from '../utils/phone.js';
import {
  clearPostgresAuthState,
  getEffectiveGeminiApiKey,
  usePostgresAuthState,
} from './postgres-auth-state.js';
import { dispatchIncomingMessage } from './router.js';

const logger = pino({ level: 'warn' });

let activeSocket: WASocket | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let isShuttingDown = false;
const sentMessageIds = new Set<string>();

const botState: {
  state: BotStatusDTO['state'];
  qrDataUrl: string | null;
  phoneNumber: string | null;
  lastError: string | null;
} = {
  state: env.WHATSAPP_ENABLED ? 'disconnected' : 'disabled',
  qrDataUrl: null,
  phoneNumber: null,
  lastError: null,
};

export async function getBotStatus(): Promise<BotStatusDTO> {
  const geminiKey = await getEffectiveGeminiApiKey(env.GEMINI_API_KEY);
  return {
    enabled: env.WHATSAPP_ENABLED,
    connected: botState.state === 'connected',
    state: botState.state,
    qrDataUrl: botState.qrDataUrl,
    phoneNumber: botState.phoneNumber,
    grupoPermitidoJid: env.GRUPO_PERMITIDO_JID,
    aliasPago: env.ALIAS_PAGO,
    lastError: botState.lastError,
    botName: env.BOT_NAME,
    aiConfigured: Boolean(geminiKey),
    aiModel: env.GEMINI_MODEL,
  };
}

export async function simulateReadingAndTyping(
  sock: WASocket,
  msg: WAMessage,
  delayMs = 650
): Promise<void> {
  const jid = msg.key.remoteJid;
  if (!jid || jid.endsWith('@g.us')) return;

  try {
    if (!msg.key.fromMe) {
      await sock.readMessages([msg.key]);
    }
    await sock.sendPresenceUpdate('composing', jid);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await sock.sendPresenceUpdate('paused', jid);
  } catch {
    // Ignorar si el cliente no soporta estados de presencia
  }
}

async function sendTrackedMessage(
  jid: string,
  text: string,
  quoted?: WAMessage
): Promise<void> {
  if (!activeSocket || botState.state !== 'connected') {
    throw new Error('Bot de WhatsApp no conectado');
  }

  const sent = await activeSocket.sendMessage(
    jid,
    { text },
    quoted ? { quoted } : undefined
  );

  if (sent?.key?.id) {
    sentMessageIds.add(sent.key.id);
    if (sentMessageIds.size > 500) {
      const oldest = sentMessageIds.values().next().value;
      if (oldest) sentMessageIds.delete(oldest);
    }
  }
}

// Liberar limpiamente el socket al recibir SIGTERM en despliegues de Render para no competir con la nueva instancia
process.on('SIGTERM', () => {
  isShuttingDown = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  try {
    activeSocket?.end(undefined);
  } catch {
    // Ignorar al cerrar
  }
});

export async function startWhatsAppBot(): Promise<void> {
  if (!env.WHATSAPP_ENABLED || isShuttingDown) {
    if (!env.WHATSAPP_ENABLED) {
      console.log(
        'ℹ️ [Baileys] Bot de WhatsApp deshabilitado por configuración (WHATSAPP_ENABLED=false).'
      );
      botState.state = 'disabled';
    }
    return;
  }

  botState.state = 'connecting';

  const { state, saveCreds } = await usePostgresAuthState(env.BAILEYS_AUTH_DIR);

  let version: [number, number, number] | undefined;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest.version;
  } catch {
    // Fallback a versión incluida en Baileys
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger,
    printQRInTerminal: false,
    browser: ['Mi Potrero Admin', 'Chrome', '1.0.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  activeSocket = sock;

  registerWhatsAppSender(async (jid: string, text: string) => {
    if (!activeSocket || botState.state !== 'connected') {
      return false;
    }
    await sendTrackedMessage(jid, text);
    return true;
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr && !isShuttingDown) {
      botState.state = 'qr_ready';
      botState.qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 280 });
      console.log(
        '\n📱 [Mi Potrero Bot] Escaneá este QR con WhatsApp (Dispositivos vinculados):'
      );
      qrcodeTerminal.generate(qr, { small: true });
    }

    if (connection === 'open') {
      botState.state = 'connected';
      botState.qrDataUrl = null;
      botState.lastError = null;
      botState.phoneNumber = sock.user?.id
        ? normalizarTelefono(sock.user.id)
        : null;
      console.log(
        `✅ [Mi Potrero Bot] Conectado a WhatsApp como +${botState.phoneNumber ?? 'desconocido'}`
      );
    }

    if (connection === 'close') {
      if (isShuttingDown) return;

      const statusCode = (
        lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
      )?.output?.statusCode;

      const loggedOut = statusCode === DisconnectReason.loggedOut;
      const replaced = statusCode === DisconnectReason.connectionReplaced;

      botState.state = 'disconnected';
      botState.qrDataUrl = null;
      botState.phoneNumber = null;
      botState.lastError = lastDisconnect?.error?.message ?? null;

      if (loggedOut) {
        console.warn(
          '⚠️ [Mi Potrero Bot] Sesión cerrada desde el teléfono. Limpiando credenciales en PostgreSQL para generar nuevo QR...'
        );
        await clearPostgresAuthState();
      }

      // Si otra instancia nueva tomó la sesión durante un deploy, esperar más tiempo antes de reintentar
      const retryDelayMs = replaced ? 20000 : 4000;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (!isShuttingDown) {
          void startWhatsAppBot();
        }
      }, retryDelayMs);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' || isShuttingDown) return;

    for (const msg of messages) {
      if (!msg.message || !msg.key?.id) continue;

      if (sentMessageIds.has(msg.key.id)) {
        continue;
      }

      await dispatchIncomingMessage({
        sock,
        msg,
        logger,
        ownPhone: botState.phoneNumber,
        sendTrackedMessage,
      });
    }
  });
}
