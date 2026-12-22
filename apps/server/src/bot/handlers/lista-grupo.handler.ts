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

  // Si la lista pegada es idéntica a la actual (ej: el admin acaba de publicar la lista en el grupo), no hacer nada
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
    const baja = await darDeBajaInscripcion({
      inscripcionId: inscripcionRemitente.id,
    });

    const avisoTardia = baja.esBajaTardia
      ? ` _(registrada como baja tardía <${env.HORAS_LIMITE_BAJA}h)_`
      : '';

    await params.sendTrackedMessage(
      params.remoteJid,
      `🔄 *${inscripcionRemitente.jugador.nombre}* liberó su lugar (${baja.partido.metricas.cupos_ocupados}/${baja.partido.cupos})${avisoTardia}.`,
      params.msg
    );
    return true;
  }

  if (nuevosEnLista.length === 0) {
    return true;
  }

  const senaStr = formatearMonedaARS(env.MONTO_SENA);
  const pisaronLaLista = faltantesEnLista.length > 0 && nuevosEnLista.length > 0;
  let remitenteAsignado = Boolean(inscripcionRemitente);
  const nombresCargados: string[] = [];
  const invitadosSinTelefono: string[] = [];

  for (const nuevo of nuevosEnLista) {
    // 1. ¿El remitente aún no estaba anotado y se acaba de anotar él mismo?
    const coincidePushName =
      Boolean(params.pushName) &&
      normalizarNombreComparacion(params.pushName!) === nuevo.norm;

    const asignarAlRemitente =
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
        const dmTexto = formatearDmDatosPago({
          nombreJugador: res.inscripcion.jugador.nombre,
          partido: res.partido,
          posicion: res.posicion,
        });
        await params.sendTrackedMessage(params.privateReplyJid, dmTexto);
        await params.sendTrackedMessage(params.privateReplyJid, env.ALIAS_PAGO);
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
        const jidCrm = telefonoToJid(jugadorCrm.telefono);
        const dmTexto = formatearDmDatosPago({
          nombreJugador: res.inscripcion.jugador.nombre,
          partido: res.partido,
          posicion: res.posicion,
        });
        await params.sendTrackedMessage(jidCrm, dmTexto);
        await params.sendTrackedMessage(jidCrm, env.ALIAS_PAGO);
      }
      continue;
    }

    // 3. Invitado / tercero agregado en la lista cuyo teléfono aún no conocemos
    const guestPhone = `invitado_${Date.now()}_${nuevo.slot}`;
    const res = await inscribirJugador({
      partidoId: partido.id,
      telefono: guestPhone,
      nombre: nuevo.nombre,
      nombreExplicit: true,
    });

    nombresCargados.push(
      `*${res.inscripcion.jugador.nombre}* (#${res.posicion}/${res.cuposTotales})`
    );
    invitadosSinTelefono.push(res.inscripcion.jugador.nombre);
  }

  // Reacción rápida con pelota al mensaje de la lista
  try {
    await params.sock.sendMessage(params.remoteJid, {
      react: { text: '⚽', key: params.msg.key },
    });
  } catch {
    // Ignorar si falla la reacción
  }

  // Si alguien anotó a un amigo sin teléfono registrado, le avisamos por privado a quien lo anotó cómo señar
  if (invitadosSinTelefono.length > 0) {
    await params.sendTrackedMessage(
      params.privateReplyJid,
      `🙌 Anoté en la lista a *${invitadosSinTelefono.join(', ')}*.\nComo no tengo su número agendado, decile que nos escriba a este WhatsApp (o mandame vos su comprobante aclarando el nombre) tras transferir la seña de *${senaStr}* al alias *${env.ALIAS_PAGO}*.`
    );
  }

  // Si pisaron la lista por accidente, publicamos la lista corregida con todos para que nadie quede afuera
  if (pisaronLaLista) {
    const partidoActualizado = await obtenerPartidoActivoDetalle();
    if (partidoActualizado) {
      await params.sendTrackedMessage(
        params.remoteJid,
        `⚠️ *¡Ojo que se había pisado la lista!* Sumé a ${nombresCargados.join(', ')} sin borrar a los que ya estaban:\n\n${formatearMensajePartido(partidoActualizado)}`,
        params.msg
      );
      return true;
    }
  }

  // Confirmación corta de 1 línea en el grupo para no inundar el chat
  const avisoDm =
    invitadosSinTelefono.length === nuevosEnLista.length
      ? `Te mandé info por privado para la seña (${senaStr}).`
      : `Envié el alias (*${env.ALIAS_PAGO}*) por privado para la seña de ${senaStr}.`;

  await params.sendTrackedMessage(
    params.remoteJid,
    `⚽ Cargado ${nombresCargados.join(', ')}. ${avisoDm}`,
    params.msg
  );

  return true;
}
