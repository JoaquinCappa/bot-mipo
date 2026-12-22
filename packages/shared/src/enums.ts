export const FORMATO_JUEGO = ['F5', 'F7'] as const;
export type FormatoJuego = (typeof FORMATO_JUEGO)[number];

export const ETIQUETA_JUGADOR = ['nuevo', 'cumplidor', 'advertido', 'lista_negra'] as const;
export type EtiquetaJugador = (typeof ETIQUETA_JUGADOR)[number];

export const ESTADO_PARTIDO = ['abierto', 'completo', 'finalizado', 'cancelado'] as const;
export type EstadoPartido = (typeof ESTADO_PARTIDO)[number];

export const ESTADO_PAGO = ['pendiente', 'por_revisar', 'pagado'] as const;
export type EstadoPago = (typeof ESTADO_PAGO)[number];

export const DEFAULT_CUPOS_POR_FORMATO: Record<FormatoJuego, number> = {
  F5: 10,
  F7: 14,
};
