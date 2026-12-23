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
import { recordChatMessage } from './context/chat-context.js';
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
let isStartingBot = false;

const sentMessageIds = new Set<string>();
const processedMessageIds = new Set<string>();
const recentSentFingerprints = new Map<string, number>();
const chatQueues = new Map<string, Promise<void>>();

function trackSetWithLimit(set: Set<string>, id: string, limit = 800): void {
  set.add(id);
  if (set.size > limit) {
    const oldest = set.values().next().value;
    if (oldest) set.delete(oldest);
  }
}

function makeFingerprint(jid: string, text: string): string {
  return `${jid}|${text.trim().slice(0, 140)}`;
}

export function isRecentBotSentEcho(jid: string, text: string): boolean {
  if (!text.trim()) return false;
  const fp = makeFingerprint(jid, text);
  const ts = recentSentFingerprints.get(fp);
  if (!ts) return false;
  if (Date.now() - ts > 30000) {
    recentSentFingerprints.delete(fp);
    return false;
  }
  return true;
}

function enqueueByChat(chatJid: string, task: () => Promise<void>): void {
  const prev = chatQueues.get(chatJid) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(task)
    .finally(() => {
      if (chatQueues.get(chatJid) === next) {
        chatQueues.delete(chatJid);
      }
    });
  chatQueues.set(chatJid, next);
}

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
  delayMs = 550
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

  // Registrar huella ANTES de enviar para evitar carreras si Baileys emite eco antes que resuelva sendMessage
  recentSentFingerprints.set(makeFingerprint(jid, text), Date.now());
  if (recentSentFingerprints.size > 200) {
    const oldestKey = recentSentFingerprints.keys().next().value;
    if (oldestKey) recentSentFingerprints.delete(oldestKey);
  }

  const sent = await activeSocket.sendMessage(
    jid,
    { text },
    quoted ? { quoted } : undefined
  );

  if (sent?.key?.id) {
    trackSetWithLimit(sentMessageIds, sent.key.id);
  }

  // Guardar la respuesta del propio Fulbi en el contexto del chat
  await recordChatMessage(jid, {
    senderName: env.BOT_NAME,
    telefono: botState.phoneNumber,
    isFromBot: true,
    text,
  });
}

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

  if (isStartingBot) {
    return;
  }
  isStartingBot = true;

  try {
    // Cerrar cualquier socket anterior residual antes de abrir uno nuevo
    if (activeSocket) {
      try {
        activeSocket.end(undefined);
      } catch {
        // Ignorar
      }
      activeSocket = null;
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
      browser: ['Fulbi - Mi Potrero', 'Chrome', '1.0.0'],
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
      // Ignorar eventos de sockets viejos que ya fueron reemplazados
      if (activeSocket !== sock) return;

      const { connection, lastDisconnect, qr } = update;

      if (qr && !isShuttingDown) {
        botState.state = 'qr_ready';
        botState.qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 280 });
        console.log(
          `\n📱 [${env.BOT_NAME}] Escaneá este QR con WhatsApp (Dispositivos vinculados):`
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
          `✅ [${env.BOT_NAME}] Conectado a WhatsApp como +${botState.phoneNumber ?? 'desconocido'}`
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
            `⚠️ [${env.BOT_NAME}] Sesión cerrada desde el teléfono. Limpiando credenciales en PostgreSQL para generar nuevo QR...`
          );
          await clearPostgresAuthState();
        }

        const retryDelayMs = replaced ? 15000 : 4000;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          if (!isShuttingDown) {
            void startWhatsAppBot();
          }
        }, retryDelayMs);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (activeSocket !== sock || isShuttingDown) return;
      if (type !== 'notify' && type !== 'append') return;

      const ahoraSec = Math.floor(Date.now() / 1000);

      for (const msg of messages) {
        if (!msg.message || !msg.key?.id || !msg.key.remoteJid) continue;

        // Para eventos 'append' (sincronización / mensajes propios desde el celu), aceptar solo mensajes recientes (< 2 min)
        if (type === 'append') {
          const ts = Number(msg.messageTimestamp || 0);
          if (!ts || ahoraSec - ts > 120) continue;
        }

        // Anti-eco y deduplicación estricta para que no se pise solo
        if (sentMessageIds.has(msg.key.id) || processedMessageIds.has(msg.key.id)) {
          continue;
        }
        trackSetWithLimit(processedMessageIds, msg.key.id);

        const chatJid = msg.key.remoteJid;
        enqueueByChat(chatJid, async () => {
          await dispatchIncomingMessage({
            sock,
            msg,
            logger,
            ownPhone: botState.phoneNumber,
            sendTrackedMessage,
          });
        });
      }
    });
  } finally {
    isStartingBot = false;
  }
}
