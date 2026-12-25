import { randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { env } from '../../config/env.js';
import {
  inscribirJugador,
  reclamarSlotInvitadoSiCoincide,
} from '../../modules/inscripciones/inscripciones.service.js';
import { notifyAdminWhatsApp } from '../../modules/notifications/whatsapp.notifier.js';
import {
  buscarJugadorPorIdentidad,
  actualizarJugador,
} from '../../modules/jugadores/jugadores.service.js';
import { obtenerPartidoActivoDetalle } from '../../modules/partidos/partidos.service.js';
import { DomainError } from '../../utils/errors.js';
import {
  formatearFechaHoraAR,
  formatearMonedaARS,
  normalizarLid,
  normalizarTelefono,
} from '../../utils/phone.js';
import { handleBajaCommand } from '../commands/baja.command.js';
import { handlePartidoCommand } from '../commands/partido.command.js';
import {
  formatarContextoChat,
  getSenaNotifiedCount,
  incrementSenaNotifiedCount,
} from '../context/chat-context.js';
import {
  addEscalacionHumana,
  getActiveGroupJid,
  getEffectiveGeminiApiKey,
} from '../postgres-auth-state.js';
import { formatearDmDatosPago } from '../templates/messages.js';
import { inscribirTerceroConResolucion } from './lista-grupo.handler.js';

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

// 1 lugar solo ("estoy", "yo estoy", "voy", "me sumo", "juego", "presente")
const ASISTENCIA_UNO_REGEX =
  /^(?:(?:si+|sí+|dale|che|buenas|hola|yo)\s*[,.!]?\s*)?(?:estoy+|voy+|juego+|me\s+anoto|anotame|anotenme|me\s+sumo|sumame|me\s+prendo|presente|adentro|contame|cuenten\s+conmigo|uno\s+m[aá]s|me\s+apunto)(?:\s+(?:yo|tambi[eé]n|tb|para\s+(?:el\s+)?(?:f5|f7|s[aá]bado|domingo|lunes|martes|mi[eé]rcoles|jueves|viernes|partido|hoy|ma[ñn]ana)))?[\s!.]*$/i;

// Cantidad explícita ("estoy +1", "voy +2", "somos 3", "estoy con 2 amigos", "voy con un amigo")
const ASISTENCIA_CANTIDAD_REGEX =
  /^(?:(?:yo\s+)?(?:estoy|voy|juego|me\s+anoto|me\s+sumo)\s*(?:\+\s*(\d{1,2})|\s+con\s+(un|una|dos|tres|cuatro|cinco|\d{1,2})(?:\s+(?:amigo|amigos|pibes|chicos|compa[ñn]eros|m[aá]s))?)|(?:somos|vamos)\s+(\d{1,2}|dos|tres|cuatro|cinco|seis)(?:\s+(?:seguros|fijos|amigos|pibes|chicos))?)[\s!.]*$/i;

// Remitente + acompañantes nombrados ("voy con Lucas", "estoy con Tincho y Santi", "llevo a Mati y a Alejo")
const ASISTENCIA_CON_ACOMPANANTES_REGEX =
  /^(?:(?:yo\s+)?(?:estoy|voy|juego|me\s+anoto|me\s+sumo|confirmo)\s+con\s+|(?:llevo|traigo)\s+a\s+)([a-záéíóúñA-ZÁÉÍÓÚÑ][^0-9\n]{1,60})[\s!.]*$/i;

// Nombre explícito o tercero ("estoy Mati", "estoy como Mati", "anotalo a Tincho", "anotalo a Tincho y a Lucas")
const ASISTENCIA_CON_NOMBRE_REGEX =
  /^(?:(?:yo\s+)?(?:estoy|voy|anotame|sumame)\s+(?:como\s+)?(?!con\b|un\b|una\b|dos\b|tres\b|cuatro\b|cinco\b)([a-záéíóúñA-ZÁÉÍÓÚÑ][a-záéíóúñA-ZÁÉÍÓÚÑ\s]{1,25})|(?:anot[aá](?:lo|los)?|sum[aá](?:lo|los)?)\s+a\s+([a-záéíóúñA-ZÁÉÍÓÚÑ][^0-9\n]{1,50}))[\s!.]*$/i;

const BAJA_DIRECTA_REGEX =
  /^(?:me\s+bajo|no\s+voy|no\s+puedo\s+ir|bajame|borrame|sacame\s+de\s+la\s+lista|no\s+llego)[\s!.]*$/i;

const CONSULTA_LISTA_REGEX =
  /^(?:lista|ver\s+lista|pasa\s+la\s+lista|pas[aá]\s+la\s+lista|como\s+va\s+la\s+lista|hay\s+partido\??|cu[aá]ndo\s+(?:jugamos|se\s+juega|es)\??|d[oó]nde\s+(?:jugamos|se\s+juega|es)\??|quienes\s+van\??|cu[aá]ntos\s+(?:van|faltan|somos)\??|queda\s+lugar\??|hay\s+lugar\??)[\s!?]*$/i;

const TRIGGER_IA_GRUPO_REGEX =
  /\b(?:fulbi|estoy|voy|juego|anot|sumo|sum[aá]|prendo|bajo|borr|sac[aá]|partido|turno|cancha|lista|lugar|cupo|falta|somos|vamos|llevo|traigo|invito|cuanto|cuesta|sale|precio|se[ñn]a|alias|cbu|comprobante|transfer|pagu|llueve|lluvia|suspende|viento|hora|horario|amigo|primo|hermano|\+\s*\d)\b|\?/i;

function palabraACantidad(raw?: string): number {
  if (!raw) return 0;
  const k = norm(raw);
  const map: Record<string, number> = {
    un: 1,
    una: 1,
    uno: 1,
    dos: 2,
    tres: 3,
    cuatro: 4,
    cinco: 5,
    seis: 6,
  };
  if (map[k] !== undefined) return map[k]!;
  const num = Number(k);
  return Number.isFinite(num) ? num : 0;
}

/**
 * Procesa una inscripción grupal ("quien anota a cuantos"), carga cada lugar en DB,
 * reacciona discretamente en el grupo sin spamear ni reenviar listas,
 * y envía 1 mensaje privado pidiendo la seña total ($3.000 x cantidad) si no se notificó aún.
 */
async function ejecutarInscripcionDesdeGrupo(params: {
  ctx: GrupoMessageContext;
  incluirRemitente: boolean;
  cantidadTotal: number;
  nombresInvitados?: string[];
  nombreRemitenteExplicito?: string;
}): Promise<void> {
  const { ctx } = params;
  const partido = await obtenerPartidoActivoDetalle();
  if (!partido) {
    throw new DomainError(
      'No hay ningún partido abierto en este momento.',
      'NO_ACTIVE_MATCH',
      404
    );
  }

  const jugadorExistente = await buscarJugadorPorIdentidad({
    telefono: ctx.telefono,
    whatsappLid: ctx.whatsappLid,
  });

  const senderName =
    params.nombreRemitenteExplicito?.trim() ||
    jugadorExistente?.nombre ||
    ctx.pushName?.trim() ||
    'Jugador';

  const senderKey = ctx.telefono || ctx.whatsappLid || ctx.privateReplyJid;
  const anotadosNuevos: Array<{ nombre: string; posicion: number }> = [];
  let yaEstabaPrevio = false;
  let posicionPrevio = 1;
  let estadoPagoPrevio = 'pendiente';

  const activeGroupId =
    env.GRUPO_PERMITIDO_JID ?? (await getActiveGroupJid()) ?? ctx.remoteJid;

  const jugadorIdsEnPartido = new Set<string>();
  const phonesEnPartido = new Set<string>();
  const lidsEnPartido = new Set<string>();
  for (const insc of partido.inscripciones) {
    jugadorIdsEnPartido.add(insc.jugador_id);
    if (
      !insc.jugador.telefono.startsWith('invitado_') &&
      !insc.jugador.telefono.startsWith('lid_')
    ) {
      phonesEnPartido.add(normalizarTelefono(insc.jugador.telefono));
    }
    const lid = normalizarLid(insc.jugador.whatsapp_lid);
    if (lid) lidsEnPartido.add(lid);
  }

  // 1. Anotar al remitente si corresponde
  if (params.incluirRemitente) {
    const resSelf = await inscribirJugador({
      partidoId: partido.id,
      telefono: ctx.telefono,
      whatsappLid: ctx.whatsappLid,
      nombre: senderName,
      nombreExplicit: Boolean(params.nombreRemitenteExplicito),
      anotadoPor: null,
      claimCandidateNames: [
        ctx.pushName,
        params.nombreRemitenteExplicito,
        senderName,
      ],
    });
    jugadorIdsEnPartido.add(resSelf.inscripcion.jugador_id);
    if (ctx.telefono) phonesEnPartido.add(normalizarTelefono(ctx.telefono));
    if (ctx.whatsappLid) {
      const lidNorm = normalizarLid(ctx.whatsappLid);
      if (lidNorm) lidsEnPartido.add(lidNorm);
    }

    if (!resSelf.yaEstabaInscripto) {
      anotadosNuevos.push({
        nombre: resSelf.inscripcion.jugador.nombre,
        posicion: resSelf.posicion,
      });
    } else {
      yaEstabaPrevio = true;
      posicionPrevio = resSelf.posicion;
      estadoPagoPrevio = resSelf.inscripcion.estado_pago;
    }
  }

  // 2. Anotar a los acompañantes / invitados (por nombres o por cantidad)
  const invitadosNombres = (params.nombresInvitados ?? [])
    .map((x) => x.trim())
    .filter(Boolean);

  const cuposAdicionales = params.incluirRemitente
    ? Math.max(invitadosNombres.length, Math.max(0, params.cantidadTotal - 1))
    : Math.max(invitadosNombres.length, Math.max(1, params.cantidadTotal));

  for (let i = 0; i < cuposAdicionales; i++) {
    const nombreInv = invitadosNombres[i];
    if (nombreInv) {
      const { resultado, dmEnviadoAlJugador } =
        await inscribirTerceroConResolucion({
          partidoId: partido.id,
          nombre: nombreInv,
          anotadoPor: senderName,
          activeGroupId,
          jugadorIdsEnPartido,
          phonesEnPartido,
          lidsEnPartido,
          sendTrackedMessage: ctx.sendTrackedMessage,
        });
      if (!dmEnviadoAlJugador) {
        anotadosNuevos.push({
          nombre: nombreInv,
          posicion: resultado.posicion,
        });
      }
    } else {
      const label = `Amigo ${i + 1}`;
      const guestPhone = `invitado_${Date.now()}_${randomUUID().slice(0, 6)}`;
      const resInv = await inscribirJugador({
        partidoId: partido.id,
        telefono: guestPhone,
        nombre: label,
        nombreExplicit: true,
        anotadoPor: senderName,
      });
      jugadorIdsEnPartido.add(resInv.inscripcion.jugador_id);
      anotadosNuevos.push({
        nombre: label,
        posicion: resInv.posicion,
      });
    }
  }

  // Reaccionar con ⚽ en el grupo (silencioso, sin reenviar ni pisar la conversación)
  try {
    await ctx.sock.sendMessage(ctx.remoteJid, {
      react: { text: '⚽', key: ctx.msg.key },
    });
  } catch {
    // Ignorar
  }

  const partidoActual = await obtenerPartidoActivoDetalle();
  if (!partidoActual) return;

  const yaNotificadosAntes = await getSenaNotifiedCount(partido.id, senderKey);

  // Caso: Solo dijo "estoy", ya estaba anotado y ya se le había pedido la seña -> no repetir DM
  if (anotadosNuevos.length === 0 && yaEstabaPrevio) {
    if (estadoPagoPrevio === 'pendiente' && yaNotificadosAntes === 0) {
      const dmTexto = formatearDmDatosPago({
        nombreJugador: senderName,
        partido: partidoActual,
        posicion: posicionPrevio,
      });
      await ctx.sendTrackedMessage(ctx.privateReplyJid, dmTexto).catch(() => {});
      await ctx.sendTrackedMessage(ctx.privateReplyJid, env.ALIAS_PAGO).catch(() => {});
      await incrementSenaNotifiedCount(partido.id, senderKey, 1);
    }
    return;
  }

  if (anotadosNuevos.length === 0) return;

  // Enviar 1 DM privado pidiendo la seña por los lugares nuevos (si el admin/bot no lo envió ya)
  if (yaNotificadosAntes === 0) {
    const dmTexto = formatearDmDatosPago({
      nombreJugador: senderName,
      partido: partidoActual,
      posicion: anotadosNuevos[0]!.posicion,
      cantidadLugares: anotadosNuevos.length,
      nombresAnotados: anotadosNuevos.map((a) => a.nombre),
    });
    await ctx.sendTrackedMessage(ctx.privateReplyJid, dmTexto).catch(() => {});
    await ctx.sendTrackedMessage(ctx.privateReplyJid, env.ALIAS_PAGO).catch(() => {});
    await incrementSenaNotifiedCount(partido.id, senderKey, anotadosNuevos.length);
  } else {
    const extraSena = formatearMonedaARS(env.MONTO_SENA * anotadosNuevos.length);
    await ctx
      .sendTrackedMessage(
        ctx.privateReplyJid,
        `🙌 ¡Hola *${senderName}*! Sumé también ${anotadosNuevos.length === 1 ? '1 lugar más' : `${anotadosNuevos.length} lugares más`} (*${anotadosNuevos.map((a) => a.nombre).join(', ')}*).\nPor ${anotadosNuevos.length === 1 ? 'ese lugar' : 'esos lugares'} sumale *${extraSena}* de seña al alias *${env.ALIAS_PAGO}* y mandame la captura por acá.`
      )
      .catch(() => {});
    await incrementSenaNotifiedCount(partido.id, senderKey, anotadosNuevos.length);
  }
}

interface AiGroupDecision {
  action:
    | 'ignorar'
    | 'anotar'
    | 'baja_remitente'
    | 'responder'
    | 'derivar_humanos';
  incluir_remitente?: boolean;
  cantidad_total?: number;
  nombres_invitados?: string[];
  nombre_remitente?: string;
  respuesta?: string;
  motivo_derivacion?: string;
}

export async function handleMensajeNaturalGrupo(
  ctx: GrupoMessageContext
): Promise<boolean> {
  const texto = ctx.texto.trim();
  const n = norm(texto);

  // Si es un mensaje del propio teléfono admin (Mi Potrero), nunca interrumpir ni duplicar respuestas en el grupo
  if (ctx.msg.key.fromMe) {
    return false;
  }

  // 1. "estoy", "yo estoy", "voy", "me sumo", "juego" -> 1 lugar
  if (ASISTENCIA_UNO_REGEX.test(n)) {
    await ejecutarInscripcionDesdeGrupo({
      ctx,
      incluirRemitente: true,
      cantidadTotal: 1,
    });
    return true;
  }

  // 2. "estoy +1", "voy +2", "somos 3", "estoy con 2 amigos" -> N lugares
  const matchCantidad = texto.match(ASISTENCIA_CANTIDAD_REGEX);
  if (matchCantidad) {
    const plusRaw = matchCantidad[1];
    const conRaw = matchCantidad[2];
    const somosRaw = matchCantidad[3];

    let total = 1;
    if (plusRaw) {
      total = 1 + palabraACantidad(plusRaw);
    } else if (conRaw) {
      total = 1 + palabraACantidad(conRaw);
    } else if (somosRaw) {
      total = Math.max(1, palabraACantidad(somosRaw));
    }

    await ejecutarInscripcionDesdeGrupo({
      ctx,
      incluirRemitente: true,
      cantidadTotal: Math.min(14, total),
    });
    return true;
  }

  // 2B. Remitente + acompañantes nombrados ("voy con Lucas y Tincho", "llevo a Santi")
  const matchConAcomp = texto.match(ASISTENCIA_CON_ACOMPANANTES_REGEX);
  if (matchConAcomp?.[1]) {
    const nombres = matchConAcomp[1]
      .split(/\s*(?:,|y|e|\+)\s*/i)
      .map((s) => s.replace(/^(?:a\s+|al\s+|mi\s+amigo\s+)/i, '').trim())
      .filter((s) => s.length >= 2 && !/^(?:un|una|dos|tres|cuatro|cinco|\d+)\s*$/i.test(s));

    if (nombres.length > 0) {
      await ejecutarInscripcionDesdeGrupo({
        ctx,
        incluirRemitente: true,
        cantidadTotal: 1 + nombres.length,
        nombresInvitados: nombres,
      });
      return true;
    }
  }

  // 3. "estoy Mati", "anotalo a Tincho" o "anotalo a Tincho y Lucas"
  const matchNombre = texto.match(ASISTENCIA_CON_NOMBRE_REGEX);
  if (matchNombre) {
    const rawSelf = matchNombre[1]?.trim();
    const rawTercero = matchNombre[2]?.trim();

    if (rawTercero) {
      const nombresTerceros = rawTercero
        .split(/\s*(?:,|y|e)\s*/i)
        .map((s) => s.replace(/^a\s+/i, '').trim())
        .filter((s) => s.length >= 2);
      if (nombresTerceros.length > 0) {
        await ejecutarInscripcionDesdeGrupo({
          ctx,
          incluirRemitente: false,
          cantidadTotal: nombresTerceros.length,
          nombresInvitados: nombresTerceros,
        });
        return true;
      }
    }

    if (rawSelf) {
      await ejecutarInscripcionDesdeGrupo({
        ctx,
        incluirRemitente: true,
        cantidadTotal: 1,
        nombreRemitenteExplicito: rawSelf,
      });
      return true;
    }
  }

  // 4. Bajas directas ("me bajo", "no voy", "no puedo ir")
  if (BAJA_DIRECTA_REGEX.test(n)) {
    const resp = await handleBajaCommand({
      telefono: ctx.telefono,
      whatsappLid: ctx.whatsappLid,
    });
    await ctx.sendTrackedMessage(ctx.remoteJid, resp, ctx.msg);
    return true;
  }

  // 5. Consultas explícitas sobre la lista o el partido
  if (CONSULTA_LISTA_REGEX.test(n)) {
    const resp = await handlePartidoCommand();
    await ctx.sendTrackedMessage(ctx.remoteJid, resp, ctx.msg);
    return true;
  }

  // 5B. Confirmación por nombre ("Alejandro", "soy Alejandro", "aca Mati") para vincular un cupo ya cargado en la lista
  const matchReclamoNombre = texto.match(
    /^(?:(?:hola|che|buenas)[,\s]+)?(?:(?:yo\s+)?soy|ac[aá](?:\s+est[aá])?|presente|listo)?\s*([a-záéíóúñA-ZÁÉÍÓÚÑ][a-záéíóúñA-ZÁÉÍÓÚÑ\s]{1,28})[\s!.]*$/i
  );
  if (matchReclamoNombre?.[1]) {
    const nombreCand = matchReclamoNombre[1].trim();
    const palabras = nombreCand.split(/\s+/);
    if (palabras.length <= 3) {
      const reclamado = await reclamarSlotInvitadoSiCoincide({
        telefono: ctx.telefono,
        whatsappLid: ctx.whatsappLid,
        nombresCandidatos: [nombreCand, ctx.pushName],
      });
      if (reclamado) {
        try {
          await ctx.sock.sendMessage(ctx.remoteJid, {
            react: {
              text: reclamado.inscripcion.estado_pago === 'pagado' ? '✅' : '⚽',
              key: ctx.msg.key,
            },
          });
        } catch {
          // Ignorar
        }

        const senderKey = ctx.telefono || ctx.whatsappLid || ctx.privateReplyJid;
        const yaNotificados = await getSenaNotifiedCount(
          reclamado.partido.id,
          senderKey
        );
        if (reclamado.inscripcion.estado_pago === 'pendiente' && yaNotificados === 0) {
          const dmTexto = formatearDmDatosPago({
            nombreJugador: reclamado.inscripcion.jugador.nombre,
            partido: reclamado.partido,
            posicion: reclamado.posicion,
          });
          await ctx.sendTrackedMessage(ctx.privateReplyJid, dmTexto).catch(() => {});
          await ctx.sendTrackedMessage(ctx.privateReplyJid, env.ALIAS_PAGO).catch(() => {});
          await incrementSenaNotifiedCount(reclamado.partido.id, senderKey, 1);
        }
        return true;
      }
    }
  }

  // 6. Lectura profunda de contexto con Fulbi IA (últimos 40 mensajes del grupo)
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
    formatarContextoChat(ctx.remoteJid, 40),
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
Leé con mucha atención TODO el historial reciente del grupo para entender quién está hablando, a quién responde y a cuántos jugadores quiere anotar.

REGLAS ESTRICTAS:
- Respondé ÚNICAMENTE con un objeto JSON válido (sin markdown ni texto extra).
- Si es charla normal, bromas o comentarios sin intención de anotarse, bajarse ni preguntar por el partido, devolvé {"action":"ignorar"}.
- Si "Mi Potrero (Admin humano)" ya contestó recién exactamente la misma duda en el historial, devolvé {"action":"ignorar"} para no repetir lo que ya envió el administrador.
- Si el remitente se está anotando solo o anotando a varias personas (ej: "yo estoy", "estoy con 2 amigos", "somos 4", "voy con Lucas y Fede", "anotalo a Tincho", o responde "yo" / "acá estoy" después de que preguntaran quién juega), devolvé:
  {"action":"anotar","incluir_remitente":true|false,"cantidad_total":NUMBER,"nombres_invitados":["Nombre1",...]}
  *Importante*: si dice "anotalo a Santi" sin incluirse él, \`incluir_remitente\` es \`false\` y \`cantidad_total\` es 1. Si dice "voy con 2 amigos" o "somos 3", \`incluir_remitente\` es \`true\` y \`cantidad_total\` es 3.
- Si avisa que se baja del partido, devolvé {"action":"baja_remitente"}.
- Si pregunta algo concreto sobre el partido (cancha, horario, precio, seña de $${env.MONTO_SENA}, alias "${env.ALIAS_PAGO}", lista, cuántos faltan, o te nombra "Fulbi"), devolvé {"action":"responder","respuesta":"texto corto estilo WhatsApp argentino"}.
- Si pregunta algo que solo los organizadores humanos pueden decidir (lluvia/suspensión, devoluciones, descuentos, reclamos), devolvé {"action":"derivar_humanos","respuesta":"texto corto diciendo que vas a hablar con los chicos de Mi Potrero y ya le contestamos","motivo_derivacion":"resumen corto"}.

[ESTADO PARTIDO ACTUAL]
${
  partido
    ? `Cancha: ${partido.cancha} | Formato: ${partido.formato} | Cuándo: ${fechaStr} | Valor: $${partido.precio_jugador} (seña $${env.MONTO_SENA}, alias ${env.ALIAS_PAGO}) | Anotados: ${partido.metricas.cupos_ocupados}/${partido.cupos} (libres: ${cuposLibres})`
    : 'NO HAY PARTIDO ABIERTO ACTUALMENTE.'
}

[HISTORIAL RECIENTE DEL GRUPO (HASTA 40 MENSAJES)]
${contextoGrupo}

[MENSAJE ACTUAL A EVALUAR]
Remitente: ${senderLabel} (${jugador ? 'en CRM' : 'nuevo'})
Mensaje: "${texto}"`;

  const client = new GoogleGenAI({ apiKey });
  const ac = new AbortController();
  const timeout = setTimeout(() => ac.abort(), 9500);

  let rawOut = '';
  try {
    const res = await client.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: prompt,
        generation_config: { temperature: 0.1, max_output_tokens: 300 },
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

  if (decision.action === 'anotar') {
    if (
      jugador &&
      decision.nombre_remitente &&
      decision.nombre_remitente !== jugador.nombre
    ) {
      await actualizarJugador(jugador.id, {
        nombre: decision.nombre_remitente,
      }).catch(() => {});
    }

    await ejecutarInscripcionDesdeGrupo({
      ctx,
      incluirRemitente: decision.incluir_remitente !== false,
      cantidadTotal: Math.min(14, Math.max(1, decision.cantidad_total ?? 1)),
      nombresInvitados: decision.nombres_invitados,
      nombreRemitenteExplicito: decision.nombre_remitente,
    });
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
