import { obtenerPartidoActivoDetalle } from '../../modules/partidos/partidos.service.js';
import { formatearMensajePartido } from '../templates/messages.js';

export async function handlePartidoCommand(): Promise<string> {
  const partido = await obtenerPartidoActivoDetalle();

  if (!partido) {
    return '📭 *Mi Potrero:* No hay ningún partido abierto en este momento. ¡Atento al grupo cuando publiquemos el próximo turno!';
  }

  return formatearMensajePartido(partido);
}
