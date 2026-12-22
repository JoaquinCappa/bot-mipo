import { inscribirJugador } from '../../modules/inscripciones/inscripciones.service.js';
import { formatearDmDatosPago } from '../templates/messages.js';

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
        return `ℹ️ *${nombre}*, ya figurás anotado en el lugar #${posicion}/${cuposTotales}.\n\n${dmTexto}`;
      }

      await ctx.sendPrivateDm(dmTexto);
      return `ℹ️ *${nombre}*, ya estás anotado (#${posicion}/${cuposTotales} — *pendiente*). Te reenvié el alias por privado.`;
    }

    const estadoLabel =
      inscripcion.estado_pago === 'pagado' ? '✅ pagado' : '🧾 en revisión';
    return `ℹ️ *${nombre}*, ya estás anotado en el puesto #${posicion}/${cuposTotales} (${estadoLabel}).`;
  }

  // Si ya tenía pago aprobado (ej. se había dado de baja y volvió a entrar)
  if (inscripcion.estado_pago === 'pagado') {
    return `⚽ *¡Anotado de nuevo ${nombre}!* (#${posicion}/${cuposTotales}) — Tu pago previo sigue vigente ✅.`;
  }

  const dmTexto = formatearDmDatosPago({
    nombreJugador: nombre,
    partido,
    posicion,
  });

  if (!ctx.isGroup) {
    return dmTexto;
  }

  await ctx.sendPrivateDm(dmTexto);

  return [
    `⚽ *¡Anotado ${nombre}!* (Cupo *#${posicion}/${cuposTotales}* — ⏳ _falta señar_)`,
    `📩 *Revisá tu chat privado:* te mandé el alias (*mi.potrero*) en un mensaje listo para copiar. Mandame por ahí la captura de la seña para confirmar tu lugar.`,
  ].join('\n');
}
