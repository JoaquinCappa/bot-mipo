import { calcularConfiabilidad } from '@mi-potrero/shared';
import { env } from '../../config/env.js';
import { prisma } from '../../db/prisma.js';
import {
  buscarJugadorPorIdentidad,
  actualizarJugador,
} from '../../modules/jugadores/jugadores.service.js';
import { obtenerPartidoActivoDetalle } from '../../modules/partidos/partidos.service.js';
import {
  darDeBajaInscripcion,
  inscribirJugador,
} from '../../modules/inscripciones/inscripciones.service.js';
import { notifyAdminWhatsApp } from '../../modules/notifications/whatsapp.notifier.js';
import { formatearFechaHoraAR, formatearMonedaARS } from '../../utils/phone.js';
import { responderConFulbiGemini } from '../ai/fulbi.agent.js';
import {
  addEscalacionHumana,
  getActiveGroupJid,
} from '../postgres-auth-state.js';
import { formatearMensajePartido } from '../templates/messages.js';

type AwaitingStep =
  | 'confirmar_inscripcion'
  | 'pedir_nombre_propio'
  | 'pedir_nombre_amigo'
  | 'confirmar_baja';

interface ConversationMemory {
  awaiting: AwaitingStep;
  updatedAt: number;
}

const MEMORY_TTL_MS = 20 * 60 * 1000; // 20 minutos
const memoryByUser = new Map<string, ConversationMemory>();

function getUserMemory(userKey: string): AwaitingStep | null {
  const entry = memoryByUser.get(userKey);
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > MEMORY_TTL_MS) {
    memoryByUser.delete(userKey);
    return null;
  }
  return entry.awaiting;
}

function setUserMemory(userKey: string, awaiting: AwaitingStep | null): void {
  if (!awaiting) {
    memoryByUser.delete(userKey);
    return;
  }
  memoryByUser.set(userKey, { awaiting, updatedAt: Date.now() });
}

function normText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function esNombreValido(candidato?: string | null): boolean {
  if (!candidato) return false;
  const limpio = candidato.trim();
  if (limpio.length < 2 || limpio.length > 45) return false;
  return /[a-záéíóúñ]/i.test(limpio);
}

function extraerNombrePresentacion(texto: string): string | null {
  const m = texto.match(
    /(?:\bsoy|\bme\s+llamo|\banotame\s+como|\bponeme\s+como|\bmi\s+nombre\s+es)\s+([a-záéíóúñA-ZÁÉÍÓÚÑ][a-záéíóúñA-ZÁÉÍÓÚÑ\s]{1,30})$/i
  );
  if (m?.[1]) {
    const limpio = m[1].replace(/[.,!?]+$/g, '').trim();
    return esNombreValido(limpio) ? limpio : null;
  }
  return null;
}

function extraerNombreAmigo(texto: string): string | null {
  const patrones = [
    /(?:a\s+mi\s+amigo|un\s+amigo\s+que\s+se\s+llama|mi\s+amigo\s+se\s+llama|anota(?:lo)?\s+a|suma(?:lo)?\s+a)\s+([a-záéíóúñA-ZÁÉÍÓÚÑ][a-záéíóúñA-ZÁÉÍÓÚÑ\s]{1,30})$/i,
  ];
  for (const p of patrones) {
    const m = texto.match(p);
    if (m?.[1]) {
      const limpio = m[1].replace(/[.,!?]+$/g, '').trim();
      if (
        esNombreValido(limpio) &&
        !/^(?:un\s+amigo|mi\s+amigo|otro|alguien)$/i.test(limpio)
      ) {
        return limpio;
      }
    }
  }
  return null;
}

function esRespuestaAfirmativa(norm: string): boolean {
  return /^(?:si|sii+|dale|de\s+una|obvio|claro|porfa|por\s+favor|ok|oka|okey|joya|bueno|bien|mandale|anotame|sumame|confirmar|confirmo|si\s+porfa|dale\s+si|si\s+dale|si\s+anotame|si\s+me\s+bajo|si\s+confirmalo)\b/.test(
    norm
  );
}

function esRespuestaNegativa(norm: string): boolean {
  return /^(?:no|noo+|nop|nah|todavia\s+no|despues|cancelar|mejor\s+no|dejalo|no\s+gracias)\b/.test(
    norm
  );
}

export interface RespuestaConversacionalPrivada {
  mensajesPrivados: string[];
  mensajeParaGrupo?: {
    grupoJid: string;
    texto: string;
  };
}

export async function handleConversacionPrivadaInteligente(params: {
  texto: string;
  telefono: string | null;
  whatsappLid: string | null;
  pushName: string | null;
  userKey: string;
}): Promise<RespuestaConversacionalPrivada> {
  // 0. Intentar responder primero con Fulbi IA (Gemini 3.8 Flash con herramientas reales conectadas a PostgreSQL)
  try {
    const respuestaIa = await responderConFulbiGemini(params);
    if (respuestaIa) {
      return respuestaIa;
    }
  } catch (err) {
    console.error('[Fulbi Gemini] Error invocando IA, usando motor de respaldo:', err);
  }

  const raw = params.texto.trim();
  const n = normText(raw);
  const senaStr = formatearMonedaARS(env.MONTO_SENA);

  const [jugador, partido, storedGroupJid] = await Promise.all([
    buscarJugadorPorIdentidad({
      telefono: params.telefono,
      whatsappLid: params.whatsappLid,
    }),
    obtenerPartidoActivoDetalle(),
    getActiveGroupJid(),
  ]);

  const targetGroupJid = env.GRUPO_PERMITIDO_JID || storedGroupJid;

  const inscripcion =
    jugador && partido
      ? partido.inscripciones.find((i) => i.jugador_id === jugador.id)
      : undefined;

  const cuposLibres = partido
    ? Math.max(0, partido.cupos - partido.metricas.cupos_ocupados)
    : 0;

  const nombreConocido =
    jugador?.nombre ?? (esNombreValido(params.pushName) ? params.pushName!.trim() : null);

  const awaiting = getUserMemory(params.userKey);

  // Helper interno para ejecutar la inscripción y sincronizar con el grupo
  async function ejecutarAlta(nombreFinal: string): Promise<RespuestaConversacionalPrivada> {
    setUserMemory(params.userKey, null);
    const res = await inscribirJugador({
      telefono: params.telefono,
      whatsappLid: params.whatsappLid,
      nombre: nombreFinal,
      nombreExplicit: true,
    });

    const restoCancha = Math.max(0, res.partido.precio_jugador - env.MONTO_SENA);
    const restoStr = formatearMonedaARS(restoCancha);
    const fechaStr = formatearFechaHoraAR(new Date(res.partido.fecha_hora));

    if (res.yaEstabaInscripto) {
      return {
        mensajesPrivados: [
          `🙌 *${res.inscripcion.jugador.nombre}*, ya te tenía anotado en el puesto *#${res.posicion}/${res.cuposTotales}* para *${res.partido.cancha}* (${fechaStr}).` +
            (res.inscripcion.estado_pago === 'pendiente'
              ? `\n\nAcordate de transferir los *${senaStr}* de seña y mandarme la captura por acá 👇`
              : ''),
          ...(res.inscripcion.estado_pago === 'pendiente' ? [env.ALIAS_PAGO] : []),
        ],
      };
    }

    const msgConfirmacion = [
      `🙌 ¡Listo *${res.inscripcion.jugador.nombre}*! Ya te sumé en el lugar *#${res.posicion}/${res.cuposTotales}* para el *${fechaStr}* en *${res.partido.cancha}*.`,
      '',
      `🔐 Para dejar tu lugar confirmado, transferí solo la *seña de ${senaStr}* (los *${restoStr}* restantes se abonan en cancha) y mandame la captura o PDF por este chat.`,
      `Te dejo el alias acá abajo listo para copiar 👇`,
    ].join('\n');

    return {
      mensajesPrivados: [msgConfirmacion, env.ALIAS_PAGO],
      ...(targetGroupJid
        ? {
            mensajeParaGrupo: {
              grupoJid: targetGroupJid,
              texto: `⚽ *${res.inscripcion.jugador.nombre}* se sumó a la lista (#${res.posicion}/${res.cuposTotales}):\n\n${formatearMensajePartido(res.partido)}`,
            },
          }
        : {}),
    };
  }

  // =========================================================================
  // 1. RESOLUCIÓN DE MEMORIA MULTI-TURNO (si el bot le acaba de hacer una pregunta)
  // =========================================================================

  if (awaiting === 'pedir_nombre_propio') {
    if (esRespuestaNegativa(n)) {
      setUserMemory(params.userKey, null);
      return {
        mensajesPrivados: ['¡Dale, no hay problema! Si después querés sumarte escribime por acá ⚽.'],
      };
    }
    const nombreElegido = extraerNombrePresentacion(raw) ?? raw.replace(/[.,!?]+$/g, '').trim();
    if (!esNombreValido(nombreElegido)) {
      return {
        mensajesPrivados: ['Decime tu nombre o apodo (por ejemplo: _Martín_ o _Tincho_) así te cargo en la lista 👇'],
      };
    }
    return ejecutarAlta(nombreElegido);
  }

  if (awaiting === 'pedir_nombre_amigo') {
    if (esRespuestaNegativa(n)) {
      setUserMemory(params.userKey, null);
      return {
        mensajesPrivados: ['¡Perfecto, cancelado! Cualquier otra cosa decime.'],
      };
    }
    if (!partido) {
      setUserMemory(params.userKey, null);
      return {
        mensajesPrivados: ['En este momento ya no hay un partido abierto activo.'],
      };
    }
    const nombreAmigo = extraerNombreAmigo(raw) ?? raw.replace(/[.,!?]+$/g, '').trim();
    if (!esNombreValido(nombreAmigo)) {
      return {
        mensajesPrivados: ['¿Cómo se llama tu amigo? Escribime su nombre o apodo para sumarlo a la lista.'],
      };
    }
    setUserMemory(params.userKey, null);
    const guestLabel = nombreConocido ? `${nombreAmigo} (inv. ${nombreConocido})` : nombreAmigo;
    const resAmigo = await inscribirJugador({
      partidoId: partido.id,
      telefono: `invitado_${Date.now()}`,
      nombre: guestLabel,
      nombreExplicit: true,
    });

    return {
      mensajesPrivados: [
        `🙌 ¡De diez! Ya lo anoté a *${resAmigo.inscripcion.jugador.nombre}* en el puesto *#${resAmigo.posicion}/${resAmigo.cuposTotales}*.`,
        `Para confirmar su lugar podés mandarme vos el comprobante de su seña (*${senaStr}*) o pedirle que nos escriba. Te dejo el alias:`,
        env.ALIAS_PAGO,
      ],
      ...(targetGroupJid
        ? {
            mensajeParaGrupo: {
              grupoJid: targetGroupJid,
              texto: `⚽ Se sumó *${resAmigo.inscripcion.jugador.nombre}* (#${resAmigo.posicion}/${resAmigo.cuposTotales}):\n\n${formatearMensajePartido(resAmigo.partido)}`,
            },
          }
        : {}),
    };
  }

  if (awaiting === 'confirmar_baja') {
    if (esRespuestaAfirmativa(n)) {
      setUserMemory(params.userKey, null);
      const baja = await darDeBajaInscripcion({
        telefono: params.telefono,
        whatsappLid: params.whatsappLid,
      });
      const notaTardia = baja.esBajaTardia
        ? `\n⚠️ _Como faltaban menos de ${env.HORAS_LIMITE_BAJA} hs, quedó asentada 1 baja tardía._`
        : `\n✅ _Avisaste con tiempo, así que no suma ninguna falta._`;

      return {
        mensajesPrivados: [
          `🔄 Listo *${baja.inscripcion.jugador.nombre}*, ya liberé tu cupo del partido. ¡Gracias por avisar!${notaTardia}`,
        ],
        ...(targetGroupJid
          ? {
              mensajeParaGrupo: {
                grupoJid: targetGroupJid,
                texto: `🔄 Se liberó un lugar en la lista (se bajó *${baja.inscripcion.jugador.nombre}*):\n\n${formatearMensajePartido(baja.partido)}`,
              },
            }
          : {}),
      };
    }

    if (esRespuestaNegativa(n)) {
      setUserMemory(params.userKey, null);
      return {
        mensajesPrivados: ['🙌 ¡Genial, seguís firme en la lista entonces! Nos vemos en la cancha ⚽.'],
      };
    }
  }

  if (awaiting === 'confirmar_inscripcion') {
    const nombreExplicito = extraerNombrePresentacion(raw);
    if (esRespuestaAfirmativa(n) || nombreExplicito) {
      const finalName = nombreExplicito ?? nombreConocido;
      if (!finalName) {
        setUserMemory(params.userKey, 'pedir_nombre_propio');
        return {
          mensajesPrivados: ['¡De una! ¿Con qué nombre o apodo querés aparecer en la lista?'],
        };
      }
      return ejecutarAlta(finalName);
    }
    if (esRespuestaNegativa(n)) {
      setUserMemory(params.userKey, null);
      return {
        mensajesPrivados: ['¡Dale, tranqui! Si más tarde te liberás y quedan lugares me chiflás por acá ⚽.'],
      };
    }
  }

  // =========================================================================
  // 2. DETECCIÓN DE INTENCIONES NATURALES EN BASE A LO QUE ESCRIBIÓ + ESTADO EN DB
  // =========================================================================

  // Intención A: Cambiar su nombre en la lista / CRM
  const cambioNombreMatch = raw.match(
    /(?:cambiame\s+el\s+nombre\s+a|poneme\s+en\s+la\s+lista\s+como|corregime\s+el\s+nombre\s+a)\s+([a-záéíóúñA-ZÁÉÍÓÚÑ\s]{2,35})$/i
  );
  if (cambioNombreMatch?.[1] && jugador) {
    const nuevoNombre = cambioNombreMatch[1].trim();
    await actualizarJugador(jugador.id, { nombre: nuevoNombre });
    return {
      mensajesPrivados: [`✏️ ¡Listo! Ya actualicé tu nombre a *${nuevoNombre}* en el sistema.`],
    };
  }

  // Intención B: Sumar a un amigo / invitado
  if (
    /\b(?:anota(?:r|me|lo)?|suma(?:r|me|lo)?|llevar|invitar|meter)\b.*\b(?:amigo|invitado|compa[ñn]ero)\b/i.test(
      n
    )
  ) {
    if (!partido) {
      return {
        mensajesPrivados: ['Todavía no hay un partido abierto cargado, apenas salga turno lo sumamos ⚽.'],
      };
    }
    if (cuposLibres <= 0) {
      return {
        mensajesPrivados: [`🔴 Uhh justo ahora la lista está llena (*${partido.cupos}/${partido.cupos}*). Si alguien se baja te aviso.`],
      };
    }
    const amigoExtraido = extraerNombreAmigo(raw);
    if (amigoExtraido) {
      setUserMemory(params.userKey, 'pedir_nombre_amigo');
      return handleConversacionPrivadaInteligente({
        ...params,
        texto: amigoExtraido,
      });
    }
    setUserMemory(params.userKey, 'pedir_nombre_amigo');
    return {
      mensajesPrivados: [
        `🟢 ¡Sí, quedan *${cuposLibres} lugares libres*! ¿Cómo se llama tu amigo así lo cargo ahora mismo en la lista?`,
      ],
    };
  }

  // Intención C: Querer bajarse con lenguaje natural ("no voy a poder ir", "me lesioné", "borrame")
  if (
    /\b(?:no\s+voy\s+a\s+poder|no\s+puedo\s+ir|no\s+llego|me\s+lesione|me\s+esguince|me\s+enferme|tengo\s+que\s+bajar|quiero\s+bajar|me\s+bajo|dame\s+de\s+baja|borrame|sacame\s+de\s+la\s+lista)\b/.test(
      n
    )
  ) {
    if (!inscripcion || !partido) {
      return {
        mensajesPrivados: [
          `Me fijé recién en la lista y no figurás anotado en ningún partido activo, así que quedate tranquilo 👍.`,
        ],
      };
    }
    const horasRestantes =
      (new Date(partido.fecha_hora).getTime() - Date.now()) / (1000 * 60 * 60);
    const avisoPenalidad =
      horasRestantes < env.HORAS_LIMITE_BAJA
        ? `⚠️ _Ojo: faltan menos de ${env.HORAS_LIMITE_BAJA} hs para el partido, por lo que suma 1 baja tardía._`
        : `✅ _Como faltan más de ${env.HORAS_LIMITE_BAJA} hs, liberás el cupo sin falta._`;

    setUserMemory(params.userKey, 'confirmar_baja');
    return {
      mensajesPrivados: [
        `Uh qué bajón *${inscripcion.jugador.nombre}*.\n${avisoPenalidad}\n\n¿Confirmás que te doy de baja de *${partido.cancha}* (${formatearFechaHoraAR(new Date(partido.fecha_hora))})? Respondeme *sí* o *no*.`,
      ],
    };
  }

  // Intención D: Querer anotarse con frases naturales ("quiero jugar", "me quiero anotar", "sumame", "guardame lugar")
  if (
    /\b(?:quiero\s+jugar|quiero\s+anotarme|me\s+quiero\s+anotar|me\s+podes\s+anotar|puedo\s+jugar|puedo\s+sumarme|anotame|sumame|me\s+sumo|guardame\s+(?:un\s+)?lugar|estoy\s+para\s+jugar|cuenten\s+conmigo)\b/.test(
      n
    )
  ) {
    if (!partido) {
      return {
        mensajesPrivados: [
          '📭 Todavía no cargamos el próximo turno. Apenas lo anunciemos en el grupo me escribís y te anoto al toque ⚽.',
        ],
      };
    }
    if (!inscripcion && cuposLibres <= 0) {
      return {
        mensajesPrivados: [
          `🔴 Uhh justo se completaron los *${partido.cupos} lugares* para *${partido.cancha}*. Si alguien se baja se libera enseguida en la lista.`,
        ],
      };
    }
    const nombreExplicito = extraerNombrePresentacion(raw);
    const finalName = nombreExplicito ?? nombreConocido;
    if (!finalName) {
      setUserMemory(params.userKey, 'pedir_nombre_propio');
      return {
        mensajesPrivados: [
          `¡De una! Quedan *${cuposLibres} lugares libres* para *${partido.cancha}*. ¿Con qué nombre o apodo te anoto en la lista?`,
        ],
      };
    }
    return ejecutarAlta(finalName);
  }

  // Intención E: Dice que ya pagó / ya transfirió pero escribió texto sin adjuntar imagen/PDF
  if (
    /\b(?:ya\s+transferi|ahi\s+transferi|ya\s+pague|ahi\s+pague|te\s+pase\s+la\s+plata|te\s+pase\s+la\s+sena|te\s+mande\s+la\s+sena|ya\s+sene|te\s+llego\s+el\s+comprobante|te\s+llego\s+la\s+plata|pase\s+los\s+3000)\b/.test(
      n
    )
  ) {
    if (inscripcion?.estado_pago === 'pagado') {
      return {
        mensajesPrivados: [
          `✅ ¡Sí *${inscripcion.jugador.nombre}*! Tu seña ya está *aprobada* en el sistema y tu lugar para *${partido!.cancha}* está 100% confirmado ⚽.`,
        ],
      };
    }
    if (inscripcion?.estado_pago === 'por_revisar') {
      return {
        mensajesPrivados: [
          `🧾 ¡Sí! Ya tengo guardado tu comprobante en estado *por revisar*. Apenas el admin lo valide en el tablero te mando la confirmación por acá.`,
        ],
      };
    }
    if (inscripcion?.estado_pago === 'pendiente') {
      return {
        mensajesPrivados: [
          `🙌 ¡Buenísimo *${inscripcion.jugador.nombre}*! Mandame por este mismo chat la *foto/captura o el PDF del comprobante* así el sistema lo adjunta a tu nombre y pasa a revisión.`,
        ],
      };
    }
    return {
      mensajesPrivados: [
        `⚠️ Ojo que me fijé recién y todavía no figurás anotado en la lista del partido. Decime *anotame* primero así te reservo el cupo y enseguida me mandás la captura del comprobante.`,
      ],
    };
  }

  // Intención F: Pregunta por Precio, Seña, Alias o CBU
  if (
    /\b(?:cuanto\s+sale|cuanto\s+es|cuanto\s+cuesta|precio|valor|alias|cbu|cvu|a\s+donde\s+transfiero|como\s+pago|cuanto\s+es\s+la\s+sena)\b/.test(
      n
    )
  ) {
    if (!partido) {
      return {
        mensajesPrivados: [
          `Por ahora no hay un partido abierto, pero normalmente reservamos el lugar transfiriendo una seña de *${senaStr}* al alias *${env.ALIAS_PAGO}*.`,
        ],
      };
    }
    const totalStr = formatearMonedaARS(partido.precio_jugador);
    const restoStr = formatearMonedaARS(
      Math.max(0, partido.precio_jugador - env.MONTO_SENA)
    );
    const estadoNota = !inscripcion
      ? `\n\n💡 _Todavía no estás en la lista (quedan ${cuposLibres} lugares). Si querés que te guarde un lugar antes de transferir, decime *"sí, anotame"*._`
      : inscripcion.estado_pago === 'pagado'
        ? `\n\n✅ _Tu seña para este partido ya figura aprobada._`
        : `\n\n📎 _Cuando transfieras mandame la captura o PDF por acá mismo._`;

    if (!inscripcion && cuposLibres > 0) {
      setUserMemory(params.userKey, 'confirmar_inscripcion');
    }

    return {
      mensajesPrivados: [
        `💰 El partido en *${partido.cancha}* sale *${totalStr}* por jugador.\n\n🔐 Para asegurar el cupo solo transferís la *seña de ${senaStr}* (y los *${restoStr}* restantes los pagás en la cancha).\n🏦 Titular: ${env.TITULAR_CUENTA}${estadoNota}`,
        env.ALIAS_PAGO,
      ],
    };
  }

  // Intención G: Pregunta por Cancha, Día, Hora o Ubicación
  if (
    /\b(?:donde\s+es|donde\s+juegan|donde\s+se\s+juega|en\s+que\s+cancha|que\s+cancha|ubicacion|direccion|a\s+que\s+hora|cuando\s+es|cuando\s+juegan|que\s+dia)\b/.test(
      n
    )
  ) {
    if (!partido) {
      return {
        mensajesPrivados: [
          '📭 Todavía no tenemos confirmado el próximo turno en la base. Apenas lo armemos en el grupo te salta toda la data por acá.',
        ],
      };
    }
    const fechaStr = formatearFechaHoraAR(new Date(partido.fecha_hora));
    const preguntaSumar =
      !inscripcion && cuposLibres > 0
        ? `\n\nQuedan *${cuposLibres} lugares libres* (van ${partido.metricas.cupos_ocupados}/${partido.cupos}). ¿Querés que te anote?`
        : '';

    if (!inscripcion && cuposLibres > 0) {
      setUserMemory(params.userKey, 'confirmar_inscripcion');
    }

    return {
      mensajesPrivados: [
        `🏟️ Jugamos en *${partido.cancha}* (formato *${partido.formato}*).\n📅 Es el *${fechaStr}*.\n💰 Valor: *${formatearMonedaARS(partido.precio_jugador)}* _(seña de ${senaStr})_.${preguntaSumar}`,
      ],
    };
  }

  // Intención H: Pregunta quiénes van / cuántos faltan / si queda lugar / ver lista
  if (
    /\b(?:quienes\s+van|quienes\s+juegan|quienes\s+estan|cuantos\s+van|cuantos\s+somos|cuantos\s+faltan|queda\s+lugar|quedan\s+lugares|hay\s+lugar|hay\s+cupo|esta\s+lleno|ver\s+lista|pasame\s+la\s+lista|como\s+va\s+la\s+lista)\b/.test(
      n
    )
  ) {
    if (!partido) {
      return {
        mensajesPrivados: ['📭 Ahora mismo no hay ningún partido abierto armado.'],
      };
    }

    const encabezadoCupos =
      cuposLibres > 0
        ? `🟢 Sí, quedan *${cuposLibres} ${cuposLibres === 1 ? 'lugar libre' : 'lugares libres'}* (van ${partido.metricas.cupos_ocupados} de ${partido.cupos} anotados):`
        : `🔴 Ahora mismo está *cancha llena* (${partido.cupos}/${partido.cupos}):`;

    const cierre =
      !inscripcion && cuposLibres > 0
        ? `\n\n¿Querés que te sume a la lista? Respondeme *sí* y te guardo lugar.`
        : inscripcion?.estado_pago === 'pendiente'
          ? `\n\n💡 _Ya estás en la lista, acordate de mandarme el comprobante de los ${senaStr} cuando puedas._`
          : '';

    if (!inscripcion && cuposLibres > 0) {
      setUserMemory(params.userKey, 'confirmar_inscripcion');
    }

    return {
      mensajesPrivados: [
        `${encabezadoCupos}\n\n${formatearMensajePartido(partido)}${cierre}`,
      ],
    };
  }

  // Intención I: Consulta su propio historial / asistencias
  if (/\b(?:mi\s+historial|cuantos\s+partidos|mis\s+asistencias|tengo\s+faltas|tengo\s+bajas)\b/.test(n)) {
    if (!jugador) {
      return {
        mensajesPrivados: ['Todavía no tenés partidos registrados con este número en *Mi Potrero*. ¡Sumate al próximo! ⚽'],
      };
    }
    const conf = calcularConfiabilidad(jugador.asistencias, jugador.bajas_tardias);
    return {
      mensajesPrivados: [
        `📊 *Tu ficha en Mi Potrero (${jugador.nombre}):*\n• Partidos jugados: *${jugador.asistencias}*\n• Bajas tardías (<24h): *${jugador.bajas_tardias}*\n• Cumplimiento: *${conf}%*`,
      ],
    };
  }

  // Intención J: Agradecimiento o cierre corto ("gracias", "joya", "genial", "de diez", "nos vemos")
  if (
    /^(?:gracias|muchas\s+gracias|mil\s+gracias|joya|genial|excelente|buenisimo|perfecto|de\s+diez|impecable|listo\s+gracias|nos\s+vemos|abrazo|👍+|🙌+|⚽+)[\s!.]*$/.test(
      n
    )
  ) {
    const nombreSaludo = nombreConocido ? ` *${nombreConocido}*` : '';
    if (inscripcion?.estado_pago === 'pagado') {
      return {
        mensajesPrivados: [`🙌 ¡De una${nombreSaludo}! Ya tenés el lugar confirmado ✅, nos vemos en la cancha ⚽.`],
      };
    }
    if (inscripcion?.estado_pago === 'por_revisar') {
      return {
        mensajesPrivados: [`🙌 ¡De nada${nombreSaludo}! Apenas el admin apruebe tu comprobante te aviso por acá.`],
      };
    }
    if (inscripcion?.estado_pago === 'pendiente') {
      return {
        mensajesPrivados: [`👍 ¡Dale${nombreSaludo}! Acordate de mandarme la captura de los *${senaStr}* cuando transfieras así te confirmo el lugar.`],
      };
    }
    return {
      mensajesPrivados: [`🙌 ¡De nada${nombreSaludo}! Cualquier cosa del partido escribime por acá ⚽.`],
    };
  }

  // =========================================================================
  // 3. SALUDO O DERIVACIÓN A HUMANOS SI ES UNA CONSULTA FUERA DE ALCANCE
  // =========================================================================

  const esSaludoSimple =
    /^(?:hola+|buenas+|buen\s+dia|buenas\s+tardes|buenas\s+noches|que\s+onda|que\s+tal|como\s+va|todo\s+bien|che|hola\s+fulbi|fulbi|partido|info|futbol)[\s!?.]*$/.test(
      n
    );

  // Si en modo respaldo (sin API key de Gemini aún) el jugador hace una pregunta específica que no pudimos entender arriba,
  // Fulbi la deriva a los organizadores humanos en vez de repetir un menú fijo.
  if (!esSaludoSimple && raw.length > 4) {
    const nombreEsc = nombreConocido || params.telefono || 'Jugador';
    const telEsc = params.telefono || params.whatsappLid || 'WhatsApp';
    await addEscalacionHumana({
      telefono: telEsc,
      nombre: nombreEsc,
      motivo: 'Consulta fuera de comandos automáticos',
      ultimoMensaje: raw,
    });
    await notifyAdminWhatsApp(
      `🙋‍♂️ *${env.BOT_NAME} derivó una consulta*\n• Jugador: *${nombreEsc}* (${telEsc})\n• Mensaje: _"${raw}"_`
    );
    return {
      mensajesPrivados: [
        `Che, soy *${env.BOT_NAME}* ⚽. Ahí le paso tu mensaje a los chicos de *Mi Potrero* para hablarlo con ellos y ya te vamos a contestar por acá 🙌.`,
      ],
    };
  }

  const saludoPersonal = nombreConocido
    ? `👋 ¡Hola *${nombreConocido}*! Soy *${env.BOT_NAME}*, el bot de *Mi Potrero* ⚽.`
    : `👋 ¡Hola! ¿Cómo estás? Soy *${env.BOT_NAME}*, el bot de *Mi Potrero* ⚽.`;

  if (!partido) {
    const totalHistoricos = await prisma.partido.count();
    return {
      mensajesPrivados: [
        `${saludoPersonal}\n\nEn este momento no tenemos un partido abierto en lista${totalHistoricos > 0 ? ' (ya cerramos el anterior)' : ''}. Apenas publiquemos nuevo día y cancha en el grupo te va a saltar acá para anotarte al toque.`,
      ],
    };
  }

  const fechaStr = formatearFechaHoraAR(new Date(partido.fecha_hora));
  const precioStr = formatearMonedaARS(partido.precio_jugador);

  if (inscripcion?.estado_pago === 'pendiente') {
    const pos =
      partido.inscripciones.findIndex((i) => i.id === inscripcion.id) + 1;
    return {
      mensajesPrivados: [
        [
          saludoPersonal,
          `Ya te tengo anotado en el puesto *#${pos}/${partido.cupos}* para el *${fechaStr}* en *${partido.cancha}*.`,
          '',
          `Solo me falta que me envíes por acá la *foto o PDF del comprobante* de la seña (*${senaStr}* al alias *${env.ALIAS_PAGO}*) para dejarte confirmado ✅.`,
          '',
          `_Podés preguntarme "quiénes van", "a qué hora es", o avisarme si necesitás darte de baja._`,
        ].join('\n'),
      ],
    };
  }

  if (inscripcion?.estado_pago === 'por_revisar') {
    return {
      mensajesPrivados: [
        `${saludoPersonal}\n\n🧾 Tu comprobante de seña para *${partido.cancha}* (*${fechaStr}*) ya está cargado *en revisión*. Apenas lo aprueben te aviso por acá.\n\nPor ahora ya van *${partido.metricas.cupos_ocupados}/${partido.cupos}* anotados. ¿Querés ver cómo va la lista?`,
      ],
    };
  }

  if (inscripcion?.estado_pago === 'pagado') {
    return {
      mensajesPrivados: [
        `${saludoPersonal}\n\n✅ Tu lugar para *${partido.cancha}* el *${fechaStr}* ya está *100% confirmado y señado* (van *${partido.metricas.cupos_ocupados}/${partido.cupos}* en la lista).\n\n¿Querés ver quiénes juegan o consultarme algo del turno?`,
      ],
    };
  }

  // No está inscripto todavía -> Mostrar el partido real que está corriendo en la base e invitarlo a sumarse conversando
  if (cuposLibres <= 0) {
    return {
      mensajesPrivados: [
        `${saludoPersonal}\n\nTenemos armado partido en *${partido.cancha}* el *${fechaStr}*, pero justo ahora están los *${partido.cupos}/${partido.cupos}* cupos llenos 🔴.\n\nSi querés preguntame *"cómo va la lista"* en un rato por si alguien se baja.`,
      ],
    };
  }

  setUserMemory(params.userKey, 'confirmar_inscripcion');
  const primerosNombres = partido.inscripciones
    .slice(0, 3)
    .map((i) => i.jugador.nombre)
    .join(', ');
  const detalleAnotados =
    partido.inscripciones.length > 0
      ? `Ya están anotados ${primerosNombres}${partido.inscripciones.length > 3 ? ` y ${partido.inscripciones.length - 3} más` : ''}.`
      : 'Recién abrimos la lista.';

  return {
    mensajesPrivados: [
      [
        saludoPersonal,
        '',
        `Tenemos partido abierto:`,
        `🏟️ *${partido.cancha}* (${partido.formato})`,
        `📅 *${fechaStr}*`,
        `💰 *${precioStr}* _(se reserva con *${senaStr}* de seña)_`,
        `🟢 Quedan *${cuposLibres} lugares libres* (${partido.metricas.cupos_ocupados}/${partido.cupos}). ${detalleAnotados}`,
        '',
        `¿Querés que te anote en la lista? Respondeme *sí* (o decime tu nombre) y te guardo el lugar.`,
      ].join('\n'),
    ],
  };
}
