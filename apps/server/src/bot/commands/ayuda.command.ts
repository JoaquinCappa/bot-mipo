import { buscarJugadorPorIdentidad } from '../../modules/jugadores/jugadores.service.js';
import { obtenerPartidoActivoDetalle } from '../../modules/partidos/partidos.service.js';
import {
  formatearAsistentePrivado,
  formatearMensajeAyuda,
} from '../templates/messages.js';

export function handleAyudaCommand(): string {
  return formatearMensajeAyuda();
}

export async function handleConversacionPrivadaDidactica(params: {
  telefono: string | null;
  whatsappLid: string | null;
  pushName: string | null;
}): Promise<string> {
  const [jugador, partido] = await Promise.all([
    buscarJugadorPorIdentidad({
      telefono: params.telefono,
      whatsappLid: params.whatsappLid,
    }),
    obtenerPartidoActivoDetalle(),
  ]);

  const insc =
    jugador && partido
      ? partido.inscripciones.find((i) => i.jugador_id === jugador.id)
      : undefined;

  return formatearAsistentePrivado({
    nombreJugador: jugador?.nombre ?? params.pushName,
    partido,
    estadoPagoJugador: insc?.estado_pago ?? null,
  });
}
