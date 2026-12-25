import { inscribirJugador } from '../../modules/inscripciones/inscripciones.service.js';
import {
  formatearDmDatosPago,
  formatearMensajePartido,
} from '../templates/messages.js';

export interface VoyCommandContext {
  telefono: string | null;
  whatsappLid: string | null;
  pushName: string | null;
  argText: string;
  isGroup: boolean;
  sendPrivateDm: (text: string) => Promise<void>;
}

export async function handleVoyCommand(ctx: VoyCommandContext): Promise<string> {
  const nombreExplicito = ctx.argText.trim() || null;

  const resultado = await inscribirJugador({
    telefono: ctx.telefono,
    whatsappLid: ctx.whatsappLid,
    nombre: nombreExplicito ?? ctx.pushName,
    nombreExplicit: Boolean(nombreExplicito),
    claimCandidateNames: [nombreExplicito, ctx.pushName],
  });

  const { inscripcion, partido, posicion, cuposTotales, yaEstabaInscripto } = resultado;
  const nombre = inscripcion.jugador.nombre;

  if (yaEstabaInscripto) {
    if (inscripcion.estado_pago === 'pendiente') {
      const dmTexto = formatearDmDatosPago({
        nombreJugador: nombre,
        partido,
        posicion,
      });

      if (!ctx.isGroup) {
        return `ℹ️ *${nombre}*, ya figurás en la lista (#${posicion}/${cuposTotales}).\n\n${dmTexto}`;
      }

      await ctx.sendPrivateDm(dmTexto);
      return `ℹ️ *${nombre}*, ya estás en la lista (#${posicion}/${cuposTotales} — falta señar). Te reenvié el alias por privado.\n\n${formatearMensajePartido(partido)}`;
    }

    const estadoLabel =
      inscripcion.estado_pago === 'pagado' ? '✅ señado' : '🧾 en revisión';
    return `ℹ️ *${nombre}*, ya estás en la lista en el puesto #${posicion}/${cuposTotales} (${estadoLabel}).\n\n${formatearMensajePartido(partido)}`;
  }

  if (inscripcion.estado_pago === 'pagado') {
    return [
      `⚽ *¡Sumado de nuevo ${nombre}!* (#${posicion}/${cuposTotales} — pago vigente ✅)`,
      '',
      formatearMensajePartido(partido),
    ].join('\n');
  }

  const dmTexto = formatearDmDatosPago({
    nombreJugador: nombre,
    partido,
    posicion,
  });

  if (!ctx.isGroup) {
    return `${dmTexto}\n\n${formatearMensajePartido(partido)}`;
  }

  await ctx.sendPrivateDm(dmTexto);

  return [
    `⚽ *¡Sumado ${nombre}!* (#${posicion}/${cuposTotales} — _te mandé el alias por privado para la seña_)`,
    '',
    formatearMensajePartido(partido),
  ].join('\n');
}
