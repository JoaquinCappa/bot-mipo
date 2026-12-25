import {
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeWASocket,
  proto,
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
  getCachedGroups,
  ingestContacts,
  ingestGroupsMetadata,
  loadContactsCache,
  resolveKnownName,
  resolvePhoneFromLid,
  type GroupSummaryDTO,
} from './lid-resolver.js';
import {
  clearPostgresAuthState,
  getActiveGroupJid,
  getEffectiveGeminiApiKey,
  setActiveGroupJid,
  usePostgresAuthState,
} from './postgres-auth-state.js';
import {
  dispatchIncomingMessage,
  extraerTextoMensaje,
  resolverIdentidadRemitente,
} from './router.js';
import {
  handleListaPegadaEnGrupo,
  parsearListaNumeradaGrupo,
} from './handlers/lista-grupo.handler.js';
import { extraerAdjuntoComprobante } from './handlers/comprobante.handler.js';
import { iniciarSchedulerAuditoriaPagosDiaria } from './jobs/auditar-pagos-privados.job.js';

const logger = pino({ level: 'warn' });

let activeSocket: WASocket | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let isShuttingDown = false;
let isStartingBot = false;

const sentMessageIds = new Set<string>();
const processedMessageIds = new Set<string>();
const recentSentFingerprints = new Map<string, number>();
const chatQueues = new Map<string, Promise<void>>();

export interface DebugBotEvent {
  at: string;
  event: string;
  type?: string;
  remoteJid?: string;
  fromMe?: boolean;
  participant?: string;
  stubType?: number | null;
  hasMessage?: boolean;
  msgKeys?: string;
  textPreview?: string;
  note?: string;
}

const debugEvents: DebugBotEvent[] = [];

export function pushDebugEvent(evt: Omit<DebugBotEvent, 'at'>): void {
  debugEvents.unshift({ at: new Date().toISOString(), ...evt });
  if (debugEvents.length > 50) {
    debugEvents.length = 50;
  }
}

export function getDebugEvents(): DebugBotEvent[] {
  return debugEvents;
}

export async function refreshGroupsFromWhatsApp(): Promise<GroupSummaryDTO[]> {
  if (!activeSocket || botState.state !== 'connected') {
    return getCachedGroups();
  }
  try {
    const all = await activeSocket.groupFetchAllParticipating();
    return ingestGroupsMetadata(all);
  } catch (err) {
    pushDebugEvent({
      event: 'groupFetchAllParticipating_error',
      note: err instanceof Error ? err.message : String(err),
    });
    return getCachedGroups();
  }
}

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
  const activeGroup = env.GRUPO_PERMITIDO_JID || (await getActiveGroupJid());
  return {
    enabled: env.WHATSAPP_ENABLED,
    connected: botState.state === 'connected',
    state: botState.state,
    qrDataUrl: botState.qrDataUrl,
    phoneNumber: botState.phoneNumber,
    grupoPermitidoJid: activeGroup,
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

  // Si intentan enviar a un @lid pero ya conocemos su teléfono real, usar el JID de teléfono
  let targetJid = jid;
  if (jid.endsWith('@lid')) {
    const realPhone = resolvePhoneFromLid(jid);
    if (realPhone) {
      targetJid = `${realPhone}@s.whatsapp.net`;
    }
  }

  recentSentFingerprints.set(makeFingerprint(targetJid, text), Date.now());
  if (recentSentFingerprints.size > 200) {
    const oldestKey = recentSentFingerprints.keys().next().value;
    if (oldestKey) recentSentFingerprints.delete(oldestKey);
  }

  const sent = await activeSocket.sendMessage(
    targetJid,
    { text },
    quoted ? { quoted } : undefined
  );

  if (sent?.key?.id) {
    trackSetWithLimit(sentMessageIds, sent.key.id);
  }

  await recordChatMessage(targetJid, {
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
    if (activeSocket) {
      try {
        activeSocket.end(undefined);
      } catch {
        // Ignorar
      }
      activeSocket = null;
    }

    botState.state = 'connecting';

    const [{ state, saveCreds }] = await Promise.all([
      usePostgresAuthState(env.BAILEYS_AUTH_DIR),
      loadContactsCache(),
    ]);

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
      shouldSyncHistoryMessage: (hist) =>
        hist.syncType === proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP ||
        hist.syncType === proto.HistorySync.HistorySyncType.RECENT ||
        hist.syncType === proto.HistorySync.HistorySyncType.ON_DEMAND,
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

    sock.ev.on('contacts.upsert', (contacts) => {
      ingestContacts(contacts);
    });

    sock.ev.on('contacts.update', (contacts) => {
      ingestContacts(contacts);
    });

    sock.ev.on('group-participants.update', () => {
      if (activeSocket !== sock || isShuttingDown) return;
      void refreshGroupsFromWhatsApp();
    });

    // Sincronizar historial reciente al vincular el QR para cargar el contexto del grupo
    sock.ev.on('messaging-history.set', async ({ contacts, messages }) => {
      if (activeSocket !== sock) return;
      if (contacts?.length) {
        ingestContacts(contacts);
      }
      if (!messages?.length) return;

      const ordered = [...messages].sort(
        (a, b) => Number(a.messageTimestamp || 0) - Number(b.messageTimestamp || 0)
      );

      let syncedGroupMsgs = 0;
      let syncedDmMsgs = 0;
      const latestListByGroup = new Map<string, WAMessage>();

      for (const m of ordered) {
        const jid = m.key?.remoteJid;
        if (!jid || jid.endsWith('@broadcast') || jid === 'status@broadcast' || !m.message) {
          continue;
        }
        const txt = extraerTextoMensaje(m);

        if (jid.endsWith('@g.us')) {
          if (!txt) continue;
          const ident = resolverIdentidadRemitente(m, botState.phoneNumber);
          await recordChatMessage(jid, {
            senderName:
              m.pushName?.trim() ||
              ident?.telefono ||
              (m.key.fromMe ? 'Mi Potrero' : 'Jugador'),
            telefono: ident?.telefono ?? null,
            isFromBot: false,
            isFromAdmin: Boolean(m.key.fromMe),
            text: txt,
          });
          syncedGroupMsgs++;

          if (parsearListaNumeradaGrupo(txt).esLista) {
            latestListByGroup.set(jid, m);
          }
        } else {
          // Sincronizar también mensajes privados de texto o comprobantes para auditoría de señas
          const adj = extraerAdjuntoComprobante(m);
          if (!txt && !adj) continue;
          const ident = resolverIdentidadRemitente(m, botState.phoneNumber);
          if (!ident) continue;

          const dmKey = ident.telefono || ident.whatsappLid || ident.remoteJid;
          const ownClean = botState.phoneNumber
            ? normalizarTelefono(botState.phoneNumber)
            : '';
          if (ownClean && normalizarTelefono(dmKey) === ownClean) continue;

          const enviadoPorAdminEnPrivado = Boolean(m.key.fromMe);
          const textGuardar = txt
            ? adj
              ? `${txt} [Adjunto comprobante imagen/PDF]`
              : txt
            : '[Adjunto comprobante imagen/PDF]';

          await recordChatMessage(dmKey, {
            senderName: enviadoPorAdminEnPrivado
              ? 'Mi Potrero (Admin humano)'
              : m.pushName?.trim() ||
                resolveKnownName(ident.telefono, ident.whatsappLid) ||
                ident.telefono ||
                'Jugador',
            telefono: ident.telefono,
            isFromBot: false,
            isFromAdmin: enviadoPorAdminEnPrivado,
            text: textGuardar,
          });
          syncedDmMsgs++;
        }
      }

      pushDebugEvent({
        event: 'messaging-history.set',
        note: `Synced ${syncedGroupMsgs} group msgs, ${syncedDmMsgs} DM msgs, ${latestListByGroup.size} lists`,
      });

      // Si el grupo activo tenía una lista reciente antes de escanear el QR, sincronizarla silenciosamente
      const activeGroup = env.GRUPO_PERMITIDO_JID || (await getActiveGroupJid());
      const targetGroupMsg = activeGroup
        ? latestListByGroup.get(activeGroup)
        : Array.from(latestListByGroup.values())[0];

      if (targetGroupMsg && targetGroupMsg.key.remoteJid) {
        const txt = extraerTextoMensaje(targetGroupMsg);
        const ident = resolverIdentidadRemitente(targetGroupMsg, botState.phoneNumber);
        if (ident) {
          await setActiveGroupJid(targetGroupMsg.key.remoteJid);
          await handleListaPegadaEnGrupo({
            sock,
            msg: targetGroupMsg,
            texto: txt,
            remoteJid: targetGroupMsg.key.remoteJid,
            telefonoRemitente: ident.telefono,
            whatsappLidRemitente: ident.whatsappLid,
            privateReplyJid: ident.privateReplyJid,
            pushName: targetGroupMsg.pushName ?? null,
            sendTrackedMessage,
          }).catch(() => {});
        }
      }
    });

    sock.ev.on('connection.update', async (update) => {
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
        pushDebugEvent({
          event: 'connection.open',
          note: `Connected as +${botState.phoneNumber ?? 'unknown'}`,
        });
        console.log(
          `✅ [${env.BOT_NAME}] Conectado a WhatsApp como +${botState.phoneNumber ?? 'desconocido'}`
        );

        // Cargar grupos participantes y tabla @lid -> teléfono apenas conecta
        void refreshGroupsFromWhatsApp().then(async (groups) => {
          pushDebugEvent({
            event: 'groups_loaded',
            note: `${groups.length} groups: ${groups.map((g) => g.subject).join(' | ').slice(0, 200)}`,
          });
          const saved = await getActiveGroupJid();
          if (!saved && groups.length === 1) {
            await setActiveGroupJid(groups[0]!.id);
          }
        });

        iniciarSchedulerAuditoriaPagosDiaria(() => botState.phoneNumber);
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

        pushDebugEvent({
          event: 'connection.close',
          note: `status=${statusCode ?? '?'} err=${botState.lastError ?? ''}`,
        });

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

      const ahoraSec = Math.floor(Date.now() / 1000);

      for (const msg of messages) {
        const remoteJid = msg.key?.remoteJid;
        const txt = msg.message ? extraerTextoMensaje(msg) : '';
        const msgKeys = msg.message ? Object.keys(msg.message).join(',') : '';

        pushDebugEvent({
          event: 'messages.upsert',
          type,
          remoteJid: remoteJid ?? undefined,
          fromMe: Boolean(msg.key?.fromMe),
          participant: msg.key?.participant ?? undefined,
          stubType: msg.messageStubType ?? null,
          hasMessage: Boolean(msg.message),
          msgKeys,
          textPreview: txt.slice(0, 80),
        });

        if (!msg.message || !msg.key?.id || !remoteJid) continue;
        if (type !== 'notify' && type !== 'append') continue;

        let historicalOnly = false;
        if (type === 'append') {
          const ts = Number(msg.messageTimestamp || 0);
          const ageSec = ts ? ahoraSec - ts : Infinity;
          if (remoteJid.endsWith('@g.us')) {
            if (ageSec > 180) continue;
          } else {
            if (ageSec > 72 * 3600) continue;
            historicalOnly = ageSec > 180;
          }
        }

        if (sentMessageIds.has(msg.key.id) || processedMessageIds.has(msg.key.id)) {
          continue;
        }
        trackSetWithLimit(processedMessageIds, msg.key.id);

        enqueueByChat(remoteJid, async () => {
          await dispatchIncomingMessage({
            sock,
            msg,
            logger,
            ownPhone: botState.phoneNumber,
            sendTrackedMessage,
            historicalOnly,
          });
        });
      }
    });
  } finally {
    isStartingBot = false;
  }
}
