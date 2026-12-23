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
    `⚽ *¡Hola! Soy ${env.BOT_NAME}, el bot de Mi Potrero.*`,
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
    '━━━━━━━━━━━━━━━━━━',
    '💡 *¿Cómo jugar?*',
    '• Escribí *estoy* o *voy* (o copiá la lista con tu nombre).',
    `• Escribí *!baja* o *me bajo* si necesitás liberar tu cupo.`,
    '• Escribí *!ayuda* si es tu primera vez.',
  ].join('\n');
}

export function formatearDmDatosPago(params: {
  nombreJugador: string;
  partido: PartidoDetalleDTO;
  posicion: number;
  cantidadLugares?: number;
  nombresAnotados?: string[];
}): string {
  const fechaStr = formatearFechaHoraAR(new Date(params.partido.fecha_hora));
  const cantidad = Math.max(1, params.cantidadLugares ?? 1);
  const precioUnitarioStr = formatearMonedaARS(params.partido.precio_jugador);
  const senaUnitaria = env.MONTO_SENA;
  const senaTotal = senaUnitaria * cantidad;
  const senaUnitStr = formatearMonedaARS(senaUnitaria);
  const senaTotalStr = formatearMonedaARS(senaTotal);
  const restoUnitStr = formatearMonedaARS(
    Math.max(0, params.partido.precio_jugador - senaUnitaria)
  );

  const encabezado =
    cantidad === 1
      ? `🙌 *¡Hola ${params.nombreJugador}!* Soy *${env.BOT_NAME}* de Mi Potrero. Te cargué en el partido (lugar *#${params.posicion}/${params.partido.cupos}*).`
      : `🙌 *¡Hola ${params.nombreJugador}!* Soy *${env.BOT_NAME}* de Mi Potrero. Te cargué *${cantidad} lugares* en el partido${params.nombresAnotados?.length ? ` (*${params.nombresAnotados.join(', ')}*)` : ''}.`;

  const lineaSena =
    cantidad === 1
      ? `1️⃣ *Transferí solo la seña de ${senaTotalStr}* al alias:`
      : `1️⃣ *Transferí la seña de los ${cantidad} lugares: ${senaTotalStr}* (${cantidad} × ${senaUnitStr}) al alias:`;

  return [
    encabezado,
    '',
    `🏟️ *${params.partido.cancha}* (${params.partido.formato})`,
    `📅 *${fechaStr}*`,
    '',
    `🔐 *Para confirmar ${cantidad === 1 ? 'tu lugar' : 'los lugares'} (2 pasos):*`,
    lineaSena,
    `   👉 *${env.ALIAS_PAGO}* (${env.TITULAR_CUENTA})`,
    `   _(Total por jugador: ${precioUnitarioStr} → señás ${senaUnitStr} c/u ahora y pagás ${restoUnitStr} c/u en la cancha)._`,
    '',
    `2️⃣ *Mandame por este mismo chat la foto o PDF del comprobante.*`,
    `   Te confirmo por acá apenas quede validada ✅.`,
    '',
    `ℹ️ _Si necesitás darte de baja, avisá con al menos ${env.HORAS_LIMITE_BAJA} hs de anticipación._`,
  ].join('\n');
}

export function formatearAsistentePrivado(params: {
  nombreJugador: string | null;
  partido: PartidoDetalleDTO | null;
  estadoPagoJugador: EstadoPago | null;
}): string {
  const senaStr = formatearMonedaARS(env.MONTO_SENA);
  const saludo = params.nombreJugador
    ? `👋 ¡Hola *${params.nombreJugador}*! Soy *${env.BOT_NAME}* de *Mi Potrero* ⚽.`
    : `👋 ¡Hola! Soy *${env.BOT_NAME}*, el asistente de *Mi Potrero* ⚽.`;

  if (!params.partido) {
    return [
      saludo,
      '📭 En este momento no hay ningún partido abierto cargado.',
      'Apenas armemos el próximo turno en el grupo te va a saltar acá toda la info y la lista para anotarte.',
    ].join('\n');
  }

  if (params.estadoPagoJugador === 'pendiente') {
    return [
      saludo,
      `Ya estás anotado en la lista para *${params.partido.cancha}* (${formatearFechaHoraAR(new Date(params.partido.fecha_hora))}), solo resta tu seña.`,
      '',
      `👉 *Para confirmar tu lugar:*`,
      `1️⃣ Transferí *${senaStr}* al alias *${env.ALIAS_PAGO}*`,
      `2️⃣ Mandame por acá la *foto o PDF del comprobante*.`,
      '',
      formatearMensajePartido(params.partido),
    ].join('\n');
  }

  if (params.estadoPagoJugador === 'por_revisar') {
    return [
      saludo,
      `🧾 Ya recibimos tu comprobante de seña para *${params.partido.cancha}*. Está *en revisión* y te confirmo por acá apenas lo valide el admin.`,
      '',
      formatearMensajePartido(params.partido),
    ].join('\n');
  }

  if (params.estadoPagoJugador === 'pagado') {
    return [
      saludo,
      `✅ Tu lugar para *${params.partido.cancha}* (${formatearFechaHoraAR(new Date(params.partido.fecha_hora))}) ya está *señado y confirmado*.`,
      '',
      formatearMensajePartido(params.partido),
    ].join('\n');
  }

  // Jugador aún no anotado que pregunta por privado: mostrar directo el partido activo y cómo sumarse
  return [
    saludo,
    'Este es el próximo partido abierto:',
    '',
    formatearMensajePartido(params.partido),
    '',
    `👉 *Escribí "voy" acá mismo* (o anotate en el grupo) para sumarte a la lista y te paso el alias para la seña de ${senaStr}.`,
  ].join('\n');
}
