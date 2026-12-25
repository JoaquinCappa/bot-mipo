import type { Prisma } from '@prisma/client';
import type { InscripcionDTO, PartidoDetalleDTO, ReviewPagoInput } from '@mi-potrero/shared';
import { env } from '../../config/env.js';
import { prisma } from '../../db/prisma.js';
import { guardarComprobante } from '../../storage/comprobantes.storage.js';
import { DomainError } from '../../utils/errors.js';
import {
  esTelefonoPlaceholder,
  formatearFechaHoraAR,
  formatearMonedaARS,
  normalizarClaveTelefono,
  normalizarLid,
} from '../../utils/phone.js';
import {
  buscarJugadorPorIdentidad,
  findOrCreateJugador,
} from '../jugadores/jugadores.service.js';
import {
  notifyAdminWhatsApp,
  notifyPlayerWhatsApp,
} from '../notifications/whatsapp.notifier.js';
import {
  obtenerPartidoDetalle,
  toInscripcionDTO,
} from '../partidos/partidos.service.js';

export interface ResultadoInscripcion {
  inscripcion: InscripcionDTO;
  partido: PartidoDetalleDTO;
  posicion: number;
  cuposTotales: number;
  yaEstabaInscripto: boolean;
  reclamadoExistente?: boolean;
  jugadorNuevo: boolean;
}

function normNombreClaim(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const GENERIC_CLAIM_NAMES = new Set([
  'jugador',
  'crack',
  'admin',
  'mi potrero',
  'yo',
]);

/**
 * Si ya existe una inscripción cargada desde la lista del grupo con teléfono temporal ("invitado_...")
 * cuyo nombre coincide con alguno de `nombresCandidatos`, vincula el WhatsApp real del remitente a ese cupo
 * en lugar de crear un cupo duplicado ni chocar contra cupos agotados.
 */
async function reclamarInvitadoEnPartidoTx(
  tx: Prisma.TransactionClient,
  params: {
    partidoId: string;
    cuposTotales: number;
    telefono?: string | null;
    whatsappLid?: string | null;
    nombresCandidatos?: Array<string | null | undefined>;
  }
): Promise<{
  inscripcion: InscripcionDTO;
  posicion: number;
  cuposTotales: number;
} | null> {
  const cleanPhone = params.telefono ? normalizarClaveTelefono(params.telefono) : '';
  const cleanLid = normalizarLid(params.whatsappLid);
  const tieneIdentidadReal =
    Boolean(cleanLid) || (Boolean(cleanPhone) && !esTelefonoPlaceholder(cleanPhone));

  if (!tieneIdentidadReal) return null;

  const candidatosNorm = Array.from(
    new Set(
      (params.nombresCandidatos ?? [])
        .map((n) => (n ? normNombreClaim(n) : ''))
        .filter((n) => n.length >= 2 && !GENERIC_CLAIM_NAMES.has(n))
    )
  );
  if (candidatosNorm.length === 0) return null;

  const activas = await tx.inscripcion.findMany({
    where: { partido_id: params.partidoId, activa: true },
    orderBy: { created_at: 'asc' },
    include: { jugador: true },
  });

  // Si ya está inscripto con su identidad real, no reclamar otro cupo
  const yaVinculado = activas.find(
    (i) =>
      (!esTelefonoPlaceholder(i.jugador.telefono) &&
        cleanPhone &&
        i.jugador.telefono === cleanPhone) ||
      (cleanLid && i.jugador.whatsapp_lid === cleanLid)
  );
  if (yaVinculado) return null;

  const invitados = activas.filter((i) =>
    i.jugador.telefono.startsWith('invitado_')
  );
  if (invitados.length === 0) return null;

  let targetIdx = -1;
  for (const cand of candidatosNorm) {
    const firstWord = cand.split(' ')[0] ?? cand;
    // 1. Coincidencia exacta de nombre
    const exact = invitados.filter((i) => normNombreClaim(i.jugador.nombre) === cand);
    if (exact.length >= 1) {
      targetIdx = activas.findIndex((a) => a.id === exact[0]!.id);
      break;
    }
    // 2. Coincidencia única por primer nombre (ej. pushName "Alejo Gonzalez" vs lista "Alejo", o "Alejo" vs "Alejo G")
    if (firstWord.length >= 3) {
      const byFirst = invitados.filter((i) => {
        const jNorm = normNombreClaim(i.jugador.nombre);
        const jFirst = jNorm.split(' ')[0] ?? jNorm;
        return jNorm === firstWord || jFirst === cand || jFirst === firstWord;
      });
      if (byFirst.length === 1) {
        targetIdx = activas.findIndex((a) => a.id === byFirst[0]!.id);
        break;
      }
    }
  }

  if (targetIdx === -1) return null;
  const target = activas[targetIdx]!;

  // Ver si ya existía otro Jugador en CRM con este teléfono/LID
  const jugadorRealExistente = await buscarJugadorPorIdentidad(
    { telefono: cleanPhone, whatsappLid: cleanLid },
    tx
  );

  if (jugadorRealExistente && jugadorRealExistente.id !== target.jugador_id) {
    const oldPlaceholderId = target.jugador_id;
    const updatedInsc = await tx.inscripcion.update({
      where: { id: target.id },
      data: { jugador_id: jugadorRealExistente.id },
      include: { jugador: true },
    });
    const otrasInscs = await tx.inscripcion.count({
      where: { jugador_id: oldPlaceholderId },
    });
    if (otrasInscs === 0) {
      await tx.jugador.delete({ where: { id: oldPlaceholderId } }).catch(() => {});
    }
    return {
      inscripcion: toInscripcionDTO(updatedInsc),
      posicion: targetIdx + 1,
      cuposTotales: params.cuposTotales,
    };
  }

  const telefonoFinal =
    cleanPhone && !esTelefonoPlaceholder(cleanPhone)
      ? cleanPhone
      : `lid_${(cleanLid ?? '').replace('@lid', '')}`;

  const updatedJugador = await tx.jugador.update({
    where: { id: target.jugador_id },
    data: {
      telefono: telefonoFinal,
      ...(cleanLid ? { whatsapp_lid: cleanLid } : {}),
    },
  });

  return {
    inscripcion: toInscripcionDTO({ ...target, jugador: updatedJugador }),
    posicion: targetIdx + 1,
    cuposTotales: params.cuposTotales,
  };
}

/**
 * Busca y vincula un cupo temporal de lista ("invitado_...") al remitente de WhatsApp
 * cuando coincide su nombre/pushName, devolviendo su inscripción actualizada.
 */
export async function reclamarSlotInvitadoSiCoincide(params: {
  partidoId?: string;
  telefono?: string | null;
  whatsappLid?: string | null;
  nombresCandidatos: Array<string | null | undefined>;
}): Promise<{
  inscripcion: InscripcionDTO;
  partido: PartidoDetalleDTO;
  posicion: number;
} | null> {
  const res = await prisma.$transaction(async (tx) => {
    let targetPartidoId = params.partidoId;
    if (!targetPartidoId) {
      const activo = await tx.partido.findFirst({
        where: { estado: { in: ['abierto', 'completo'] } },
        orderBy: { created_at: 'desc' },
        select: { id: true, cupos: true },
      });
      if (!activo) return null;
      targetPartidoId = activo.id;
    }

    await tx.$queryRaw`SELECT id FROM partidos WHERE id = ${targetPartidoId}::uuid FOR UPDATE`;
    const partido = await tx.partido.findUnique({ where: { id: targetPartidoId } });
    if (!partido || partido.estado === 'finalizado' || partido.estado === 'cancelado') {
      return null;
    }

    const claimed = await reclamarInvitadoEnPartidoTx(tx, {
      partidoId: partido.id,
      cuposTotales: partido.cupos,
      telefono: params.telefono,
      whatsappLid: params.whatsappLid,
      nombresCandidatos: params.nombresCandidatos,
    });
    if (!claimed) return null;

    return {
      partidoId: partido.id,
      posicion: claimed.posicion,
      inscripcionId: claimed.inscripcion.id,
    };
  });

  if (!res) return null;
  const partido = await obtenerPartidoDetalle(res.partidoId);
  const insc = partido.inscripciones.find((i) => i.id === res.inscripcionId);
  if (!insc) return null;
  return { inscripcion: insc, partido, posicion: res.posicion };
}

export async function inscribirJugador(params: {
  partidoId?: string;
  telefono?: string | null;
  whatsappLid?: string | null;
  nombre?: string | null;
  nombreExplicit?: boolean;
  anotadoPor?: string | null;
  claimCandidateNames?: Array<string | null | undefined>;
}): Promise<ResultadoInscripcion> {
  const txResult = await prisma.$transaction(async (tx) => {
    let targetPartidoId = params.partidoId;

    if (!targetPartidoId) {
      const activo = await tx.partido.findFirst({
        where: { estado: { in: ['abierto', 'completo'] } },
        orderBy: { created_at: 'desc' },
        select: { id: true },
      });

      if (!activo) {
        throw new DomainError(
          'No hay ningún partido abierto en este momento.',
          'NO_ACTIVE_MATCH',
          404
        );
      }
      targetPartidoId = activo.id;
    }

    // Bloqueo pesimista sobre la fila del partido para evitar sobrecupo en ráfagas de !voy
    await tx.$queryRaw`SELECT id FROM partidos WHERE id = ${targetPartidoId}::uuid FOR UPDATE`;

    const partido = await tx.partido.findUnique({
      where: { id: targetPartidoId },
    });

    if (!partido) {
      throw new DomainError('Partido no encontrado.', 'NOT_FOUND', 404);
    }

    if (partido.estado === 'finalizado' || partido.estado === 'cancelado') {
      throw new DomainError(
        `El partido ya se encuentra ${partido.estado}.`,
        'MATCH_CLOSED',
        409
      );
    }

    // Antes de crear un jugador nuevo o rechazar por cupo lleno, ver si ya estaba cargado en la lista como "invitado_..."
    const candidateClaims = [
      ...(params.claimCandidateNames ?? []),
      params.nombre,
    ];
    const claimed = await reclamarInvitadoEnPartidoTx(tx, {
      partidoId: partido.id,
      cuposTotales: partido.cupos,
      telefono: params.telefono,
      whatsappLid: params.whatsappLid,
      nombresCandidatos: candidateClaims,
    });
    if (claimed) {
      return {
        inscripcion: claimed.inscripcion,
        partidoId: partido.id,
        posicion: claimed.posicion,
        cuposTotales: claimed.cuposTotales,
        yaEstabaInscripto: true,
        reclamadoExistente: true,
        jugadorNuevo: false,
      };
    }

    const { jugador, creado: jugadorNuevo } = await findOrCreateJugador(
      {
        telefono: params.telefono,
        whatsappLid: params.whatsappLid,
        nombre: params.nombre,
        nombreExplicit: params.nombreExplicit,
        formatoDefault: partido.formato,
      },
      tx
    );

    if (jugador.etiqueta === 'lista_negra') {
      throw new DomainError(
        'Tu usuario tiene restricciones para inscribirse automáticamente. Consultá con el administrador.',
        'PLAYER_BLOCKED',
        403
      );
    }

    const inscripcionesActivas = await tx.inscripcion.findMany({
      where: { partido_id: partido.id, activa: true },
      orderBy: { created_at: 'asc' },
      include: { jugador: true },
    });

    const idxExistente = inscripcionesActivas.findIndex(
      (i) => i.jugador_id === jugador.id
    );

    if (idxExistente !== -1) {
      const yaActiva = inscripcionesActivas[idxExistente]!;
      return {
        inscripcion: toInscripcionDTO(yaActiva),
        partidoId: partido.id,
        posicion: idxExistente + 1,
        cuposTotales: partido.cupos,
        yaEstabaInscripto: true,
        jugadorNuevo: false,
      };
    }

    if (inscripcionesActivas.length >= partido.cupos) {
      if (partido.estado !== 'completo') {
        await tx.partido.update({
          where: { id: partido.id },
          data: { estado: 'completo' },
        });
      }
      throw new DomainError(
        `¡Cupos completos (${partido.cupos}/${partido.cupos})! Estate atento al grupo por si alguien tira !baja.`,
        'CUPOS_AGOTADOS',
        409
      );
    }

    // Revisar si tuvo una inscripción previa dada de baja en este mismo partido
    const previa = await tx.inscripcion.findUnique({
      where: {
        partido_id_jugador_id: {
          partido_id: partido.id,
          jugador_id: jugador.id,
        },
      },
    });

    const estadoPagoInicial =
      previa?.estado_pago === 'pagado' ? 'pagado' : 'pendiente';

    const anotadoPorClean = params.anotadoPor?.trim() || null;

    const guardada = await tx.inscripcion.upsert({
      where: {
        partido_id_jugador_id: {
          partido_id: partido.id,
          jugador_id: jugador.id,
        },
      },
      create: {
        partido_id: partido.id,
        jugador_id: jugador.id,
        estado_pago: 'pendiente',
        anotado_por: anotadoPorClean,
        activa: true,
      },
      update: {
        activa: true,
        baja_at: null,
        fue_baja_tardia: false,
        estado_pago: estadoPagoInicial,
        anotado_por: anotadoPorClean,
      },
      include: { jugador: true },
    });

    const nuevaCantidad = inscripcionesActivas.length + 1;
    if (nuevaCantidad >= partido.cupos && partido.estado !== 'completo') {
      await tx.partido.update({
        where: { id: partido.id },
        data: { estado: 'completo' },
      });
    }

    return {
      inscripcion: toInscripcionDTO(guardada),
      partidoId: partido.id,
      posicion: nuevaCantidad,
      cuposTotales: partido.cupos,
      yaEstabaInscripto: false,
      jugadorNuevo,
    };
  });

  const partidoDetalle = await obtenerPartidoDetalle(txResult.partidoId);

  return {
    inscripcion: txResult.inscripcion,
    partido: partidoDetalle,
    posicion: txResult.posicion,
    cuposTotales: txResult.cuposTotales,
    yaEstabaInscripto: txResult.yaEstabaInscripto,
    jugadorNuevo: txResult.jugadorNuevo,
  };
}

export interface ResultadoBaja {
  inscripcion: InscripcionDTO;
  partido: PartidoDetalleDTO;
  esBajaTardia: boolean;
  horasRestantes: number;
  teniaPagoAprobado: boolean;
}

export async function darDeBajaInscripcion(params: {
  inscripcionId?: string;
  telefono?: string | null;
  whatsappLid?: string | null;
  forzarSinPenalidad?: boolean;
}): Promise<ResultadoBaja> {
  const resultado = await prisma.$transaction(async (tx) => {
    let inscripcionTarget = null;

    if (params.inscripcionId) {
      inscripcionTarget = await tx.inscripcion.findUnique({
        where: { id: params.inscripcionId },
        include: { partido: true, jugador: true },
      });
    } else {
      const jugador = await buscarJugadorPorIdentidad(
        { telefono: params.telefono, whatsappLid: params.whatsappLid },
        tx
      );

      if (!jugador) {
        throw new DomainError(
          'No figurás anotado en el próximo partido.',
          'NOT_ENROLLED',
          404
        );
      }

      const partidoActivo = await tx.partido.findFirst({
        where: { estado: { in: ['abierto', 'completo'] } },
        orderBy: { created_at: 'desc' },
      });

      if (!partidoActivo) {
        throw new DomainError(
          'No hay ningún partido abierto actualmente.',
          'NO_ACTIVE_MATCH',
          404
        );
      }

      inscripcionTarget = await tx.inscripcion.findUnique({
        where: {
          partido_id_jugador_id: {
            partido_id: partidoActivo.id,
            jugador_id: jugador.id,
          },
        },
        include: { partido: true, jugador: true },
      });
    }

    if (!inscripcionTarget || !inscripcionTarget.activa) {
      throw new DomainError(
        'No tenés una inscripción activa en el partido.',
        'NOT_ENROLLED',
        404
      );
    }

    const { partido, jugador } = inscripcionTarget;

    await tx.$queryRaw`SELECT id FROM partidos WHERE id = ${partido.id}::uuid FOR UPDATE`;

    if (partido.estado === 'finalizado' || partido.estado === 'cancelado') {
      throw new DomainError(
        'No se puede procesar la baja porque el partido ya cerró.',
        'MATCH_CLOSED',
        409
      );
    }

    const ahora = new Date();
    const horasRestantes =
      (partido.fecha_hora.getTime() - ahora.getTime()) / (1000 * 60 * 60);
    const esBajaTardia =
      !params.forzarSinPenalidad && horasRestantes < env.HORAS_LIMITE_BAJA;

    const teniaPagoAprobado = inscripcionTarget.estado_pago === 'pagado';

    if (esBajaTardia) {
      const nuevasBajasTardias = jugador.bajas_tardias + 1;
      const nuevaEtiqueta =
        jugador.etiqueta !== 'lista_negra' && nuevasBajasTardias >= 2
          ? 'advertido'
          : jugador.etiqueta;

      await tx.jugador.update({
        where: { id: jugador.id },
        data: {
          bajas_tardias: { increment: 1 },
          etiqueta: nuevaEtiqueta,
        },
      });
    }

    const inscripcionActualizada = await tx.inscripcion.update({
      where: { id: inscripcionTarget.id },
      data: {
        activa: false,
        baja_at: ahora,
        fue_baja_tardia: esBajaTardia,
      },
      include: { jugador: true },
    });

    const restantesActivas = await tx.inscripcion.count({
      where: { partido_id: partido.id, activa: true },
    });

    if (partido.estado === 'completo' && restantesActivas < partido.cupos) {
      await tx.partido.update({
        where: { id: partido.id },
        data: { estado: 'abierto' },
      });
    }

    return {
      inscripcion: toInscripcionDTO(inscripcionActualizada),
      partidoId: partido.id,
      partidoCancha: partido.cancha,
      partidoFecha: partido.fecha_hora,
      esBajaTardia,
      horasRestantes,
      teniaPagoAprobado,
    };
  });

  if (resultado.teniaPagoAprobado) {
    await notifyAdminWhatsApp(
      `⚠️ *Alerta Mi Potrero*: *${resultado.inscripcion.jugador.nombre}* (${resultado.inscripcion.jugador.telefono}) se dio de baja de *${resultado.partidoCancha}* (${formatearFechaHoraAR(resultado.partidoFecha)}) teniendo el pago *APROBADO*.`
    );
  }

  const partidoDetalle = await obtenerPartidoDetalle(resultado.partidoId);

  return {
    inscripcion: resultado.inscripcion,
    partido: partidoDetalle,
    esBajaTardia: resultado.esBajaTardia,
    horasRestantes: resultado.horasRestantes,
    teniaPagoAprobado: resultado.teniaPagoAprobado,
  };
}

export async function registrarComprobanteDesdeChatPrivado(params: {
  telefono?: string | null;
  whatsappLid?: string | null;
  buffer: Buffer;
  mimeType: string;
  originalName?: string | null;
}): Promise<
  | { matched: false; reason: 'no_player' | 'no_pending_inscription' | 'already_paid' }
  | { matched: true; inscripcion: InscripcionDTO; partidoCancha: string; partidoFecha: Date }
> {
  const jugador = await buscarJugadorPorIdentidad({
    telefono: params.telefono,
    whatsappLid: params.whatsappLid,
  });

  if (!jugador) {
    return { matched: false, reason: 'no_player' };
  }

  const inscripcionesActivas = await prisma.inscripcion.findMany({
    where: {
      jugador_id: jugador.id,
      activa: true,
      partido: {
        estado: { in: ['abierto', 'completo'] },
      },
    },
    include: {
      partido: true,
      jugador: true,
    },
    orderBy: {
      partido: { fecha_hora: 'asc' },
    },
  });

  if (inscripcionesActivas.length === 0) {
    return { matched: false, reason: 'no_pending_inscription' };
  }

  const candidata = inscripcionesActivas.find((i) => i.estado_pago !== 'pagado');
  if (!candidata) {
    return { matched: false, reason: 'already_paid' };
  }

  const comprobanteUrl = await guardarComprobante({
    partidoId: candidata.partido_id,
    inscripcionId: candidata.id,
    buffer: params.buffer,
    mimeType: params.mimeType,
    originalName: params.originalName,
  });

  const actualizada = await prisma.inscripcion.update({
    where: { id: candidata.id },
    data: {
      estado_pago: 'por_revisar',
      comprobante_url: comprobanteUrl,
    },
    include: { jugador: true },
  });

  return {
    matched: true,
    inscripcion: toInscripcionDTO(actualizada),
    partidoCancha: candidata.partido.cancha,
    partidoFecha: candidata.partido.fecha_hora,
  };
}

export async function revisarPagoInscripcion(
  inscripcionId: string,
  input: ReviewPagoInput,
  options?: { silentPlayerNotify?: boolean }
): Promise<InscripcionDTO> {
  const existente = await prisma.inscripcion.findUnique({
    where: { id: inscripcionId },
    include: { jugador: true, partido: true },
  });

  if (!existente) {
    throw new DomainError('Inscripción no encontrada', 'NOT_FOUND', 404);
  }

  const nuevoEstado = input.accion === 'aprobar' ? 'pagado' : 'pendiente';

  const actualizada = await prisma.inscripcion.update({
    where: { id: inscripcionId },
    data: {
      estado_pago: nuevoEstado,
    },
    include: { jugador: true },
  });

  const fechaTexto = formatearFechaHoraAR(existente.partido.fecha_hora);
  const senaTexto = formatearMonedaARS(env.MONTO_SENA);
  const restoCancha = Math.max(0, Number(existente.partido.precio_jugador) - env.MONTO_SENA);
  const restoTexto = formatearMonedaARS(restoCancha);

  if (input.accion === 'aprobar' && !options?.silentPlayerNotify) {
    await notifyPlayerWhatsApp({
      telefono: existente.jugador.telefono,
      whatsappLid: existente.jugador.whatsapp_lid,
      message: [
        `✅ *¡Seña aprobada (${senaTexto})!*`,
        `Tu lugar para *${existente.partido.cancha}* el *${fechaTexto}* ya quedó *100% CONFIRMADO* ⚽.`,
        restoCancha > 0
          ? `💵 _Recordá que en la cancha solo abonás el saldo restante de ${restoTexto}._`
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
  } else if (input.accion === 'rechazar' && !options?.silentPlayerNotify) {
    const motivoStr = input.motivo ? `\n📌 *Motivo:* _${input.motivo}_` : '';
    await notifyPlayerWhatsApp({
      telefono: existente.jugador.telefono,
      whatsappLid: existente.jugador.whatsapp_lid,
      message: [
        `⚠️ *No pudimos validar tu comprobante* para *${existente.partido.cancha}* (${fechaTexto}).${motivoStr}`,
        `Tu lugar volvió a estado *pendiente de seña*. Por favor reenviame por este chat una imagen o PDF legible de la transferencia de *${senaTexto}* al alias *${env.ALIAS_PAGO}*.`,
      ].join('\n'),
    });
  }

  return toInscripcionDTO(actualizada);
}
