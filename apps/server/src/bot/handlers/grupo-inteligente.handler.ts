import { GoogleGenAI } from '@google/genai';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import { inscribirJugador } from '../../modules/inscripciones/inscripciones.service.js';
import { notifyAdminWhatsApp } from '../../modules/notifications/whatsapp.notifier.js';
import {
  buscarJugadorPorIdentidad,
  actualizarJugador,
} from '../../modules/jugadores/jugadores.service.js';
import { obtenerPartidoActivoDetalle } from '../../modules/partidos/partidos.service.js';
import { DomainError } from '../../utils/errors.js';
import { formatearFechaHoraAR, formatearMonedaARS } from '../../utils/phone.js';
import { handleBajaCommand } from '../commands/baja.command.js';
import { handlePartidoCommand } from '../commands/partido.command.js';
import { handleVoyCommand } from '../commands/voy.command.js';
import { formatarContextoChat } from '../context/chat-context.js';
import {
  addEscalacionHumana,
  getEffectiveGeminiApiKey,
} from '../postgres-auth-state.js';
import {
  formatearDmDatosPago,
  formatearMensajePartido,
} from '../templates/messages.js';

export interface GrupoMessageContext {
  sock: WASocket;
  msg: WAMessage;
  texto: string;
  remoteJid: string;
  telefono: string | null;
  whatsappLid: string | null;
  privateReplyJid: string;
  pushName: string | null;
  sendTrackedMessage: (jid: string, text: string, quoted?: WAMessage) => Promise<void>;
}

function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

// Expresiones claras de asistencia en un grupo argentino de fútbol ("estoy", "voy", "me sumo", "juego", "+1", etc.)
const ASISTENCIA_DIRECTA_REGEX =
  /^(?:(?:si+|sí+|dale|che|buenas|hola|yo)\s*[,.!]?\s*)?(?:estoy+|voy+|juego+|me\s+anoto|anotame|anotenme|me\s+sumo|sumame|me\s+prendo|presente|adentro|contame|cuenten\s+conmigo|uno\s+m[aá]s|me\s+apunto)(?:\s+(?:yo|tambi[eé]n|tb|para\s+(?:el\s+)?(?:f5|f7|s[aá]bado|domingo|lunes|martes|mi[eé]rcoles|jueves|viernes|partido|hoy|ma[ñn]ana)))?[\s!.]*$/i;

// "voy +1", "estoy +1", "voy con mi amigo Tincho", "estoy Mati", "anotalo a Tincho"
const ASISTENCIA_CON_NOMBRE_O_MAS_UNO_REGEX =
  /^(?:(?:yo\s+)?(?:estoy|voy|anotame|sumame)\s+(?:\+1|con\s+(?:un\s+amigo|1)|(?:como\s+)?([a-záéíóúñA-ZÁÉÍÓÚÑ][a-záéíóúñA-ZÁÉÍÓÚÑ\s]{1,28}))|(?:anot[aá](?:lo)?|sum[aá](?:lo)?)\s+a\s+([a-záéíóúñA-ZÁÉÍÓÚÑ][a-záéíóúñA-ZÁÉÍÓÚÑ\s]{1,28}))[\s!.]*$/i;

const BAJA_DIRECTA_REGEX =
  /^(?:me\s+bajo|no\s+voy|no\s+puedo\s+ir|bajame|borrame|sacame\s+de\s+la\s+lista|no\s+llego)[\s!.]*$/i;

const CONSULTA_LISTA_REGEX =
  /^(?:lista|ver\s+lista|pasa\s+la\s+lista|pas[aá]\s+la\s+lista|como\s+va\s+la\s+lista|hay\s+partido\??|cu[aá]ndo\s+(?:jugamos|se\s+juega|es)\??|d[oó]nde\s+(?:jugamos|se\s+juega|es)\??|quienes\s+van\??|cu[aá]ntos\s+(?:van|faltan|somos)\??|queda\s+lugar\??|hay\s+lugar\??)[\s!?]*$/i;

// Palabras clave para decidir cuándo consultar a la IA en mensajes conversacionales del grupo (evitando gastar cuota en chistes sueltos)
const TRIGGER_IA_GRUPO_REGEX =
  /\b(?:fulbi|estoy|voy|juego|anot|sumo|sum[aá]|prendo|bajo|borr|sac[aá]|partido|turno|cancha|lista|lugar|cupo|falta|somos|cuanto|cuesta|sale|precio|se[ñn]a|alias|cbu|comprobante|transfer|pagu|llueve|lluvia|suspende|viento|hora|horario|amigo|invitado|primo|hermano|\+1|\+2)\b|\?/i;

async function anotarInvitadoDesdeGrupo(
  ctx: GrupoMessageContext,
  nombreInvitado: string
): Promise<void> {
  const partido = await obtenerPartidoActivoDetalle();
  if (!partido) {
    await ctx.sendTrackedMessage(
      ctx.remoteJid,
      '📭 No hay ningún partido abierto en este momento.',
      ctx.msg
    );
    return;
  }

  const jugadorAnfitrion = await buscarJugadorPorIdentidad({
    telefono: ctx.telefono,
    whatsappLid: ctx.whatsappLid,
  });
  const anfitrion = jugadorAnfitrion?.nombre || ctx.pushName;
  const label = anfitrion
    ? `${nombreInvitado} (inv. ${anfitrion})`
    : nombreInvitado;

  const res = await inscribirJugador({
    partidoId: partido.id,
    telefono: `invitado_${Date.now()}`,
    nombre: label,
    nombreExplicit: true,
  });

  try {
    await ctx.sock.sendMessage(ctx.remoteJid, {
      react: { text: '⚽', key: ctx.msg.key },
    });
  } catch {
    // Ignorar error de reacción
  }

  const senaStr = formatearMonedaARS(env.MONTO_SENA);
  await ctx.sendTrackedMessage(
    ctx.privateReplyJid,
    `🙌 Anoté en la lista a *${res.inscripcion.jugador.nombre}* (#${res.posicion}/${res.cuposTotales}).\nPodés mandarme vos el comprobante de su seña (*${senaStr}*) aclarando su nombre, o decirle que nos escriba a este chat.`
  );
  await ctx.sendTrackedMessage(ctx.privateReplyJid, env.ALIAS_PAGO);

  await ctx.sendTrackedMessage(
    ctx.remoteJid,
    `⚽ Sumado *${res.inscripcion.jugador.nombre}* (#${res.posicion}/${res.cuposTotales}). Te pasé el alias por privado para la seña.\n\n${formatearMensajePartido(res.partido)}`,
    ctx.msg
  );
}

interface AiGroupDecision {
  action:
    | 'ignorar'
    | 'anotar_remitente'
    | 'anotar_invitado'
    | 'baja_remitente'
    | 'responder'
    | 'derivar_humanos';
  nombre?: string;
  respuesta?: string;
  motivo_derivacion?: string;
}

export async function handleMensajeNaturalGrupo(
  ctx: GrupoMessageContext
): Promise<boolean> {
  const texto = ctx.texto.trim();
  const n = norm(texto);

  // 1. Confirmaciones directas ("estoy", "yo estoy", "voy", "me sumo", etc.)
  if (ASISTENCIA_DIRECTA_REGEX.test(n)) {
    try {
      await ctx.sock.sendMessage(ctx.remoteJid, {
        react: { text: '⚽', key: ctx.msg.key },
      });
    } catch {
      // Ignorar
    }

    const respuesta = await handleVoyCommand({
      telefono: ctx.telefono,
      whatsappLid: ctx.whatsappLid,
      pushName: ctx.pushName,
      argText: '',
      isGroup: true,
      sendPrivateDm: async (dmText: string) => {
        await ctx.sendTrackedMessage(ctx.privateReplyJid, dmText);
        await ctx.sendTrackedMessage(ctx.privateReplyJid, env.ALIAS_PAGO);
      },
    });
    await ctx.sendTrackedMessage(ctx.remoteJid, respuesta, ctx.msg);
    return true;
  }

  // 2. "voy +1", "estoy +1", "estoy Mati", "anotalo a Lucas"
  const matchConNombre = texto.match(ASISTENCIA_CON_NOMBRE_O_MAS_UNO_REGEX);
  if (matchConNombre) {
    const esMasUno = /\+1|\bcon\s+(?:un\s+amigo|1)\b/i.test(texto);
    const nombreCapturado = (matchConNombre[1] || matchConNombre[2] || '').trim();
    const esAnoteTercero = /^(?:anot[aá](?:lo)?|sum[aá](?:lo)?)\s+a\b/i.test(texto);

    if (esAnoteTercero && nombreCapturado) {
      await anotarInvitadoDesdeGrupo(ctx, nombreCapturado);
      return true;
    }

    if (esMasUno) {
      const resp = await handleVoyCommand({
        telefono: ctx.telefono,
        whatsappLid: ctx.whatsappLid,
        pushName: ctx.pushName,
        argText: '',
        isGroup: true,
        sendPrivateDm: async (dmText: string) => {
          await ctx.sendTrackedMessage(ctx.privateReplyJid, dmText);
          await ctx.sendTrackedMessage(ctx.privateReplyJid, env.ALIAS_PAGO);
        },
      });
      await ctx.sendTrackedMessage(ctx.remoteJid, resp, ctx.msg);
      await anotarInvitadoDesdeGrupo(ctx, 'Amigo');
      return true;
    }

    const resp = await handleVoyCommand({
      telefono: ctx.telefono,
      whatsappLid: ctx.whatsappLid,
      pushName: ctx.pushName,
      argText: nombreCapturado,
      isGroup: true,
      sendPrivateDm: async (dmText: string) => {
        await ctx.sendTrackedMessage(ctx.privateReplyJid, dmText);
        await ctx.sendTrackedMessage(ctx.privateReplyJid, env.ALIAS_PAGO);
      },
    });
    await ctx.sendTrackedMessage(ctx.remoteJid, resp, ctx.msg);
    return true;
  }

  // 3. Bajas directas ("me bajo", "no voy", "no puedo ir", etc.)
  if (BAJA_DIRECTA_REGEX.test(n)) {
    const resp = await handleBajaCommand({
      telefono: ctx.telefono,
      whatsappLid: ctx.whatsappLid,
    });
    await ctx.sendTrackedMessage(ctx.remoteJid, resp, ctx.msg);
    return true;
  }

  // 4. Consultas directas sobre la lista o el partido
  if (CONSULTA_LISTA_REGEX.test(n)) {
    const resp = await handlePartidoCommand();
    await ctx.sendTrackedMessage(ctx.remoteJid, resp, ctx.msg);
    return true;
  }

  // 5. Clasificación contextual con Fulbi IA (Gemini) leyendo las últimas líneas del grupo
  // Si el mensaje lo escribió el propio teléfono admin (fromMe) sin mencionar "Fulbi", no interrumpir su charla
  if (ctx.msg.key.fromMe && !/\bfulbi\b/i.test(n)) {
    return false;
  }

  if (!TRIGGER_IA_GRUPO_REGEX.test(n)) {
    return false;
  }

  const apiKey = await getEffectiveGeminiApiKey(env.GEMINI_API_KEY);
  if (!apiKey) {
    return false;
  }

  const [partido, jugador, contextoGrupo] = await Promise.all([
    obtenerPartidoActivoDetalle(),
    buscarJugadorPorIdentidad({
      telefono: ctx.telefono,
      whatsappLid: ctx.whatsappLid,
    }),
    formatarContextoChat(ctx.remoteJid, 15),
  ]);

  if (!partido && !/\bfulbi\b/i.test(n)) {
    return false;
  }

  const senderLabel = jugador?.nombre || ctx.pushName || ctx.telefono || 'Jugador';
  const fechaStr = partido
    ? formatearFechaHoraAR(new Date(partido.fecha_hora))
    : 'Sin partido abierto';
  const cuposLibres = partido
    ? Math.max(0, partido.cupos - partido.metricas.cupos_ocupados)
    : 0;

  const prompt = `Sos *${env.BOT_NAME}*, el bot organizador del grupo de WhatsApp de *Mi Potrero*.
Estás leyendo un mensaje en el GRUPO en tiempo real. Tu trabajo es entender el contexto reciente del chat y decidir si tenés que actuar o quedarte callado.

REGLAS ESTRICTAS:
- Respondé ÚNICAMENTE con un objeto JSON válido (sin markdown ni texto extra).
- Si es charla normal entre amigos, bromas o comentarios que NO piden anotarse, bajarse ni preguntan por el partido/pago, devolvé {"action":"ignorar"}.
- Si por el contexto del chat el remitente está confirmando que va a jugar (ej: alguien preguntó "¿falta uno?" y él respondió "acá estoy", "dale me prendo", "yo me sumo", "estoy para el sábado", etc.), devolvé {"action":"anotar_remitente"}.
- Si pide anotar a un tercero/amigo (ej: "anotalo a Santi", "llevo a mi hermano Leo"), devolvé {"action":"anotar_invitado","nombre":"Santi"}.
- Si avisa que se baja / no va a poder ir al partido, devolvé {"action":"baja_remitente"}.
- Si pregunta algo concreto sobre el partido (cancha, hora, precio, seña de $${env.MONTO_SENA}, alias "${env.ALIAS_PAGO}", cuántos faltan, o te habla directo como "Fulbi"), devolvé {"action":"responder","respuesta":"texto corto estilo WhatsApp argentino"}.
- Si pregunta algo que solo los organizadores pueden decidir (ej: si se suspende por lluvia, descuentos, devoluciones, problemas), devolvé {"action":"derivar_humanos","respuesta":"texto breve diciendo que vas a hablar con los chicos de Mi Potrero y ya le contestamos","motivo_derivacion":"resumen corto"}.

[ESTADO PARTIDO ACTUAL]
${
  partido
    ? `Cancha: ${partido.cancha} | Formato: ${partido.formato} | Cuándo: ${fechaStr} | Valor: $${partido.precio_jugador} (seña $${env.MONTO_SENA}, alias ${env.ALIAS_PAGO}) | Anotados: ${partido.metricas.cupos_ocupados}/${partido.cupos} (libres: ${cuposLibres})`
    : 'NO HAY PARTIDO ABIERTO ACTUALMENTE.'
}

[CONTEXTO RECIENTE DEL GRUPO]
${contextoGrupo}

[MENSAJE ACTUAL A EVALUAR]
Remitente: ${senderLabel} (${jugador ? 'en CRM' : 'nuevo'})
Mensaje: "${texto}"`;

  const client = new GoogleGenAI({ apiKey });
  const ac = new AbortController();
  const timeout = setTimeout(() => ac.abort(), 9000);

  let rawOut = '';
  try {
    const res = await client.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: prompt,
        generation_config: { temperature: 0.1, max_output_tokens: 260 },
      },
      { signal: ac.signal }
    );
    rawOut = res.output_text?.trim() || '';
  } catch (err) {
    console.error('[Fulbi Grupo IA] Error/timeout:', err);
    return false;
  } finally {
    clearTimeout(timeout);
  }

  const jsonMatch = rawOut.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return false;

  let decision: AiGroupDecision;
  try {
    decision = JSON.parse(jsonMatch[0]) as AiGroupDecision;
  } catch {
    return false;
  }

  if (!decision.action || decision.action === 'ignorar') {
    return false;
  }

  if (decision.action === 'anotar_remitente') {
    try {
      await ctx.sock.sendMessage(ctx.remoteJid, {
        react: { text: '⚽', key: ctx.msg.key },
      });
    } catch {
      // Ignorar
    }

    if (jugador && decision.nombre && decision.nombre !== jugador.nombre) {
      await actualizarJugador(jugador.id, { nombre: decision.nombre }).catch(() => {});
    }

    const resp = await handleVoyCommand({
      telefono: ctx.telefono,
      whatsappLid: ctx.whatsappLid,
      pushName: ctx.pushName,
      argText: decision.nombre || '',
      isGroup: true,
      sendPrivateDm: async (dmText: string) => {
        await ctx.sendTrackedMessage(ctx.privateReplyJid, dmText);
        await ctx.sendTrackedMessage(ctx.privateReplyJid, env.ALIAS_PAGO);
      },
    });
    await ctx.sendTrackedMessage(ctx.remoteJid, resp, ctx.msg);
    return true;
  }

  if (decision.action === 'anotar_invitado' && decision.nombre?.trim()) {
    await anotarInvitadoDesdeGrupo(ctx, decision.nombre.trim());
    return true;
  }

  if (decision.action === 'baja_remitente') {
    try {
      const resp = await handleBajaCommand({
        telefono: ctx.telefono,
        whatsappLid: ctx.whatsappLid,
      });
      await ctx.sendTrackedMessage(ctx.remoteJid, resp, ctx.msg);
    } catch (err) {
      if (err instanceof DomainError) {
        await ctx.sendTrackedMessage(ctx.remoteJid, `⚠️ ${err.message}`, ctx.msg);
      }
    }
    return true;
  }

  if (decision.action === 'derivar_humanos') {
    const motivo = decision.motivo_derivacion || texto;
    const telShow = ctx.telefono || ctx.whatsappLid || 'Grupo';
    await addEscalacionHumana({
      telefono: telShow,
      nombre: senderLabel,
      motivo: `[Grupo] ${motivo}`,
      ultimoMensaje: texto,
    });
    await notifyAdminWhatsApp(
      `🙋‍♂️ *${env.BOT_NAME} derivó consulta del grupo*\n• Jugador: *${senderLabel}* (${telShow})\n• Motivo: ${motivo}\n• Mensaje: _"${texto}"_`
    );
    const reply =
      decision.respuesta?.trim() ||
      `Che *${senderLabel}*, ahí hablo con los chicos de *Mi Potrero* por eso y ya te contestamos 🙌.`;
    await ctx.sendTrackedMessage(ctx.remoteJid, reply, ctx.msg);
    return true;
  }

  if (decision.action === 'responder' && decision.respuesta?.trim()) {
    await ctx.sendTrackedMessage(
      ctx.remoteJid,
      decision.respuesta.replace(/\*\*([^*\n]+)\*\*/g, '*$1*').trim(),
      ctx.msg
    );
    return true;
  }

  return false;
}
