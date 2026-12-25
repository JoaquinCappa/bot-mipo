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
import {
  isRecentBotSentEcho,
  simulateReadingAndTyping,
} from './client.js';
import {
  incrementSenaNotifiedCount,
  recordChatMessage,
} from './context/chat-context.js';
import {
  observeGroupParticipant,
  registerLidMapping,
  resolveKnownName,
  resolvePhoneFromLid,
} from './lid-resolver.js';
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
import {
  handleListaPegadaEnGrupo,
  parsearListaNumeradaGrupo,
} from './handlers/lista-grupo.handler.js';
import {
  crearPartidoDesdeAnuncioWhatsApp,
  parsearAnuncioPartido,
} from './handlers/anuncio-partido.handler.js';
import { handleMensajeNaturalGrupo } from './handlers/grupo-inteligente.handler.js';
import {
  auditarPagosPrivados,
  intentarConfirmarPagoPorAdminEnPrivado,
} from './jobs/auditar-pagos-privados.job.js';
import { handleConversacionPrivadaInteligente } from './handlers/conversacion-privada.handler.js';
import { obtenerPartidoActivoDetalle } from '../modules/partidos/partidos.service.js';
import { formatearMensajePartido } from './templates/messages.js';

const PARTIDO_ALIASES = new Set(['!partido', '!lista', '!turno', '!cancha']);
const VOY_ALIASES = new Set(['!voy', '!juego', '!anotame', '!estoy']);
const BAJA_ALIASES = new Set(['!baja', '!mebajo', '!novoy']);
const AYUDA_ALIASES = new Set(['!ayuda', '!comandos', '!menu', '!info', '!como']);

export function extraerTextoMensaje(msg: WAMessage): string {
  const content = extractMessageContent(msg.message);
  if (!content) return '';

  const edited = content.protocolMessage?.editedMessage;
  if (edited) {
    return (
      edited.conversation ||
      edited.extendedTextMessage?.text ||
      edited.imageMessage?.caption ||
      edited.documentMessage?.caption ||
      ''
    ).trim();
  }

  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.documentMessage?.caption ||
    content.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    content.associatedChildMessage?.message?.conversation ||
    content.associatedChildMessage?.message?.extendedTextMessage?.text ||
    ''
  ).trim();
}

function extraerTextoCitado(msg: WAMessage): string | null {
  const content = extractMessageContent(msg.message);
  const quoted = content?.extendedTextMessage?.contextInfo?.quotedMessage;
  if (!quoted) return null;
  const qText =
    quoted.conversation ||
    quoted.extendedTextMessage?.text ||
    quoted.imageMessage?.caption ||
    quoted.documentMessage?.caption ||
    '';
  return qText.trim() ? qText.trim().slice(0, 160) : null;
}

function esMensajeAutomatizadoDelBot(texto: string): boolean {
  return (
    texto.startsWith('⚽ *MI POTRERO —') ||
    texto.startsWith('⚽ *¡Sumado') ||
    texto.startsWith('⚽ Sumado ') ||
    texto.startsWith('📋 *Lista actualizada:*') ||
    texto.startsWith('✅ *¡Partido armado!*') ||
    texto.startsWith('⚠️ *¡Ojo que se había pisado la lista!*') ||
    texto.startsWith('🔄 *Baja registrada:*') ||
    texto.startsWith('🙌 *¡Hola ')
  );
}

export function resolverIdentidadRemitente(msg: WAMessage, ownPhone: string | null): {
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

  const whatsappLid = normalizarLid(rawSender) || normalizarLid(remoteJid);

  let telefono: string | null = null;
  if (rawSender && esJidTelefono(rawSender)) {
    telefono = normalizarTelefono(rawSender);
  } else if (participantPn) {
    telefono = normalizarTelefono(participantPn);
  } else if (msg.key.fromMe && ownPhone) {
    telefono = ownPhone;
  }

  // Si conocemos el mapeo @lid <-> teléfono real desde groupMetadata/contacts, resolverlo
  if (whatsappLid && telefono) {
    registerLidMapping(whatsappLid, telefono);
  } else if (!telefono && whatsappLid) {
    telefono = resolvePhoneFromLid(whatsappLid);
  }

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
  historicalOnly?: boolean;
}): Promise<void> {
  const { sock, msg, logger, ownPhone, sendTrackedMessage, historicalOnly } = params;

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
  const textoCitado = extraerTextoCitado(msg);
  const textoParaContexto = textoCitado
    ? `${texto} (respondiendo a: "${textoCitado}")`
    : texto;

  // Evitar cualquier bucle si Baileys re-emite un mensaje enviado por Fulbi
  if (
    texto &&
    (isRecentBotSentEcho(identidad.remoteJid, texto) ||
      (msg.key.fromMe && esMensajeAutomatizadoDelBot(texto)))
  ) {
    return;
  }

  const isSelfChat =
    Boolean(ownPhone) && normalizarTelefono(identidad.remoteJid) === ownPhone;

  const esDeMiPotrero =
    Boolean(msg.key.fromMe) ||
    Boolean(ownPhone && identidad.telefono === ownPhone) ||
    Boolean(
      env.ADMIN_NOTIFY_PHONE &&
        identidad.telefono === normalizarTelefono(env.ADMIN_NOTIFY_PHONE)
    );

  const pushNameResuelto =
    msg.pushName?.trim() ||
    resolveKnownName(identidad.telefono, identidad.whatsappLid) ||
    null;

  // Registrar el grupo activo solo si todavía no hay uno fijado, y guardar el mensaje en la memoria de contexto
  if (identidad.isGroup) {
    observeGroupParticipant({
      groupId: identidad.remoteJid,
      phone: identidad.telefono,
      lid: identidad.whatsappLid,
      pushName: pushNameResuelto,
    });
    const yaHayGrupo = await getActiveGroupJid();
    if (!yaHayGrupo) {
      await setActiveGroupJid(identidad.remoteJid);
    }
    if (texto) {
      await recordChatMessage(identidad.remoteJid, {
        senderName:
          pushNameResuelto ||
          identidad.telefono ||
          (msg.key.fromMe ? 'Mi Potrero' : 'Jugador'),
        telefono: identidad.telefono,
        isFromBot: false,
        isFromAdmin: Boolean(msg.key.fromMe),
        text: textoParaContexto,
      });
    }
  }

  const adjuntoDm = !identidad.isGroup ? extraerAdjuntoComprobante(msg) : null;

  if (!identidad.isGroup && (texto || adjuntoDm)) {
    const dmKey = identidad.telefono || identidad.whatsappLid || identidad.remoteJid;
    const enviadoPorAdminEnPrivado = Boolean(msg.key.fromMe) && !isSelfChat;
    const textoGuardarDm = texto
      ? adjuntoDm
        ? `${textoParaContexto} [Adjunto comprobante imagen/PDF]`
        : textoParaContexto
      : '[Adjunto comprobante imagen/PDF]';

    await recordChatMessage(dmKey, {
      senderName: enviadoPorAdminEnPrivado
        ? 'Mi Potrero (Admin humano)'
        : pushNameResuelto || identidad.telefono || 'Jugador',
      telefono: identidad.telefono,
      isFromBot: false,
      isFromAdmin: enviadoPorAdminEnPrivado,
      text: textoGuardarDm,
    });

    // Si el admin ya le mandó manualmente el alias o pidió seña por privado, marcarlo como ya notificado para que Fulbi no lo mande de vuelta
    if (
      enviadoPorAdminEnPrivado &&
      texto &&
      /\b(?:mi\.potrero|alias|se[ñn]a|transfer|comprobante)\b/i.test(texto)
    ) {
      const partidoActivo = await obtenerPartidoActivoDetalle().catch(() => null);
      if (partidoActivo) {
        await incrementSenaNotifiedCount(partidoActivo.id, dmKey, 1);
      }
    }

    // Si el admin respondió "joya", "listo", "recibido", "✅", etc. en privado tras comprobante/seña, confirmar el pago automáticamente
    if (enviadoPorAdminEnPrivado && texto) {
      const confirmRes = await intentarConfirmarPagoPorAdminEnPrivado({
        dmKey,
        telefono: identidad.telefono,
        whatsappLid: identidad.whatsappLid,
        pushName: pushNameResuelto,
        textoAdmin: texto,
      }).catch(() => ({ confirmado: false }));

      if (confirmRes.confirmado && !historicalOnly) {
        await sock
          .sendMessage(identidad.remoteJid, {
            react: { text: '✅', key: msg.key },
          })
          .catch(() => {});
      }
    }
  }

  // En mensajes históricos diferidos (>3m al reconectar), solo guardar contexto y confirmar "joya" sin enviar respuestas tardías
  if (historicalOnly) {
    return;
  }

  // Comando interno rápido del admin en self-chat para revisar señas en privados al instante
  if (isSelfChat && /^!auditar\b/i.test(texto)) {
    const res = await auditarPagosPrivados({
      notificarAdmin: false,
      origin: 'manual',
      ownPhone,
    });
    await sendTrackedMessage(
      identidad.remoteJid,
      `🔎 *Revisión de señas en privados*\n• Chats escaneados: *${res.chatsEscaneados}*\n• Confirmados ahora por tu "joya": *${res.autoConfirmados.length}*\n• Esperando tu ok: *${res.marcadosPorRevisar.length}*\n• Faltan señar: *${res.pendientesTotal}* (Pagados: *${res.pagadosTotal}/${res.cuposTotales}*)`,
      msg
    );
    return;
  }

  // 0A. Creación automática de partido cuando Mi Potrero anuncia un turno en el grupo
  const esComandoCrear = /^!crear\s+/i.test(texto);
  const contieneListaNumerada =
    identidad.isGroup && texto.includes('\n') && parsearListaNumeradaGrupo(texto).esLista;
  if (
    esDeMiPotrero &&
    texto.length >= 12 &&
    (esComandoCrear || (identidad.isGroup && !texto.startsWith('!')))
  ) {
    const anuncio = parsearAnuncioPartido(texto, esComandoCrear);
    const partidoYaAbierto = contieneListaNumerada
      ? await obtenerPartidoActivoDetalle().catch(() => null)
      : null;

    if (anuncio && !partidoYaAbierto) {
      try {
        const respuestaPartidoCreado =
          await crearPartidoDesdeAnuncioWhatsApp(anuncio);

        if (texto.includes('\n')) {
          await handleListaPegadaEnGrupo({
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
        }

        // Si el admin lo anunció con texto natural en el grupo, solo reaccionar ✅ sin reenviar el mensaje que ya mandó él
        if (esComandoCrear) {
          await sendTrackedMessage(
            identidad.remoteJid,
            respuestaPartidoCreado,
            msg
          );
        } else {
          await sock
            .sendMessage(identidad.remoteJid, {
              react: { text: '✅', key: msg.key },
            })
            .catch(() => {});
        }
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

  // 1. Comandos explícitos con prefijo ! (!partido, !voy, !estoy, !baja, !ayuda)
  if (texto.startsWith('!')) {
    const [rawCmd = '', ...rest] = texto.split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const argText = rest.join(' ').trim();

    if (!identidad.isGroup) {
      await simulateReadingAndTyping(sock, msg, 450);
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
          '🤔 No reconocí ese comando.\nPodés escribir *estoy* / *voy*, *!partido*, *!baja* o *!ayuda*.';
      }

      if (respuesta) {
        await sendTrackedMessage(identidad.remoteJid, respuesta, msg);
        if (!identidad.isGroup && VOY_ALIASES.has(cmd)) {
          await sendTrackedMessage(identidad.remoteJid, env.ALIAS_PAGO);
        }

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

  // 2. Mensajes naturales en el GRUPO ("estoy", "voy", "+1", "me bajo", preguntas sobre el partido y contexto IA)
  if (identidad.isGroup && texto.length > 0) {
    try {
      await handleMensajeNaturalGrupo({
        sock,
        msg,
        texto,
        remoteJid: identidad.remoteJid,
        telefono: identidad.telefono,
        whatsappLid: identidad.whatsappLid,
        privateReplyJid: identidad.privateReplyJid,
        pushName: msg.pushName ?? null,
        sendTrackedMessage,
      });
    } catch (err) {
      if (err instanceof DomainError) {
        await sendTrackedMessage(identidad.remoteJid, `⚠️ ${err.message}`, msg);
        return;
      }
      logger.error({ err }, 'Error procesando mensaje natural en grupo');
    }
    return;
  }

  // 3. Captura de imágenes o PDF en chat privado para comprobantes de seña
  if (!identidad.isGroup && extraerAdjuntoComprobante(msg)) {
    if (msg.key.fromMe && !isSelfChat) {
      return;
    }

    try {
      await simulateReadingAndTyping(sock, msg, 550);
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

  // 4. Motor conversacional inteligente en chat privado (Fulbi IA con memoria del grupo + DM)
  if (!identidad.isGroup && texto.length > 0) {
    if (msg.key.fromMe && !isSelfChat) {
      return;
    }

    try {
      await simulateReadingAndTyping(sock, msg, 650);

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
