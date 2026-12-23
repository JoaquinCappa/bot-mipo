import {
  downloadMediaMessage,
  extractMessageContent,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import { prisma } from '../../db/prisma.js';
import { buscarJugadorPorIdentidad } from '../../modules/jugadores/jugadores.service.js';
import { registrarComprobanteDesdeChatPrivado } from '../../modules/inscripciones/inscripciones.service.js';
import { formatearFechaHoraAR } from '../../utils/phone.js';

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

  // Verificar primero si el remitente es un jugador con inscripción activa para no descargar archivos ajenos
  const jugador = await buscarJugadorPorIdentidad({
    telefono: params.telefono,
    whatsappLid: params.whatsappLid,
  });

  if (!jugador) {
    return null; // Ignorar silenciosamente mensajes privados de contactos que no son jugadores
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
