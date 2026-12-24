import { z } from 'zod';
import {
  ESTADO_PAGO,
  ESTADO_PARTIDO,
  ETIQUETA_JUGADOR,
  FORMATO_JUEGO,
  type EstadoPago,
  type EstadoPartido,
  type EtiquetaJugador,
  type FormatoJuego,
} from './enums.js';

export const createPartidoSchema = z.object({
  fecha_hora: z.string().datetime({ offset: true }).or(z.string().min(10)),
  cancha: z.string().trim().min(2, 'Ingresá el nombre de la cancha').max(150),
  formato: z.enum(FORMATO_JUEGO),
  cupos: z.coerce.number().int().min(2).max(30),
  costo_turno: z.coerce.number().min(0),
  precio_jugador: z.coerce.number().min(0),
});

export type CreatePartidoInput = z.infer<typeof createPartidoSchema>;

export const updatePartidoSchema = createPartidoSchema.partial().extend({
  estado: z.enum(ESTADO_PARTIDO).optional(),
});

export type UpdatePartidoInput = z.infer<typeof updatePartidoSchema>;

export const reviewPagoSchema = z.object({
  accion: z.enum(['aprobar', 'rechazar']),
  motivo: z.string().trim().max(250).optional(),
});

export type ReviewPagoInput = z.infer<typeof reviewPagoSchema>;

export const updateJugadorSchema = z.object({
  nombre: z.string().trim().min(1).max(120).optional(),
  formato: z.enum(FORMATO_JUEGO).optional(),
  etiqueta: z.enum(ETIQUETA_JUGADOR).optional(),
  asistencias: z.coerce.number().int().min(0).optional(),
  bajas_tardias: z.coerce.number().int().min(0).optional(),
});

export type UpdateJugadorInput = z.infer<typeof updateJugadorSchema>;

export const inscribirManualSchema = z.object({
  telefono: z.string().trim().min(6).max(30),
  nombre: z.string().trim().min(1).max(120),
});

export type InscribirManualInput = z.infer<typeof inscribirManualSchema>;

export interface JugadorDTO {
  id: string;
  telefono: string;
  whatsapp_lid: string | null;
  nombre: string;
  formato: FormatoJuego;
  asistencias: number;
  bajas_tardias: number;
  etiqueta: EtiquetaJugador;
  confiabilidad: number; // 0 a 100
  created_at: string;
  updated_at: string;
}

export interface InscripcionDTO {
  id: string;
  partido_id: string;
  jugador_id: string;
  estado_pago: EstadoPago;
  comprobante_url: string | null;
  anotado_por: string | null;
  en_grupo: boolean | null;
  activa: boolean;
  baja_at: string | null;
  fue_baja_tardia: boolean;
  created_at: string;
  updated_at: string;
  jugador: JugadorDTO;
}

export interface PartidoMetricasDTO {
  cupos_ocupados: number;
  cupos_totales: number;
  ocupacion_porcentaje: number;
  pagados_count: number;
  por_revisar_count: number;
  pendientes_count: number;
  bajas_pagadas_count: number;
  cobrado_confirmado: number;
  recaudacion_esperada: number;
  costo_turno: number;
  ganancia_neta: number;
  ganancia_proyectada: number;
}

export interface PartidoDTO {
  id: string;
  fecha_hora: string;
  cancha: string;
  formato: FormatoJuego;
  cupos: number;
  costo_turno: number;
  precio_jugador: number;
  estado: EstadoPartido;
  created_at: string;
  updated_at: string;
  metricas: PartidoMetricasDTO;
}

export interface PartidoDetalleDTO extends PartidoDTO {
  inscripciones: InscripcionDTO[];
  bajas: InscripcionDTO[];
}

export interface EscalacionDTO {
  id: string;
  telefono: string;
  nombre: string;
  motivo: string;
  ultimoMensaje: string;
  createdAt: string;
}

export interface BotStatusDTO {
  enabled: boolean;
  connected: boolean;
  state: 'disabled' | 'disconnected' | 'connecting' | 'qr_ready' | 'connected';
  qrDataUrl: string | null;
  phoneNumber: string | null;
  grupoPermitidoJid: string | null;
  aliasPago: string;
  lastError: string | null;
  botName?: string;
  aiConfigured?: boolean;
  aiModel?: string;
}
