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
import { simulateReadingAndTyping } from './client.js';
import {
  getActiveGroupJid,
  setActiveGroupJid,
} from './postgres-auth-state.js';
import { handlePartidoCommand } from './commands/partido.command.js';
import { handleVoyCommand } from './commands/voy.command.js';
import { handleBajaCommand } from './commands/baja.command.js';
import { handleAyudaCommand } from './commands/ayuda.command.js';
import {
  extraerAdjuntoComprobante,
  handleComprobantePrivado,
} from './handlers/comprobante.handler.js';
import { handleListaPegadaEnGrupo } from './handlers/lista-grupo.handler.js';
import {
  crearPartidoDesdeAnuncioWhatsApp,
  parsearAnuncioPartido,
} from './handlers/anuncio-partido.handler.js';
import { handleConversacionPrivadaInteligente } from './handlers/conversacion-privada.handler.js';
import { obtenerPartidoActivoDetalle } from '../modules/partidos/partidos.service.js';
import { formatearMensajePartido } from './templates/messages.js';

const PARTIDO_ALIASES = new Set(['!partido', '!lista', '!turno', '!cancha']);
const VOY_ALIASES = new Set(['!voy', '!juego', '!anotame']);
const BAJA_ALIASES = new Set(['!baja', '!mebajo', '!novoy']);
const AYUDA_ALIASES = new Set(['!ayuda', '!comandos', '!menu', '!info', '!como']);

// En grupos: frases cortas exactas sin ! para anotarse, bajarse o pedir lista
const VOY_GRUPO_NATURAL_REGEX =
  /^(?:voy(?:\s+[a-záéíóúñA-ZÁÉÍÓÚÑ\s]{2,35})?|me\s+anoto|anotame|juego)$/i;
const BAJA_GRUPO_NATURAL_REGEX = /^(?:me\s+bajo|no\s+puedo\s+ir)$/i;
const LISTA_GRUPO_NATURAL_REGEX =
  /^(?:lista|hay\s+partido\??|cuando\s+(?:jugamos|se\s+juega)\??|donde\s+(?:jugamos|se\s+juega)\??)$/i;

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
    ? msg.key.participant || (msg.key.fromMe && ownPhone ? telefonoToJid(ownPhone) : '')
    : msg.key.fromMe && ownPhone
      ? telefonoToJid(ownPhone)
      : remoteJid;

  if (!rawSender && !msg.key.fromMe) return null;

  const participantPn =
    (typeof keyExtra.participantPn === 'string' && keyExtra.participantPn) ||
    (typeof keyExtra.senderPn === 'string' && keyExtra.senderPn) ||
    null;

  let telefono: string | null = null;
  if (rawSender && esJidTelefono(rawSender)) {
    telefono = normalizarTelefono(rawSender);
  } else if (participantPn) {
    telefono = normalizarTelefono(participantPn);
  } else if (msg.key.fromMe && ownPhone) {
    telefono = ownPhone;
  }

  const whatsappLid = normalizarLid(rawSender) || normalizarLid(remoteJid);

  const privateReplyJid = telefono
    ? telefonoToJid(telefono)
    : whatsappLid || rawSender || remoteJid;

  return {
    isGroup,
    remoteJid,
    senderJid: rawSender || privateReplyJid,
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

  const esDeMiPotrero =
    Boolean(msg.key.fromMe) ||
    Boolean(ownPhone && identidad.telefono === ownPhone) ||
    Boolean(
      env.ADMIN_NOTIFY_PHONE &&
        identidad.telefono === normalizarTelefono(env.ADMIN_NOTIFY_PHONE)
    );

  // 0A. Creación automática de partido cuando Mi Potrero anuncia un turno en el grupo
  const esComandoCrear = /^!crear\s+/i.test(texto);
  if (
    esDeMiPotrero &&
    texto.length >= 12 &&
    (esComandoCrear || (identidad.isGroup && !texto.startsWith('!')))
  ) {
    const anuncio = parsearAnuncioPartido(texto, esComandoCrear);
    if (anuncio) {
      try {
        if (identidad.isGroup) {
          await setActiveGroupJid(identidad.remoteJid);
        }

        const respuestaPartidoCreado =
          await crearPartidoDesdeAnuncioWhatsApp(anuncio);

        if (texto.includes('\n')) {
          const cargoIniciales = await handleListaPegadaEnGrupo({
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
          if (cargoIniciales) return;
        }

        await sendTrackedMessage(
          identidad.remoteJid,
          respuestaPartidoCreado,
          msg
        );
        return;
      } catch (err) {
        logger.error({ err }, 'Error creando partido desde anuncio en WhatsApp');
      }
    }
  }

  // 0B. Detección automática de LISTA NUMERADA copiada y pegada en el grupo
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
      if (fueLista) {
        await setActiveGroupJid(identidad.remoteJid);
        return;
      }
    } catch (err) {
      if (err instanceof DomainError) {
        await sendTrackedMessage(identidad.remoteJid, `⚠️ ${err.message}`, msg);
        return;
      }
      logger.error({ err }, 'Error procesando lista pegada en el grupo');
      return;
    }
  }

  // En grupos permitimos frases naturales cortas ("voy", "me anoto", "lista");
  // En privado, todo texto sin "!" va al motor conversacional inteligente para que se sienta natural y fluido.
  let textoComando = texto;
  if (identidad.isGroup && !texto.startsWith('!')) {
    if (VOY_GRUPO_NATURAL_REGEX.test(texto)) {
      const voyArgMatch = texto.match(/^voy\s+(.+)$/i);
      textoComando = voyArgMatch?.[1] ? `!voy ${voyArgMatch[1].trim()}` : '!voy';
    } else if (BAJA_GRUPO_NATURAL_REGEX.test(texto)) {
      textoComando = '!baja';
    } else if (LISTA_GRUPO_NATURAL_REGEX.test(texto)) {
      textoComando = '!partido';
    }
  }

  // 1. Comandos explícitos con ! (o frases naturales de grupo)
  if (textoComando.startsWith('!')) {
    const [rawCmd = '', ...rest] = textoComando.split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const argText = rest.join(' ').trim();

    if (identidad.isGroup) {
      await setActiveGroupJid(identidad.remoteJid);
    } else {
      await simulateReadingAndTyping(sock, msg, 500);
    }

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
          '🤔 No reconocí ese comando.\nPodés escribir *voy* (o anotarte en la lista), *!partido*, *!baja* o *!ayuda*.';
      }

      if (respuesta) {
        await sendTrackedMessage(identidad.remoteJid, respuesta, msg);
        if (!identidad.isGroup && VOY_ALIASES.has(cmd)) {
          await sendTrackedMessage(identidad.remoteJid, env.ALIAS_PAGO);
        }

        // Si ejecutó !voy o !baja por privado, reflejar la lista actualizada también en el grupo activo
        if (!identidad.isGroup && (VOY_ALIASES.has(cmd) || BAJA_ALIASES.has(cmd))) {
          const activeGroup = env.GRUPO_PERMITIDO_JID || (await getActiveGroupJid());
          const partidoActual = await obtenerPartidoActivoDetalle();
          if (activeGroup && partidoActual) {
            await sendTrackedMessage(
              activeGroup,
              `📋 *Lista actualizada:*\n\n${formatearMensajePartido(partidoActual)}`
            ).catch(() => {});
          }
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
      await simulateReadingAndTyping(sock, msg, 600);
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

  // 3. Motor conversacional inteligente en chat privado (lee la intención real, simula "escribiendo..." y responde según la DB)
  if (!identidad.isGroup && texto.length > 0) {
    if (msg.key.fromMe && !isSelfChat) {
      return;
    }

    try {
      await simulateReadingAndTyping(sock, msg, 750);

      const userKey =
        identidad.telefono || identidad.whatsappLid || identidad.remoteJid;

      const resultado = await handleConversacionPrivadaInteligente({
        texto,
        telefono: identidad.telefono,
        whatsappLid: identidad.whatsappLid,
        pushName: msg.pushName ?? null,
        userKey,
      });

      for (let i = 0; i < resultado.mensajesPrivados.length; i++) {
        const textoRespuesta = resultado.mensajesPrivados[i]!;
        await sendTrackedMessage(
          identidad.remoteJid,
          textoRespuesta,
          i === 0 ? msg : undefined
        );
      }

      if (resultado.mensajeParaGrupo) {
        await sendTrackedMessage(
          resultado.mensajeParaGrupo.grupoJid,
          resultado.mensajeParaGrupo.texto
        ).catch(() => {});
      }
    } catch (err) {
      if (err instanceof DomainError) {
        await sendTrackedMessage(identidad.remoteJid, `⚠️ ${err.message}`, msg);
        return;
      }
      logger.error({ err }, 'Error en asistente conversacional privado');
    }
  }
}
