import type { Inscripcion, Jugador, Partido } from '@prisma/client';
import type {
  CreatePartidoInput,
  InscripcionDTO,
  PartidoDTO,
  PartidoDetalleDTO,
  PartidoMetricasDTO,
  UpdatePartidoInput,
} from '@mi-potrero/shared';
import { prisma } from '../../db/prisma.js';
import { env } from '../../config/env.js';
import { isPlayerInGroup } from '../../bot/lid-resolver.js';
import {
  getActiveGroupJid,
  getCachedActiveGroupJid,
} from '../../bot/postgres-auth-state.js';
import { DomainError } from '../../utils/errors.js';
import { toJugadorDTO } from '../jugadores/jugadores.service.js';

type InscripcionConJugador = Inscripcion & { jugador: Jugador };
type PartidoConInscripciones = Partido & { inscripciones: InscripcionConJugador[] };

export function toInscripcionDTO(
  row: InscripcionConJugador,
  activeGroupJid?: string | null
): InscripcionDTO {
  const groupId =
    activeGroupJid ?? env.GRUPO_PERMITIDO_JID ?? getCachedActiveGroupJid();
  return {
    id: row.id,
    partido_id: row.partido_id,
    jugador_id: row.jugador_id,
    estado_pago: row.estado_pago,
    comprobante_url: row.comprobante_url,
    anotado_por: row.anotado_por ?? null,
    en_grupo: isPlayerInGroup({
      groupId,
      telefono: row.jugador.telefono,
      whatsappLid: row.jugador.whatsapp_lid,
      nombre: row.jugador.nombre,
    }),
    activa: row.activa,
    baja_at: row.baja_at ? row.baja_at.toISOString() : null,
    fue_baja_tardia: row.fue_baja_tardia,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    jugador: toJugadorDTO(row.jugador),
  };
}

export function calcularMetricasPartido(
  partido: Partido,
  inscripciones: Inscripcion[]
): PartidoMetricasDTO {
  const activas = inscripciones.filter((i) => i.activa);
  const bajas = inscripciones.filter((i) => !i.activa);

  const cuposOcupados = activas.length;
  const cuposTotales = partido.cupos;
  const ocupacionPorcentaje =
    cuposTotales > 0 ? Math.round((cuposOcupados / cuposTotales) * 100) : 0;

  const pagadosCount = activas.filter((i) => i.estado_pago === 'pagado').length;
  const porRevisarCount = activas.filter((i) => i.estado_pago === 'por_revisar').length;
  const pendientesCount = activas.filter((i) => i.estado_pago === 'pendiente').length;
  const bajasPagadasCount = bajas.filter((i) => i.estado_pago === 'pagado').length;

  const precioJugador = Number(partido.precio_jugador);
  const costoTurno = Number(partido.costo_turno);

  const cobradoConfirmado = pagadosCount * precioJugador;
  const recaudacionEsperada = cuposOcupados * precioJugador;
  const gananciaNeta = cobradoConfirmado - costoTurno;
  const gananciaProyectada = cuposTotales * precioJugador - costoTurno;

  return {
    cupos_ocupados: cuposOcupados,
    cupos_totales: cuposTotales,
    ocupacion_porcentaje: ocupacionPorcentaje,
    pagados_count: pagadosCount,
    por_revisar_count: porRevisarCount,
    pendientes_count: pendientesCount,
    bajas_pagadas_count: bajasPagadasCount,
    cobrado_confirmado: cobradoConfirmado,
    recaudacion_esperada: recaudacionEsperada,
    costo_turno: costoTurno,
    ganancia_neta: gananciaNeta,
    ganancia_proyectada: gananciaProyectada,
  };
}

export function toPartidoDTO(partido: Partido, inscripciones: Inscripcion[]): PartidoDTO {
  return {
    id: partido.id,
    fecha_hora: partido.fecha_hora.toISOString(),
    cancha: partido.cancha,
    formato: partido.formato,
    cupos: partido.cupos,
    costo_turno: Number(partido.costo_turno),
    precio_jugador: Number(partido.precio_jugador),
    estado: partido.estado,
    created_at: partido.created_at.toISOString(),
    updated_at: partido.updated_at.toISOString(),
    metricas: calcularMetricasPartido(partido, inscripciones),
  };
}

export function toPartidoDetalleDTO(
  row: PartidoConInscripciones,
  activeGroupJid?: string | null
): PartidoDetalleDTO {
  const activas = row.inscripciones
    .filter((i) => i.activa)
    .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
    .map((r) => toInscripcionDTO(r, activeGroupJid));

  const bajas = row.inscripciones
    .filter((i) => !i.activa)
    .sort((a, b) => (b.baja_at?.getTime() ?? 0) - (a.baja_at?.getTime() ?? 0))
    .map((r) => toInscripcionDTO(r, activeGroupJid));

  return {
    ...toPartidoDTO(row, row.inscripciones),
    inscripciones: activas,
    bajas,
  };
}

export async function listarPartidos(): Promise<PartidoDTO[]> {
  const rows = await prisma.partido.findMany({
    include: { inscripciones: true },
    orderBy: [{ fecha_hora: 'desc' }],
  });

  return rows.map((r) => toPartidoDTO(r, r.inscripciones));
}

export async function obtenerPartidoDetalle(id: string): Promise<PartidoDetalleDTO> {
  const [row, activeGroup] = await Promise.all([
    prisma.partido.findUnique({
      where: { id },
      include: {
        inscripciones: {
          include: { jugador: true },
        },
      },
    }),
    getActiveGroupJid(),
  ]);

  if (!row) {
    throw new DomainError('Partido no encontrado', 'NOT_FOUND', 404);
  }

  return toPartidoDetalleDTO(row, env.GRUPO_PERMITIDO_JID ?? activeGroup);
}

export async function obtenerPartidoActivoDetalle(): Promise<PartidoDetalleDTO | null> {
  const [row, activeGroup] = await Promise.all([
    prisma.partido.findFirst({
      where: {
        estado: { in: ['abierto', 'completo'] },
      },
      orderBy: { created_at: 'desc' },
      include: {
        inscripciones: {
          include: { jugador: true },
        },
      },
    }),
    getActiveGroupJid(),
  ]);

  return row
    ? toPartidoDetalleDTO(row, env.GRUPO_PERMITIDO_JID ?? activeGroup)
    : null;
}

export async function crearPartido(input: CreatePartidoInput): Promise<PartidoDetalleDTO> {
  const fecha = new Date(input.fecha_hora);
  if (Number.isNaN(fecha.getTime())) {
    throw new DomainError('Fecha y hora del partido inválida', 'INVALID_DATE', 400);
  }

  const creado = await prisma.partido.create({
    data: {
      fecha_hora: fecha,
      cancha: input.cancha,
      formato: input.formato,
      cupos: input.cupos,
      costo_turno: input.costo_turno,
      precio_jugador: input.precio_jugador,
      estado: 'abierto',
    },
    include: {
      inscripciones: {
        include: { jugador: true },
      },
    },
  });

  return toPartidoDetalleDTO(creado);
}

export async function actualizarPartido(
  id: string,
  input: UpdatePartidoInput
): Promise<PartidoDetalleDTO> {
  const existente = await prisma.partido.findUnique({
    where: { id },
    include: { inscripciones: true },
  });

  if (!existente) {
    throw new DomainError('Partido no encontrado', 'NOT_FOUND', 404);
  }

  let fechaHora: Date | undefined;
  if (input.fecha_hora !== undefined) {
    fechaHora = new Date(input.fecha_hora);
    if (Number.isNaN(fechaHora.getTime())) {
      throw new DomainError('Fecha y hora inválida', 'INVALID_DATE', 400);
    }
  }

  const nuevosCupos = input.cupos ?? existente.cupos;
  const cuposActivos = existente.inscripciones.filter((i) => i.activa).length;

  let nuevoEstado = input.estado ?? existente.estado;
  if (input.estado === undefined && ['abierto', 'completo'].includes(existente.estado)) {
    nuevoEstado = cuposActivos >= nuevosCupos ? 'completo' : 'abierto';
  }

  const actualizado = await prisma.partido.update({
    where: { id },
    data: {
      ...(fechaHora !== undefined ? { fecha_hora: fechaHora } : {}),
      ...(input.cancha !== undefined ? { cancha: input.cancha } : {}),
      ...(input.formato !== undefined ? { formato: input.formato } : {}),
      ...(input.cupos !== undefined ? { cupos: input.cupos } : {}),
      ...(input.costo_turno !== undefined ? { costo_turno: input.costo_turno } : {}),
      ...(input.precio_jugador !== undefined ? { precio_jugador: input.precio_jugador } : {}),
      estado: nuevoEstado,
    },
    include: {
      inscripciones: {
        include: { jugador: true },
      },
    },
  });

  return toPartidoDetalleDTO(actualizado);
}

export async function finalizarPartido(id: string): Promise<PartidoDetalleDTO> {
  return prisma.$transaction(async (tx) => {
    const partido = await tx.partido.findUnique({
      where: { id },
      include: {
        inscripciones: {
          include: { jugador: true },
        },
      },
    });

    if (!partido) {
      throw new DomainError('Partido no encontrado', 'NOT_FOUND', 404);
    }

    if (partido.estado === 'finalizado') {
      throw new DomainError('El partido ya fue finalizado previamente', 'ALREADY_FINISHED', 409);
    }

    const activas = partido.inscripciones.filter((i) => i.activa);

    for (const insc of activas) {
      const nuevasAsistencias = insc.jugador.asistencias + 1;
      const promoverCumplidor =
        insc.jugador.etiqueta === 'nuevo' &&
        nuevasAsistencias >= 3 &&
        insc.jugador.bajas_tardias === 0;

      await tx.jugador.update({
        where: { id: insc.jugador_id },
        data: {
          asistencias: { increment: 1 },
          ...(promoverCumplidor ? { etiqueta: 'cumplidor' } : {}),
        },
      });
    }

    const actualizado = await tx.partido.update({
      where: { id },
      data: { estado: 'finalizado' },
      include: {
        inscripciones: {
          include: { jugador: true },
        },
      },
    });

    return toPartidoDetalleDTO(actualizado);
  });
}
