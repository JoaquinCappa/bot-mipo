import { randomUUID } from 'node:crypto';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import type { PartidoDetalleDTO } from '@mi-potrero/shared';
import { env } from '../../config/env.js';
import { prisma } from '../../db/prisma.js';
import { buscarJugadorPorIdentidad } from '../../modules/jugadores/jugadores.service.js';
import {
  obtenerPartidoActivoDetalle,
  obtenerPartidoDetalle,
} from '../../modules/partidos/partidos.service.js';
import {
  darDeBajaInscripcion,
  inscribirJugador,
  revisarPagoInscripcion,
  type ResultadoInscripcion,
} from '../../modules/inscripciones/inscripciones.service.js';
import {
  formatearMonedaARS,
  normalizarLid,
  normalizarTelefono,
  telefonoToJid,
} from '../../utils/phone.js';
import {
  getSenaNotifiedCount,
  incrementSenaNotifiedCount,
} from '../context/chat-context.js';
import { resolveGroupMemberByName } from '../lid-resolver.js';
import { getActiveGroupJid } from '../postgres-auth-state.js';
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

export function tieneMarcaPagoEnLinea(raw: string): boolean {
  return /(?:✅|✔️|☑️|💰|\b(?:se[ñn]ado|pagado|confirmado)\b)/i.test(raw);
}

export function parsearListaNumeradaGrupo(texto: string): {
  esLista: boolean;
  totalLineasNumeradas: number;
  ocupados: Array<{ slot: number; nombre: string; norm: string; senado: boolean }>;
} {
  const lineas = texto.split(/\r?\n/);
  const numerosVistos = new Set<number>();
  const ocupados: Array<{ slot: number; nombre: string; norm: string; senado: boolean }> = [];

  // Soporta "1-santi", "2 jhoan", "3. Daniel", "4) Alejo", "5: Nico", "1️⃣ Mati", o casilleros vacíos ("11-", "12 ")
  const lineRegex = /^\s*(\d{1,2})(?:\s*[\.\-\)\:]+\s*(.*)|\s+(.*)|\s*$)$/;

  for (const linea of lineas) {
    const cleanedLine = linea
      .replace(/[\uFE0F\u20E3]/g, '. ')
      .replace(/^\s*[*_]+/, '');
    const match = cleanedLine.match(lineRegex);
    if (!match) continue;

    const slot = Number(match[1]);
    if (slot < 1 || slot > 30) continue;

    numerosVistos.add(slot);
    const rawNombre = (match[2] ?? match[3] ?? '').trim();
    const senado = tieneMarcaPagoEnLinea(rawNombre);
    const nombreLimpio = limpiarNombreSlot(rawNombre);
    if (nombreLimpio) {
      ocupados.push({
        slot,
        nombre: nombreLimpio,
        norm: normalizarNombreComparacion(nombreLimpio),
        senado,
      });
    }
  }

  const esLista =
    numerosVistos.size >= 2 &&
    numerosVistos.has(1) &&
    numerosVistos.has(2) &&
    ocupados.length >= 1;

  return {
    esLista,
    totalLineasNumeradas: numerosVistos.size,
    ocupados,
  };
}

/**
 * Inscribe a un tercero nombrado (ej: desde lista pegada o "anotalo a Tincho") evitando
 * colisionar con jugadores ya anotados en el mismo partido (como dos "Santi") e intentando
 * resolver su teléfono real tanto desde el CRM como desde los integrantes del grupo de WhatsApp.
 */
export async function inscribirTerceroConResolucion(params: {
  partidoId: string;
  nombre: string;
  anotadoPor: string | null;
  activeGroupId: string | null;
  jugadorIdsEnPartido: Set<string>;
  phonesEnPartido: Set<string>;
  lidsEnPartido: Set<string>;
  sendTrackedMessage?: (jid: string, text: string, quoted?: WAMessage) => Promise<void>;
}): Promise<{ resultado: ResultadoInscripcion; dmEnviadoAlJugador: boolean }> {
  // 1. Buscar coincidencias exactas en el CRM que todavía NO estén inscriptas en este partido
  const candidatosCrm = await prisma.jugador.findMany({
    where: {
      nombre: { equals: params.nombre, mode: 'insensitive' },
    },
    orderBy: { asistencias: 'desc' },
  });

  const realesDisponibles = candidatosCrm.filter(
    (c) =>
      !params.jugadorIdsEnPartido.has(c.id) &&
      !c.telefono.startsWith('invitado_') &&
      !c.telefono.startsWith('lid_')
  );

  // Solo asociar automáticamente a un jugador real del CRM si la coincidencia no es ambigua
  const jugadorCrm =
    realesDisponibles.length === 1 ? realesDisponibles[0]! : null;

  if (jugadorCrm) {
    const res = await inscribirJugador({
      partidoId: params.partidoId,
      telefono: jugadorCrm.telefono,
      whatsappLid: jugadorCrm.whatsapp_lid,
      nombre: jugadorCrm.nombre,
      anotadoPor: params.anotadoPor,
    });
    params.jugadorIdsEnPartido.add(res.inscripcion.jugador_id);
    params.phonesEnPartido.add(normalizarTelefono(jugadorCrm.telefono));
    if (jugadorCrm.whatsapp_lid) {
      const lidNorm = normalizarLid(jugadorCrm.whatsapp_lid);
      if (lidNorm) params.lidsEnPartido.add(lidNorm);
    }

    let dmEnviadoAlJugador = false;
    if (params.sendTrackedMessage && res.inscripcion.estado_pago === 'pendiente') {
      const yaNotificado = await getSenaNotifiedCount(
        params.partidoId,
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
        await incrementSenaNotifiedCount(
          params.partidoId,
          jugadorCrm.telefono,
          1
        );
        dmEnviadoAlJugador = true;
      }
    }

    return { resultado: res, dmEnviadoAlJugador };
  }

  // 2. Buscar coincidencia única entre los integrantes conocidos del grupo de WhatsApp
  const miembroGrupo = resolveGroupMemberByName(
    params.activeGroupId,
    params.nombre,
    params.phonesEnPartido,
    params.lidsEnPartido
  );

  if (miembroGrupo && (miembroGrupo.phone || miembroGrupo.lid)) {
    const res = await inscribirJugador({
      partidoId: params.partidoId,
      telefono: miembroGrupo.phone,
      whatsappLid: miembroGrupo.lid,
      nombre: params.nombre,
      nombreExplicit: true,
      anotadoPor: params.anotadoPor,
    });
    params.jugadorIdsEnPartido.add(res.inscripcion.jugador_id);
    if (miembroGrupo.phone) params.phonesEnPartido.add(miembroGrupo.phone);
    if (miembroGrupo.lid) params.lidsEnPartido.add(miembroGrupo.lid);

    let dmEnviadoAlJugador = false;
    const targetDmJid = miembroGrupo.phone
      ? telefonoToJid(miembroGrupo.phone)
      : miembroGrupo.lid!;
    const dmKey = miembroGrupo.phone || miembroGrupo.lid!;

    if (params.sendTrackedMessage && res.inscripcion.estado_pago === 'pendiente') {
      const yaNotificado = await getSenaNotifiedCount(params.partidoId, dmKey);
      if (yaNotificado === 0) {
        const dmTexto = formatearDmDatosPago({
          nombreJugador: res.inscripcion.jugador.nombre,
          partido: res.partido,
          posicion: res.posicion,
        });
        await params.sendTrackedMessage(targetDmJid, dmTexto).catch(() => {});
        await params
          .sendTrackedMessage(targetDmJid, env.ALIAS_PAGO)
          .catch(() => {});
        await incrementSenaNotifiedCount(params.partidoId, dmKey, 1);
        dmEnviadoAlJugador = true;
      }
    }

    return { resultado: res, dmEnviadoAlJugador };
  }

  // 3. Invitado / jugador cuyo WhatsApp todavía no se pudo vincular
  const guestPhone = `invitado_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const res = await inscribirJugador({
    partidoId: params.partidoId,
    telefono: guestPhone,
    nombre: params.nombre,
    nombreExplicit: true,
    anotadoPor: params.anotadoPor,
  });
  params.jugadorIdsEnPartido.add(res.inscripcion.jugador_id);

  return { resultado: res, dmEnviadoAlJugador: false };
}

function buildPartidoTrackerSets(partido: PartidoDetalleDTO): {
  jugadorIdsEnPartido: Set<string>;
  phonesEnPartido: Set<string>;
  lidsEnPartido: Set<string>;
} {
  const jugadorIdsEnPartido = new Set<string>();
  const phonesEnPartido = new Set<string>();
  const lidsEnPartido = new Set<string>();

  for (const insc of partido.inscripciones) {
    jugadorIdsEnPartido.add(insc.jugador_id);
    if (
      !insc.jugador.telefono.startsWith('invitado_') &&
      !insc.jugador.telefono.startsWith('lid_')
    ) {
      phonesEnPartido.add(normalizarTelefono(insc.jugador.telefono));
    }
    const lid = normalizarLid(insc.jugador.whatsapp_lid);
    if (lid) lidsEnPartido.add(lid);
  }

  return { jugadorIdsEnPartido, phonesEnPartido, lidsEnPartido };
}

/**
 * Importación manual de una lista de WhatsApp desde el panel administrativo.
 */
export async function importarListaManualEnPartido(params: {
  partidoId: string;
  texto: string;
  anotadoPor?: string;
}): Promise<{ cargados: number; partido: PartidoDetalleDTO }> {
  const parsed = parsearListaNumeradaGrupo(params.texto);
  const items: Array<{ nombre: string; senado: boolean }> =
    parsed.ocupados.length > 0
      ? parsed.ocupados.map((o) => ({ nombre: o.nombre, senado: o.senado }))
      : params.texto
          .split(/\r?\n/)
          .map((l) => {
            const cleanLine = l
              .replace(/[\uFE0F\u20E3]/g, '. ')
              .replace(/^\s*\d{1,2}(?:\s*[\.\-\)\:]+\s*|\s+)/, '')
              .trim();
            const nombre = limpiarNombreSlot(cleanLine);
            return nombre
              ? { nombre, senado: tieneMarcaPagoEnLinea(cleanLine) }
              : null;
          })
          .filter((n): n is { nombre: string; senado: boolean } =>
            Boolean(n && n.nombre.length >= 2)
          );

  const [partidoInicial, activeGroupId] = await Promise.all([
    obtenerPartidoDetalle(params.partidoId),
    getActiveGroupJid(),
  ]);

  if (items.length > partidoInicial.cupos && items.length <= 30) {
    await prisma.partido.update({
      where: { id: params.partidoId },
      data: { cupos: items.length, estado: 'completo' },
    });
  }

  const { jugadorIdsEnPartido, phonesEnPartido, lidsEnPartido } =
    buildPartidoTrackerSets(partidoInicial);

  const existentesNoMatcheados = partidoInicial.inscripciones.map((insc) => ({
    insc,
    norm: normalizarNombreComparacion(insc.jugador.nombre),
    matched: false,
  }));

  const porAnotar: Array<{ nombre: string; senado: boolean }> = [];
  for (const item of items) {
    const norm = normalizarNombreComparacion(item.nombre);
    const yaExiste = existentesNoMatcheados.find((e) => !e.matched && e.norm === norm);
    if (yaExiste) {
      yaExiste.matched = true;
      if (item.senado && yaExiste.insc.estado_pago !== 'pagado') {
        await revisarPagoInscripcion(
          yaExiste.insc.id,
          { accion: 'aprobar' },
          { silentPlayerNotify: true }
        );
      }
    } else {
      porAnotar.push(item);
    }
  }

  let cargados = 0;
  for (const item of porAnotar) {
    const { resultado } = await inscribirTerceroConResolucion({
      partidoId: params.partidoId,
      nombre: item.nombre,
      anotadoPor: params.anotadoPor ?? 'Mi Potrero',
      activeGroupId: env.GRUPO_PERMITIDO_JID ?? activeGroupId,
      jugadorIdsEnPartido,
      phonesEnPartido,
      lidsEnPartido,
    });
    if (item.senado && resultado.inscripcion.estado_pago !== 'pagado') {
      await revisarPagoInscripcion(
        resultado.inscripcion.id,
        { accion: 'aprobar' },
        { silentPlayerNotify: true }
      );
    }
    cargados++;
  }

  const partido = await obtenerPartidoDetalle(params.partidoId);
  return { cargados, partido };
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

  if (
    params.msg.key.fromMe &&
    parsed.ocupados.length > partido.cupos &&
    parsed.ocupados.length <= 30
  ) {
    await prisma.partido.update({
      where: { id: partido.id },
      data: { cupos: parsed.ocupados.length, estado: 'completo' },
    });
    partido.cupos = parsed.ocupados.length;
  }

  // Emparejar 1 a 1 los nombres de la lista pegada contra los ya inscriptos en la DB
  const existentesNoMatcheados = partido.inscripciones.map((insc) => ({
    insc,
    norm: normalizarNombreComparacion(insc.jugador.nombre),
    matched: false,
  }));

  const nuevosEnLista: Array<{
    slot: number;
    nombre: string;
    norm: string;
    senado: boolean;
  }> = [];
  let confirmadosDesdeLista = 0;

  for (const item of parsed.ocupados) {
    const found = existentesNoMatcheados.find(
      (e) => !e.matched && e.norm === item.norm
    );
    if (found) {
      found.matched = true;
      if (
        params.msg.key.fromMe &&
        item.senado &&
        found.insc.estado_pago !== 'pagado'
      ) {
        await revisarPagoInscripcion(
          found.insc.id,
          { accion: 'aprobar' },
          { silentPlayerNotify: true }
        );
        confirmadosDesdeLista++;
      }
    } else {
      nuevosEnLista.push(item);
    }
  }

  const faltantesEnLista = existentesNoMatcheados
    .filter((e) => !e.matched)
    .map((e) => e.insc);

  // Si la lista pegada no trajo altas ni bajas nuevas (más allá de tildes ✅), salir silencioso
  if (nuevosEnLista.length === 0 && faltantesEnLista.length === 0) {
    if (confirmadosDesdeLista > 0) {
      try {
        await params.sock.sendMessage(params.remoteJid, {
          react: { text: '✅', key: params.msg.key },
        });
      } catch {
        // Ignorar
      }
    }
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

  const anfitrionLabel = params.msg.key.fromMe
    ? 'Mi Potrero'
    : jugadorRemitente?.nombre ||
      params.pushName?.trim() ||
      params.telefonoRemitente ||
      'Jugador del grupo';

  const activeGroupId =
    env.GRUPO_PERMITIDO_JID ?? (await getActiveGroupJid()) ?? params.remoteJid;

  const { jugadorIdsEnPartido, phonesEnPartido, lidsEnPartido } =
    buildPartidoTrackerSets(partido);

  let remitenteAsignado = Boolean(inscripcionRemitente);
  const nombresParaRemitente: string[] = [];
  let primeraPosicionRemitente = 1;
  const nombresCargados: string[] = [];

  for (const nuevo of nuevosEnLista) {
    // 1. ¿El remitente aún no estaba anotado y se acaba de anotar él mismo?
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
        anotadoPor: null, // se anotó él mismo
      });
      jugadorIdsEnPartido.add(res.inscripcion.jugador_id);
      if (params.telefonoRemitente) {
        phonesEnPartido.add(normalizarTelefono(params.telefonoRemitente));
      }
      if (params.whatsappLidRemitente) {
        const lidNorm = normalizarLid(params.whatsappLidRemitente);
        if (lidNorm) lidsEnPartido.add(lidNorm);
      }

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

    // 2. Tercero / amigo / integrante de la lista con atribución de quién lo anotó
    const { resultado, dmEnviadoAlJugador } = await inscribirTerceroConResolucion({
      partidoId: partido.id,
      nombre: nuevo.nombre,
      anotadoPor: anfitrionLabel,
      activeGroupId,
      jugadorIdsEnPartido,
      phonesEnPartido,
      lidsEnPartido,
      sendTrackedMessage: params.sendTrackedMessage,
    });

    if (
      params.msg.key.fromMe &&
      nuevo.senado &&
      resultado.inscripcion.estado_pago !== 'pagado'
    ) {
      await revisarPagoInscripcion(
        resultado.inscripcion.id,
        { accion: 'aprobar' },
        { silentPlayerNotify: true }
      );
    }

    nombresCargados.push(
      `*${resultado.inscripcion.jugador.nombre}* (#${resultado.posicion}/${resultado.cuposTotales})`
    );

    // Si es acompañante que todavía no recibió DM propio, consolidar la seña con el remitente
    if (!params.msg.key.fromMe && !dmEnviadoAlJugador) {
      if (nombresParaRemitente.length === 0) {
        primeraPosicionRemitente = resultado.posicion;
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
