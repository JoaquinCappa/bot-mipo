import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { prisma } from '../../db/prisma.js';
import { buscarJugadorPorIdentidad } from '../../modules/jugadores/jugadores.service.js';
import { obtenerPartidoActivoDetalle } from '../../modules/partidos/partidos.service.js';
import {
  darDeBajaInscripcion,
  inscribirJugador,
} from '../../modules/inscripciones/inscripciones.service.js';
import { formatearMonedaARS, telefonoToJid } from '../../utils/phone.js';
import {
  getSenaNotifiedCount,
  incrementSenaNotifiedCount,
} from '../context/chat-context.js';
import {
  formatearDmDatosPago,
  formatearMensajePartido,
} from '../templates/messages.js';

export function normalizarNombreComparacion(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function limpiarNombreSlot(raw: string): string | null {
  let s = raw.trim();

  // Quitar marcas de formato WhatsApp
  s = s.replace(/[*_~`]/g, '').trim();

  // Quitar sufijos de estado comunes (ej: "— ✅ Señado", "- pendiente", "— En revisión")
  s = s
    .replace(
      /\s+[—–\-]\s*(?:✅|🧾|⏳)?\s*(?:señado|senado|pagado|revisando.*|en revisi[oó]n|falta.*|pendiente.*)$/i,
      ''
    )
    .trim();

  // Quitar emojis de estado al final del nombre
  s = s.replace(/[\s✅🧾⏳✔️☑️💰⚽🔴🟢]+$/gu, '').trim();

  // Quitar paréntesis de estado de pago al final
  s = s
    .replace(/\s*\((?:señado|senado|pagado|pendiente|confirmado)\)\s*$/i, '')
    .trim();

  if (!s) return null;

  const norm = normalizarNombreComparacion(s);
  if (
    !norm ||
    ['libre', 'disponible', 'vacio', 'cupo', 'lugar'].includes(norm)
  ) {
    return null;
  }

  return s;
}

export function parsearListaNumeradaGrupo(texto: string): {
  esLista: boolean;
  totalLineasNumeradas: number;
  ocupados: Array<{ slot: number; nombre: string; norm: string }>;
} {
  const lineas = texto.split(/\r?\n/);
  const numerosVistos = new Set<number>();
  const ocupados: Array<{ slot: number; nombre: string; norm: string }> = [];

  const lineRegex = /^\s*(\d{1,2})\s*[\.\-\)\:]\s*(.*)$/;

  for (const linea of lineas) {
    const match = linea.match(lineRegex);
    if (!match) continue;

    const slot = Number(match[1]);
    if (slot < 1 || slot > 30) continue;

    numerosVistos.add(slot);
    const nombreLimpio = limpiarNombreSlot(match[2] ?? '');
    if (nombreLimpio) {
      ocupados.push({
        slot,
        nombre: nombreLimpio,
        norm: normalizarNombreComparacion(nombreLimpio),
      });
    }
  }

  const esLista =
    numerosVistos.size >= 4 && numerosVistos.has(1) && numerosVistos.has(2);

  return {
    esLista,
    totalLineasNumeradas: numerosVistos.size,
    ocupados,
  };
}

export async function handleListaPegadaEnGrupo(params: {
  sock: WASocket;
  msg: WAMessage;
  texto: string;
  remoteJid: string;
  telefonoRemitente: string | null;
  whatsappLidRemitente: string | null;
  privateReplyJid: string;
  pushName: string | null;
  sendTrackedMessage: (jid: string, text: string, quoted?: WAMessage) => Promise<void>;
}): Promise<boolean> {
  const parsed = parsearListaNumeradaGrupo(params.texto);
  if (!parsed.esLista) return false;

  const partido = await obtenerPartidoActivoDetalle();
  if (!partido) return false;

  // Emparejar 1 a 1 los nombres de la lista pegada contra los ya inscriptos en la DB
  const existentesNoMatcheados = partido.inscripciones.map((insc) => ({
    insc,
    norm: normalizarNombreComparacion(insc.jugador.nombre),
    matched: false,
  }));

  const nuevosEnLista: Array<{ slot: number; nombre: string; norm: string }> = [];

  for (const item of parsed.ocupados) {
    const found = existentesNoMatcheados.find(
      (e) => !e.matched && e.norm === item.norm
    );
    if (found) {
      found.matched = true;
    } else {
      nuevosEnLista.push(item);
    }
  }

  const faltantesEnLista = existentesNoMatcheados
    .filter((e) => !e.matched)
    .map((e) => e.insc);

  // Si la lista pegada es idéntica a la actual, no hacer nada
  if (nuevosEnLista.length === 0 && faltantesEnLista.length === 0) {
    return true;
  }

  const jugadorRemitente = await buscarJugadorPorIdentidad({
    telefono: params.telefonoRemitente,
    whatsappLid: params.whatsappLidRemitente,
  });

  const inscripcionRemitente = jugadorRemitente
    ? partido.inscripciones.find((i) => i.jugador_id === jugadorRemitente.id)
    : undefined;

  // Caso Baja por lista: el remitente borró su propio nombre de la lista y no agregó a nadie
  if (
    nuevosEnLista.length === 0 &&
    inscripcionRemitente &&
    faltantesEnLista.some((f) => f.id === inscripcionRemitente.id)
  ) {
    await darDeBajaInscripcion({
      inscripcionId: inscripcionRemitente.id,
    });

    try {
      await params.sock.sendMessage(params.remoteJid, {
        react: { text: '🔄', key: params.msg.key },
      });
    } catch {
      // Ignorar
    }
    return true;
  }

  if (nuevosEnLista.length === 0) {
    return true;
  }

  const pisaronLaLista =
    !params.msg.key.fromMe &&
    faltantesEnLista.length > 0 &&
    nuevosEnLista.length > 0;

  let remitenteAsignado = Boolean(inscripcionRemitente);
  const nombresParaRemitente: string[] = [];
  let primeraPosicionRemitente = 1;
  const nombresCargados: string[] = [];

  for (const nuevo of nuevosEnLista) {
    // 1. ¿El remitente aún no estaba anotado y se acaba de anotar él mismo? (no aplica si el mensaje es del admin)
    const coincidePushName =
      Boolean(params.pushName) &&
      normalizarNombreComparacion(params.pushName!) === nuevo.norm;

    const asignarAlRemitente =
      !params.msg.key.fromMe &&
      !remitenteAsignado &&
      (nuevosEnLista.length === 1 || coincidePushName) &&
      Boolean(params.telefonoRemitente || params.whatsappLidRemitente);

    if (asignarAlRemitente) {
      remitenteAsignado = true;
      const res = await inscribirJugador({
        partidoId: partido.id,
        telefono: params.telefonoRemitente,
        whatsappLid: params.whatsappLidRemitente,
        nombre: nuevo.nombre,
        nombreExplicit: true,
      });

      nombresCargados.push(
        `*${res.inscripcion.jugador.nombre}* (#${res.posicion}/${res.cuposTotales})`
      );

      if (res.inscripcion.estado_pago === 'pendiente') {
        if (nombresParaRemitente.length === 0) {
          primeraPosicionRemitente = res.posicion;
        }
        nombresParaRemitente.push(res.inscripcion.jugador.nombre);
      }
      continue;
    }

    // 2. ¿Existe ya en el CRM un jugador con ese nombre y teléfono real?
    const jugadorCrm = await prisma.jugador.findFirst({
      where: {
        nombre: { equals: nuevo.nombre, mode: 'insensitive' },
      },
    });

    if (
      jugadorCrm &&
      !jugadorCrm.telefono.startsWith('invitado_') &&
      !jugadorCrm.telefono.startsWith('lid_')
    ) {
      const res = await inscribirJugador({
        partidoId: partido.id,
        telefono: jugadorCrm.telefono,
        whatsappLid: jugadorCrm.whatsapp_lid,
        nombre: jugadorCrm.nombre,
      });

      nombresCargados.push(
        `*${res.inscripcion.jugador.nombre}* (#${res.posicion}/${res.cuposTotales})`
      );

      if (res.inscripcion.estado_pago === 'pendiente') {
        const yaNotificado = await getSenaNotifiedCount(
          partido.id,
          jugadorCrm.telefono
        );
        if (yaNotificado === 0) {
          const jidCrm = telefonoToJid(jugadorCrm.telefono);
          const dmTexto = formatearDmDatosPago({
            nombreJugador: res.inscripcion.jugador.nombre,
            partido: res.partido,
            posicion: res.posicion,
          });
          await params.sendTrackedMessage(jidCrm, dmTexto).catch(() => {});
          await params.sendTrackedMessage(jidCrm, env.ALIAS_PAGO).catch(() => {});
          await incrementSenaNotifiedCount(partido.id, jugadorCrm.telefono, 1);
        }
      }
      continue;
    }

    // 3. Invitado / tercero agregado en la lista cuyo teléfono aún no conocemos
    const anfitrion = jugadorRemitente?.nombre || params.pushName;
    const guestLabel =
      !params.msg.key.fromMe && anfitrion
        ? `${nuevo.nombre} (inv. ${anfitrion})`
        : nuevo.nombre;

    const guestPhone = `invitado_${Date.now()}_${nuevo.slot}`;
    const res = await inscribirJugador({
      partidoId: partido.id,
      telefono: guestPhone,
      nombre: guestLabel,
      nombreExplicit: true,
    });

    nombresCargados.push(
      `*${res.inscripcion.jugador.nombre}* (#${res.posicion}/${res.cuposTotales})`
    );
    if (!params.msg.key.fromMe) {
      if (nombresParaRemitente.length === 0) {
        primeraPosicionRemitente = res.posicion;
      }
      nombresParaRemitente.push(nuevo.nombre);
    }
  }

  // Reacción discreta en el grupo (sin reenviar ni pisar la lista que ya mandó la gente)
  try {
    await params.sock.sendMessage(params.remoteJid, {
      react: { text: '⚽', key: params.msg.key },
    });
  } catch {
    // Ignorar si falla la reacción
  }

  // Enviar 1 único DM consolidado al remitente por todos los lugares que anotó (si no es el admin y no fue ya notificado)
  if (!params.msg.key.fromMe && nombresParaRemitente.length > 0) {
    const senderKey =
      params.telefonoRemitente ||
      params.whatsappLidRemitente ||
      params.privateReplyJid;
    const partidoActual = await obtenerPartidoActivoDetalle();
    const yaNotificados = await getSenaNotifiedCount(partido.id, senderKey);

    if (partidoActual && yaNotificados === 0) {
      const dmTexto = formatearDmDatosPago({
        nombreJugador:
          jugadorRemitente?.nombre ||
          params.pushName ||
          nombresParaRemitente[0] ||
          'crack',
        partido: partidoActual,
        posicion: primeraPosicionRemitente,
        cantidadLugares: nombresParaRemitente.length,
        nombresAnotados: nombresParaRemitente,
      });
      await params
        .sendTrackedMessage(params.privateReplyJid, dmTexto)
        .catch(() => {});
      await params
        .sendTrackedMessage(params.privateReplyJid, env.ALIAS_PAGO)
        .catch(() => {});
      await incrementSenaNotifiedCount(
        partido.id,
        senderKey,
        nombresParaRemitente.length
      );
    } else if (partidoActual && yaNotificados > 0) {
      // Ya le habíamos pedido seña antes, pero acaba de sumar más lugares nuevos en esta lista
      const extraSena = formatearMonedaARS(
        env.MONTO_SENA * nombresParaRemitente.length
      );
      await params
        .sendTrackedMessage(
          params.privateReplyJid,
          `🙌 Sumé también ${nombresParaRemitente.length === 1 ? 'a' : 'a los'} *${nombresParaRemitente.join(', ')}*. Por ${nombresParaRemitente.length === 1 ? 'ese lugar nuevo' : `esos ${nombresParaRemitente.length} lugares nuevos`} sumale *${extraSena}* de seña al alias *${env.ALIAS_PAGO}* y mandame el comprobante por acá.`
        )
        .catch(() => {});
      await incrementSenaNotifiedCount(
        partido.id,
        senderKey,
        nombresParaRemitente.length
      );
    }
  }

  // Solo intervenir en el grupo si alguien pisó/borró por accidente a jugadores que ya estaban anotados
  if (pisaronLaLista) {
    const partidoActualizado = await obtenerPartidoActivoDetalle();
    if (partidoActualizado) {
      await params.sendTrackedMessage(
        params.remoteJid,
        `⚠️ *¡Ojo que se había pisado la lista!* Sumé a ${nombresCargados.join(', ')} sin borrar a los que ya estaban:\n\n${formatearMensajePartido(partidoActualizado)}`,
        params.msg
      );
    }
  }

  return true;
}
