import {
  downloadMediaMessage,
  extractMessageContent,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import { prisma } from '../../db/prisma.js';
import { env } from '../../config/env.js';
import { buscarJugadorPorIdentidad } from '../../modules/jugadores/jugadores.service.js';
import {
  reclamarSlotInvitadoSiCoincide,
  registrarComprobanteDesdeChatPrivado,
} from '../../modules/inscripciones/inscripciones.service.js';
import { formatearFechaHoraAR } from '../../utils/phone.js';
import { getRecentChatContext } from '../context/chat-context.js';
import { isPlayerInGroup } from '../lid-resolver.js';
import { getActiveGroupJid } from '../postgres-auth-state.js';

export function extraerAdjuntoComprobante(msg: WAMessage): {
  mimeType: string;
  fileName: string | null;
} | null {
  const content = extractMessageContent(msg.message);
  if (!content) return null;

  if (content.imageMessage) {
    return {
      mimeType: content.imageMessage.mimetype || 'image/jpeg',
      fileName: 'comprobante.jpg',
    };
  }

  const doc =
    content.documentMessage ||
    content.documentWithCaptionMessage?.message?.documentMessage;

  if (doc) {
    const mime = (doc.mimetype || '').toLowerCase();
    const fileName = doc.fileName || null;
    const esPdfOImagen =
      mime === 'application/pdf' ||
      mime.startsWith('image/') ||
      Boolean(fileName && /\.(pdf|jpg|jpeg|png|webp)$/i.test(fileName));

    if (esPdfOImagen) {
      return {
        mimeType: mime || 'application/pdf',
        fileName,
      };
    }
  }

  return null;
}

export async function handleComprobantePrivado(params: {
  sock: WASocket;
  msg: WAMessage;
  logger: Logger;
  telefono: string | null;
  whatsappLid: string | null;
}): Promise<string | null> {
  const adjunto = extraerAdjuntoComprobante(params.msg);
  if (!adjunto) return null;

  // Verificar primero si el remitente es un jugador con inscripción activa (o si su nombre coincide con alguien en la lista)
  let jugador = await buscarJugadorPorIdentidad({
    telefono: params.telefono,
    whatsappLid: params.whatsappLid,
  });

  if (!jugador) {
    const userKey = params.telefono || params.whatsappLid || '';
    const recentMsgs = userKey ? await getRecentChatContext(userKey, 6) : [];
    const textCandidates = recentMsgs
      .filter((m) => !m.isFromBot && !m.isFromAdmin)
      .map((m) => m.text.trim())
      .filter((t) => t.length >= 2 && t.length <= 40);

    const claimed = await reclamarSlotInvitadoSiCoincide({
      telefono: params.telefono,
      whatsappLid: params.whatsappLid,
      nombresCandidatos: [params.msg.pushName, ...textCandidates],
    });
    if (claimed) {
      jugador = await buscarJugadorPorIdentidad({
        telefono: params.telefono,
        whatsappLid: params.whatsappLid,
      });
    } else {
      const activeGroupId =
        env.GRUPO_PERMITIDO_JID ?? (await getActiveGroupJid());
      const enGrupo = isPlayerInGroup({
        groupId: activeGroupId,
        telefono: params.telefono || 'lid_unknown',
        whatsappLid: params.whatsappLid,
        nombre: params.msg.pushName || '',
      });
      if (enGrupo === true || recentMsgs.length > 0) {
        return `🙌 ¡Recibí tu archivo, *${params.msg.pushName?.trim() || 'crack'}*! Decime con qué *nombre* estás anotado en la lista del partido así lo asocio al toque a tu lugar y queda en revisión ✅.`;
      }
      return null; // Ignorar silenciosamente mensajes privados de contactos que no son del grupo ni jugadores
    }
  }

  if (!jugador) {
    return null;
  }

  const inscripcionActiva = await prisma.inscripcion.findFirst({
    where: {
      jugador_id: jugador.id,
      activa: true,
      partido: {
        estado: { in: ['abierto', 'completo'] },
      },
    },
    include: { partido: true },
    orderBy: { partido: { created_at: 'desc' } },
  });

  if (!inscripcionActiva) {
    return null; // No tiene partido activo pendiente, ignorar en silencio
  }

  if (inscripcionActiva.estado_pago === 'pagado') {
    return `✅ *${jugador.nombre}*, tu pago para *${inscripcionActiva.partido.cancha}* ya se encuentra *APROBADO*.`;
  }

  const mediaBuffer = (await downloadMediaMessage(
    params.msg,
    'buffer',
    {},
    {
      logger: params.logger,
      reuploadRequest: params.sock.updateMediaMessage,
    }
  )) as Buffer;

  const registro = await registrarComprobanteDesdeChatPrivado({
    telefono: params.telefono,
    whatsappLid: params.whatsappLid,
    buffer: mediaBuffer,
    mimeType: adjunto.mimeType,
    originalName: adjunto.fileName,
  });

  if (!registro.matched) {
    return null;
  }

  return [
    `🧾 *¡Comprobante recibido, ${registro.inscripcion.jugador.nombre}!*`,
    `Tu pago para *${registro.partidoCancha}* (${formatearFechaHoraAR(registro.partidoFecha)}) pasó a estado *por revisar*.`,
    `Te vamos a avisar por acá apenas el administrador lo confirme.`,
  ].join('\n');
}
