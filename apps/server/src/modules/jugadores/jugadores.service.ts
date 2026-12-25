import type { Jugador, Prisma, PrismaClient } from '@prisma/client';
import {
  calcularConfiabilidad,
  type EtiquetaJugador,
  type FormatoJuego,
  type JugadorDTO,
  type UpdateJugadorInput,
} from '@mi-potrero/shared';
import { prisma } from '../../db/prisma.js';
import { DomainError } from '../../utils/errors.js';
import {
  esTelefonoPlaceholder,
  normalizarClaveTelefono,
  normalizarLid,
} from '../../utils/phone.js';

type DbClient = PrismaClient | Prisma.TransactionClient;

export function toJugadorDTO(j: Jugador): JugadorDTO {
  return {
    id: j.id,
    telefono: j.telefono,
    whatsapp_lid: j.whatsapp_lid,
    nombre: j.nombre,
    formato: j.formato,
    asistencias: j.asistencias,
    bajas_tardias: j.bajas_tardias,
    etiqueta: j.etiqueta,
    confiabilidad: calcularConfiabilidad(j.asistencias, j.bajas_tardias),
    created_at: j.created_at.toISOString(),
    updated_at: j.updated_at.toISOString(),
  };
}

export async function listarJugadores(filters?: {
  formato?: FormatoJuego;
  etiqueta?: EtiquetaJugador;
  confiabilidadMin?: number;
  search?: string;
}): Promise<JugadorDTO[]> {
  const where: Prisma.JugadorWhereInput = {};

  if (filters?.formato) {
    where.formato = filters.formato;
  }

  if (filters?.etiqueta) {
    where.etiqueta = filters.etiqueta;
  }

  if (filters?.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { nombre: { contains: q, mode: 'insensitive' } },
      { telefono: { contains: q, mode: 'insensitive' } },
    ];
  }

  const rows = await prisma.jugador.findMany({
    where,
    orderBy: [{ asistencias: 'desc' }, { created_at: 'desc' }],
  });

  let mapped = rows.map(toJugadorDTO);

  if (typeof filters?.confiabilidadMin === 'number' && !Number.isNaN(filters.confiabilidadMin)) {
    mapped = mapped.filter((j) => j.confiabilidad >= filters.confiabilidadMin!);
  }

  return mapped;
}

export async function buscarJugadorPorIdentidad(
  params: { telefono?: string | null; whatsappLid?: string | null },
  db: DbClient = prisma
): Promise<Jugador | null> {
  const cleanPhone = params.telefono ? normalizarClaveTelefono(params.telefono) : '';
  const cleanLid = normalizarLid(params.whatsappLid);

  if (cleanPhone) {
    const byPhone = await db.jugador.findUnique({ where: { telefono: cleanPhone } });
    if (byPhone) {
      if (cleanLid && byPhone.whatsapp_lid !== cleanLid) {
        return db.jugador.update({
          where: { id: byPhone.id },
          data: { whatsapp_lid: cleanLid },
        });
      }
      return byPhone;
    }
  }

  if (cleanLid) {
    const byLid = await db.jugador.findUnique({ where: { whatsapp_lid: cleanLid } });
    if (byLid) {
      if (cleanPhone && !esTelefonoPlaceholder(cleanPhone) && byLid.telefono.startsWith('lid_')) {
        return db.jugador.update({
          where: { id: byLid.id },
          data: { telefono: cleanPhone },
        });
      }
      return byLid;
    }
  }

  return null;
}

export async function findOrCreateJugador(
  params: {
    telefono?: string | null;
    whatsappLid?: string | null;
    nombre?: string | null;
    nombreExplicit?: boolean;
    formatoDefault: FormatoJuego;
  },
  db: DbClient = prisma
): Promise<{ jugador: Jugador; creado: boolean }> {
  const cleanPhone = params.telefono ? normalizarClaveTelefono(params.telefono) : '';
  const cleanLid = normalizarLid(params.whatsappLid);

  if (!cleanPhone && !cleanLid) {
    throw new DomainError(
      'No se pudo identificar el número de teléfono del jugador.',
      'INVALID_PHONE',
      400
    );
  }

  const existente = await buscarJugadorPorIdentidad(
    { telefono: cleanPhone, whatsappLid: cleanLid },
    db
  );

  if (existente) {
    if (params.nombreExplicit && params.nombre?.trim()) {
      const actualizado = await db.jugador.update({
        where: { id: existente.id },
        data: { nombre: params.nombre.trim() },
      });
      return { jugador: actualizado, creado: false };
    }
    return { jugador: existente, creado: false };
  }

  const telefonoFinal =
    cleanPhone || `lid_${(cleanLid ?? '').replace('@lid', '')}`;
  const nombreFinal =
    params.nombre?.trim() || `Jugador ${telefonoFinal.slice(-4)}`;

  const nuevo = await db.jugador.create({
    data: {
      telefono: telefonoFinal,
      whatsapp_lid: cleanLid,
      nombre: nombreFinal,
      formato: params.formatoDefault,
      etiqueta: 'nuevo',
    },
  });

  return { jugador: nuevo, creado: true };
}

export async function actualizarJugador(
  id: string,
  input: UpdateJugadorInput
): Promise<JugadorDTO> {
  const existente = await prisma.jugador.findUnique({ where: { id } });
  if (!existente) {
    throw new DomainError('Jugador no encontrado', 'NOT_FOUND', 404);
  }

  const actualizado = await prisma.jugador.update({
    where: { id },
    data: {
      ...(input.nombre !== undefined ? { nombre: input.nombre } : {}),
      ...(input.formato !== undefined ? { formato: input.formato } : {}),
      ...(input.etiqueta !== undefined ? { etiqueta: input.etiqueta } : {}),
      ...(input.asistencias !== undefined ? { asistencias: input.asistencias } : {}),
      ...(input.bajas_tardias !== undefined ? { bajas_tardias: input.bajas_tardias } : {}),
    },
  });

  return toJugadorDTO(actualizado);
}
