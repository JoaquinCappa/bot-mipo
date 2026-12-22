import {
  extractMessageContent,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import { env } from '../config/env.js';
import { DomainError } from '../utils/errors.js';
import {
  esJidTelefono,
  normalizarLid,
  normalizarTelefono,
  telefonoToJid,
} from '../utils/phone.js';
import { handlePartidoCommand } from './commands/partido.command.js';
import { handleVoyCommand } from './commands/voy.command.js';
import { handleBajaCommand } from './commands/baja.command.js';
import {
  handleAyudaCommand,
  handleConversacionPrivadaDidactica,
} from './commands/ayuda.command.js';
import {
  extraerAdjuntoComprobante,
  handleComprobantePrivado,
} from './handlers/comprobante.handler.js';
import { handleListaPegadaEnGrupo } from './handlers/lista-grupo.handler.js';

const PARTIDO_ALIASES = new Set(['!partido', '!lista', '!turno', '!cancha']);
const VOY_ALIASES = new Set(['!voy', '!juego', '!anotame']);
const BAJA_ALIASES = new Set(['!baja', '!mebajo', '!novoy']);
const AYUDA_ALIASES = new Set(['!ayuda', '!comandos', '!menu', '!info', '!como']);

// Frases naturales exactas sin signo ! que usan los jugadores en el grupo
const VOY_NATURAL_REGEX = /^(?:voy|me\s+anoto|anotame)$/i;
const LISTA_NATURAL_REGEX = /^(?:lista|hay\s+partido\??)$/i;

function extraerTextoMensaje(msg: WAMessage): string {
  const content = extractMessageContent(msg.message);
  if (!content) return '';

  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.documentMessage?.caption ||
    content.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    ''
  ).trim();
}

function resolverIdentidadRemitente(msg: WAMessage, ownPhone: string | null): {
  isGroup: boolean;
  remoteJid: string;
  senderJid: string;
  telefono: string | null;
  whatsappLid: string | null;
  privateReplyJid: string;
} | null {
  const remoteJid = msg.key.remoteJid;
  if (!remoteJid || remoteJid === 'status@broadcast' || remoteJid.endsWith('@newsletter')) {
    return null;
  }

  const isGroup = remoteJid.endsWith('@g.us');
  const keyExtra = msg.key as Record<string, unknown>;

  const rawSender = isGroup
    ? msg.key.participant || ''
    : msg.key.fromMe && ownPhone
      ? telefonoToJid(ownPhone)
      : remoteJid;

  if (!rawSender) return null;

  const participantPn =
    (typeof keyExtra.participantPn === 'string' && keyExtra.participantPn) ||
    (typeof keyExtra.senderPn === 'string' && keyExtra.senderPn) ||
    null;

  let telefono: string | null = null;
  if (esJidTelefono(rawSender)) {
    telefono = normalizarTelefono(rawSender);
  } else if (participantPn) {
    telefono = normalizarTelefono(participantPn);
  }

  const whatsappLid = normalizarLid(rawSender) || normalizarLid(remoteJid);

  const privateReplyJid = telefono
    ? telefonoToJid(telefono)
    : whatsappLid || rawSender;

  return {
    isGroup,
    remoteJid,
    senderJid: rawSender,
    telefono,
    whatsappLid,
    privateReplyJid,
  };
}

export async function dispatchIncomingMessage(params: {
  sock: WASocket;
  msg: WAMessage;
  logger: Logger;
  ownPhone: string | null;
  sendTrackedMessage: (jid: string, text: string, quoted?: WAMessage) => Promise<void>;
}): Promise<void> {
  const { sock, msg, logger, ownPhone, sendTrackedMessage } = params;

  const identidad = resolverIdentidadRemitente(msg, ownPhone);
  if (!identidad) return;

  if (
    identidad.isGroup &&
    env.GRUPO_PERMITIDO_JID &&
    identidad.remoteJid !== env.GRUPO_PERMITIDO_JID
  ) {
    return;
  }

  const texto = extraerTextoMensaje(msg);
  const isSelfChat =
    Boolean(ownPhone) && normalizarTelefono(identidad.remoteJid) === ownPhone;

  // 0. Detección automática de LISTA NUMERADA copiada y pegada en el grupo (1. ..., 2. ..., 3. ...)
  if (identidad.isGroup && texto.includes('\n')) {
    try {
      const fueLista = await handleListaPegadaEnGrupo({
        sock,
        msg,
        texto,
        remoteJid: identidad.remoteJid,
        telefonoRemitente: identidad.telefono,
        whatsappLidRemitente: identidad.whatsappLid,
        privateReplyJid: identidad.privateReplyJid,
        pushName: msg.pushName ?? null,
        sendTrackedMessage,
      });
      if (fueLista) return;
    } catch (err) {
      if (err instanceof DomainError) {
        await sendTrackedMessage(identidad.remoteJid, `⚠️ ${err.message}`, msg);
        return;
      }
      logger.error({ err }, 'Error procesando lista pegada en el grupo');
      return;
    }
  }

  // Normalizar frases naturales sin ! ("voy", "me anoto", "anotame", "lista") a comandos equivalentes
  let textoComando = texto;
  if (!texto.startsWith('!')) {
    if (VOY_NATURAL_REGEX.test(texto)) {
      textoComando = '!voy';
    } else if (LISTA_NATURAL_REGEX.test(texto)) {
      textoComando = '!partido';
    }
  }

  // 1. Comandos (!partido, !voy, !baja, !ayuda o equivalentes naturales)
  if (textoComando.startsWith('!')) {
    const [rawCmd = '', ...rest] = textoComando.split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const argText = rest.join(' ').trim();

    try {
      let respuesta = '';

      if (PARTIDO_ALIASES.has(cmd)) {
        respuesta = await handlePartidoCommand();
      } else if (VOY_ALIASES.has(cmd)) {
        respuesta = await handleVoyCommand({
          telefono: identidad.telefono,
          whatsappLid: identidad.whatsappLid,
          pushName: msg.pushName ?? null,
          argText,
          isGroup: identidad.isGroup,
          sendPrivateDm: async (dmText: string) => {
            await sendTrackedMessage(identidad.privateReplyJid, dmText);
            await sendTrackedMessage(identidad.privateReplyJid, env.ALIAS_PAGO);
          },
        });
      } else if (BAJA_ALIASES.has(cmd)) {
        respuesta = await handleBajaCommand({
          telefono: identidad.telefono,
          whatsappLid: identidad.whatsappLid,
        });
      } else if (AYUDA_ALIASES.has(cmd)) {
        respuesta = handleAyudaCommand();
      } else {
        respuesta =
          '🤔 No reconocí ese comando.\nPodés copiar y anotarte directo en la lista del grupo, o escribir *!partido*, *voy*, *!baja* o *!ayuda*.';
      }

      if (respuesta) {
        await sendTrackedMessage(identidad.remoteJid, respuesta, msg);
        if (!identidad.isGroup && VOY_ALIASES.has(cmd)) {
          await sendTrackedMessage(identidad.remoteJid, env.ALIAS_PAGO);
        }
      }
    } catch (err) {
      if (err instanceof DomainError) {
        await sendTrackedMessage(identidad.remoteJid, `⚠️ ${err.message}`, msg);
        return;
      }
      logger.error({ err }, 'Error procesando comando de WhatsApp');
      await sendTrackedMessage(
        identidad.remoteJid,
        '❌ Ocurrió un problema procesando el mensaje. Probá de nuevo en unos segundos.',
        msg
      );
    }

    return;
  }

  // 2. Captura de imágenes o PDF en chat privado para comprobantes de seña
  if (!identidad.isGroup && extraerAdjuntoComprobante(msg)) {
    if (msg.key.fromMe && !isSelfChat) {
      return;
    }

    try {
      const respuesta = await handleComprobantePrivado({
        sock,
        msg,
        logger,
        telefono: identidad.telefono,
        whatsappLid: identidad.whatsappLid,
      });

      if (respuesta) {
        await sendTrackedMessage(identidad.remoteJid, respuesta, msg);
      }
    } catch (err) {
      if (err instanceof DomainError) {
        await sendTrackedMessage(identidad.remoteJid, `⚠️ ${err.message}`, msg);
        return;
      }
      logger.error({ err }, 'Error procesando comprobante privado');
    }

    return;
  }

  // 3. Guía conversacional didáctica en chat privado
  if (!identidad.isGroup && texto.length > 0) {
    if (msg.key.fromMe && !isSelfChat) {
      return;
    }

    try {
      const respuesta = await handleConversacionPrivadaDidactica({
        telefono: identidad.telefono,
        whatsappLid: identidad.whatsappLid,
        pushName: msg.pushName ?? null,
      });
      await sendTrackedMessage(identidad.remoteJid, respuesta, msg);
    } catch (err) {
      logger.error({ err }, 'Error en asistente conversacional privado');
    }
  }
}
