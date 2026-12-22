import type { EstadoPago, PartidoDetalleDTO } from '@mi-potrero/shared';
import { env } from '../../config/env.js';
import { formatearFechaHoraAR, formatearMonedaARS } from '../../utils/phone.js';

function iconoEstadoCorto(estado: EstadoPago): string {
  switch (estado) {
    case 'pagado':
      return '✅';
    case 'por_revisar':
      return '🧾';
    case 'pendiente':
    default:
      return '⏳';
  }
}

export function formatearMensajeAyuda(): string {
  const senaStr = formatearMonedaARS(env.MONTO_SENA);

  return [
    `⚽ *¡Bienvenido a Mi Potrero!*`,
    `Anotarte a jugar es súper fácil (como siempre en el grupo):`,
    '',
    `1️⃣ *Copiá la lista del grupo, poné tu nombre en un número libre y enviala*`,
    `_(O simplemente escribí *voy* / *me anoto*)._`,
    '',
    `2️⃣ *Revisá tu chat privado*`,
    `Apenas te anotás, el bot te carga en el sistema y te manda un mensaje privado con el alias (*${env.ALIAS_PAGO}*) para transferir solo la *seña de ${senaStr}*.`,
    '',
    `3️⃣ *Mandá el comprobante por privado*`,
    `Enviás la captura o PDF de la seña en ese chat privado y tu lugar queda confirmado ✅ _(el resto se paga en la cancha)_.`,
    '',
    `🔄 *¿No podés ir?*`,
    `Borrate de la lista o escribí *!baja*. Con más de *${env.HORAS_LIMITE_BAJA} hs* de anticipación no suma falta.`,
  ].join('\n');
}

export function formatearMensajePartido(partido: PartidoDetalleDTO): string {
  const fechaStr = formatearFechaHoraAR(new Date(partido.fecha_hora));
  const precioTotalStr = formatearMonedaARS(partido.precio_jugador);
  const senaStr = formatearMonedaARS(env.MONTO_SENA);
  const restoCancha = Math.max(0, partido.precio_jugador - env.MONTO_SENA);
  const restoStr = formatearMonedaARS(restoCancha);

  const cuposLibres = Math.max(0, partido.cupos - partido.metricas.cupos_ocupados);
  const estadoHeader =
    partido.estado === 'completo'
      ? '🔴 COMPLETO'
      : `🟢 ${cuposLibres} ${cuposLibres === 1 ? 'lugar libre' : 'lugares libres'}`;

  // Formato limpio de lista de WhatsApp: los lugares vacíos quedan como "5. " para copiar, escribir nombre y enviar sin borrar texto
  const lineasLista: string[] = [];
  for (let i = 0; i < partido.cupos; i++) {
    const insc = partido.inscripciones[i];
    if (insc) {
      lineasLista.push(
        `${i + 1}. ${insc.jugador.nombre} ${iconoEstadoCorto(insc.estado_pago)}`
      );
    } else {
      lineasLista.push(`${i + 1}. `);
    }
  }

  return [
    `⚽ *MI POTRERO — ${partido.formato}* (${estadoHeader})`,
    `🏟️ ${partido.cancha}`,
    `📅 ${fechaStr}`,
    `💰 ${precioTotalStr} _(seña ${senaStr} + ${restoStr} en cancha)_`,
    '',
    ...lineasLista,
    '',
    '_Copiá la lista, anotate en un número libre y enviala (o escribí *voy*)._',
  ].join('\n');
}

export function formatearDmDatosPago(params: {
  nombreJugador: string;
  partido: PartidoDetalleDTO;
  posicion: number;
}): string {
  const fechaStr = formatearFechaHoraAR(new Date(params.partido.fecha_hora));
  const precioTotalStr = formatearMonedaARS(params.partido.precio_jugador);
  const senaStr = formatearMonedaARS(env.MONTO_SENA);
  const restoCancha = Math.max(0, params.partido.precio_jugador - env.MONTO_SENA);
  const restoStr = formatearMonedaARS(restoCancha);

  return [
    `🙌 *¡Hola ${params.nombreJugador}!* Te cargué en la lista del partido (lugar *#${params.posicion}/${params.partido.cupos}*).`,
    '',
    `🏟️ *${params.partido.cancha}* (${params.partido.formato})`,
    `📅 *${fechaStr}*`,
    '',
    `🔐 *Para confirmar tu lugar (2 pasos):*`,
    `1️⃣ *Transferí solo la seña de ${senaStr}* al alias:`,
    `   👉 *${env.ALIAS_PAGO}* (${env.TITULAR_CUENTA})`,
    `   _(Total jugador: ${precioTotalStr} → señás ${senaStr} ahora y pagás ${restoStr} en cancha)._`,
    '',
    `2️⃣ *Enviame por este mismo chat la captura o PDF del comprobante.*`,
    `   Te aviso por acá apenas quede aprobada ✅.`,
    '',
    `ℹ️ _Si necesitás bajarte, avisá con al menos ${env.HORAS_LIMITE_BAJA} hs de anticipación escribiendo *!baja*._`,
  ].join('\n');
}

export function formatearAsistentePrivado(params: {
  nombreJugador: string | null;
  partido: PartidoDetalleDTO | null;
  estadoPagoJugador: EstadoPago | null;
}): string {
  const senaStr = formatearMonedaARS(env.MONTO_SENA);
  const saludo = params.nombreJugador
    ? `👋 ¡Hola *${params.nombreJugador}*!`
    : '👋 ¡Hola! Soy el asistente de *Mi Potrero* ⚽.';

  if (params.partido && params.estadoPagoJugador === 'pendiente') {
    return [
      saludo,
      `Ya figurás en la lista para *${params.partido.cancha}* (${formatearFechaHoraAR(new Date(params.partido.fecha_hora))}), solo resta tu seña.`,
      '',
      `👉 *Para confirmar tu lugar:*`,
      `1️⃣ Transferí *${senaStr}* al alias *${env.ALIAS_PAGO}*`,
      `2️⃣ Mandame por acá la *foto o PDF del comprobante*.`,
      '',
      `_También podés escribir *!partido* para ver la lista o *!baja* para liberar tu lugar._`,
    ].join('\n');
  }

  if (params.partido && params.estadoPagoJugador === 'por_revisar') {
    return [
      saludo,
      `🧾 Ya recibimos tu comprobante de seña para *${params.partido.cancha}*. Está *en revisión* y te confirmo por acá apenas lo valide el admin.`,
      '',
      `_Escribí *!partido* si querés ver la lista actualizada._`,
    ].join('\n');
  }

  if (params.partido && params.estadoPagoJugador === 'pagado') {
    return [
      saludo,
      `✅ Tu lugar para *${params.partido.cancha}* (${formatearFechaHoraAR(new Date(params.partido.fecha_hora))}) ya está *señado y confirmado*.`,
      '',
      `_Comandos útiles: *!partido* (ver lista) | *!baja* (liberar cupo)_`,
    ].join('\n');
  }

  return formatearMensajeAyuda();
}
