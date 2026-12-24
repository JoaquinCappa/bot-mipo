import type { InscripcionDTO, PartidoDetalleDTO, ReviewPagoInput } from '@mi-potrero/shared';
import { env } from '../../config/env.js';
import { prisma } from '../../db/prisma.js';
import { guardarComprobante } from '../../storage/comprobantes.storage.js';
import { DomainError } from '../../utils/errors.js';
import { formatearFechaHoraAR, formatearMonedaARS } from '../../utils/phone.js';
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
  jugadorNuevo: boolean;
}

export async function inscribirJugador(params: {
  partidoId?: string;
  telefono?: string | null;
  whatsappLid?: string | null;
  nombre?: string | null;
  nombreExplicit?: boolean;
  anotadoPor?: string | null;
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
  input: ReviewPagoInput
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

  if (input.accion === 'aprobar') {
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
  } else {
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
