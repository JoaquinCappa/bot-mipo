import { GoogleGenAI } from '@google/genai';
import { calcularConfiabilidad } from '@mi-potrero/shared';
import { env } from '../../config/env.js';
import {
  actualizarJugador,
  buscarJugadorPorIdentidad,
} from '../../modules/jugadores/jugadores.service.js';
import { obtenerPartidoActivoDetalle } from '../../modules/partidos/partidos.service.js';
import {
  darDeBajaInscripcion,
  inscribirJugador,
} from '../../modules/inscripciones/inscripciones.service.js';
import { notifyAdminWhatsApp } from '../../modules/notifications/whatsapp.notifier.js';
import { DomainError } from '../../utils/errors.js';
import { formatearFechaHoraAR, formatearMonedaARS } from '../../utils/phone.js';
import {
  addEscalacionHumana,
  getActiveGroupJid,
  getEffectiveGeminiApiKey,
} from '../postgres-auth-state.js';
import {
  formatarContextoChat,
  getSenaNotifiedCount,
  incrementSenaNotifiedCount,
} from '../context/chat-context.js';
import { formatearMensajePartido } from '../templates/messages.js';
import type { RespuestaConversacionalPrivada } from '../handlers/conversacion-privada.handler.js';

// Memoria de interaction_id por usuario (TTL 12h para no exceder las 24h del tier gratuito)
const INTERACTION_TTL_MS = 12 * 60 * 60 * 1000;
const lastInteractionByUser = new Map<
  string,
  { interactionId: string; updatedAt: number }
>();

function getPreviousInteractionId(userKey: string): string | undefined {
  const entry = lastInteractionByUser.get(userKey);
  if (!entry) return undefined;
  if (Date.now() - entry.updatedAt > INTERACTION_TTL_MS) {
    lastInteractionByUser.delete(userKey);
    return undefined;
  }
  return entry.interactionId;
}

function saveInteractionId(userKey: string, interactionId?: string): void {
  if (!interactionId) return;
  lastInteractionByUser.set(userKey, {
    interactionId,
    updatedAt: Date.now(),
  });
}

function limpiarMarkdownWhatsApp(texto: string): string {
  // Convertir **negrita** de Markdown estándar a *negrita* de WhatsApp
  return texto.replace(/\*\*([^*\n]+)\*\*/g, '*$1*').trim();
}

const FULBI_TOOLS = [
  {
    type: 'function' as const,
    name: 'anotar_jugador',
    description:
      'Inscribe al jugador actual (y opcionalmente a acompañantes suyos si trae amigos, ej: "somos 4") en el partido activo. Llamala cuando confirme que quiere anotarse.',
    parameters: {
      type: 'object',
      properties: {
        nombre: {
          type: 'string',
          description: 'Nombre o apodo del jugador principal.',
        },
        cantidad_total: {
          type: 'number',
          description:
            'Cantidad total de lugares que reserva incluyendo al jugador (default 1; si dice "somos 4", pasar 4).',
        },
        nombres_acompanantes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Nombres de sus acompañantes si los mencionó.',
        },
      },
      required: ['nombre'],
    },
  },
  {
    type: 'function' as const,
    name: 'anotar_amigo_invitado',
    description:
      'Inscribe a un amigo o invitado adicional traído por el jugador en el partido activo y actualiza la lista en el grupo.',
    parameters: {
      type: 'object',
      properties: {
        nombre_amigo: {
          type: 'string',
          description: 'Nombre o apodo del amigo invitado.',
        },
      },
      required: ['nombre_amigo'],
    },
  },
  {
    type: 'function' as const,
    name: 'dar_de_baja_jugador',
    description:
      'Da de baja al jugador del partido activo liberando su cupo (aplica automáticamente la regla de 24 horas) y actualiza la lista en el grupo. Si faltan menos de 24h y aún no le avisaste que suma baja tardía, avisale y pedile confirmación antes de llamarla.',
    parameters: {
      type: 'object',
      properties: {
        confirmado: {
          type: 'boolean',
          description: 'True cuando el jugador confirmó que desea darse de baja.',
        },
      },
      required: ['confirmado'],
    },
  },
  {
    type: 'function' as const,
    name: 'actualizar_nombre_jugador',
    description:
      'Actualiza el nombre o apodo del jugador en la base de datos cuando pide corregirlo.',
    parameters: {
      type: 'object',
      properties: {
        nuevo_nombre: {
          type: 'string',
          description: 'Nuevo nombre o apodo.',
        },
      },
      required: ['nuevo_nombre'],
    },
  },
  {
    type: 'function' as const,
    name: 'enviar_alias_copiable',
    description:
      'Envía una burbuja extra de WhatsApp que contiene únicamente el alias de pago para que el jugador pueda copiarlo con un toque. Llamala cuando te pidan el alias, CBU o datos para transferir la seña.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'derivar_a_humanos',
    description:
      'Deriva la conversación a los organizadores humanos de Mi Potrero cuando el jugador hace una consulta, reclamo, excepción o pedido que Fulbi no puede o no tiene permiso de resolver solo (ej: devoluciones de dinero, suspensión por lluvia/clima, descuentos, problemas con pagos, alquileres privados, hablar con una persona, o cualquier duda cuya respuesta no esté en los datos reales).',
    parameters: {
      type: 'object',
      properties: {
        motivo: {
          type: 'string',
          description:
            'Resumen claro para los organizadores de Mi Potrero explicando qué necesita el jugador.',
        },
      },
      required: ['motivo'],
    },
  },
];

export async function responderConFulbiGemini(params: {
  texto: string;
  telefono: string | null;
  whatsappLid: string | null;
  pushName: string | null;
  userKey: string;
}): Promise<RespuestaConversacionalPrivada | null> {
  const apiKey = await getEffectiveGeminiApiKey(env.GEMINI_API_KEY);
  if (!apiKey) {
    return null; // Sin API key configurada todavía -> usa motor local de respaldo
  }

  const [jugador, partido, storedGroupJid] = await Promise.all([
    buscarJugadorPorIdentidad({
      telefono: params.telefono,
      whatsappLid: params.whatsappLid,
    }),
    obtenerPartidoActivoDetalle(),
    getActiveGroupJid(),
  ]);

  const targetGroupJid = env.GRUPO_PERMITIDO_JID || storedGroupJid;

  const [contextoGrupo, contextoPrivado, yaNotificados] = await Promise.all([
    formatarContextoChat(targetGroupJid, 35),
    formatarContextoChat(params.userKey, 20),
    partido ? getSenaNotifiedCount(partido.id, params.userKey) : Promise.resolve(0),
  ]);

  const inscripcion =
    jugador && partido
      ? partido.inscripciones.find((i) => i.jugador_id === jugador.id)
      : undefined;

  const senaStr = formatearMonedaARS(env.MONTO_SENA);

  // Construir radiografía exacta de la base de datos en tiempo real
  let contextoPartido = 'NO HAY NINGÚN PARTIDO ABIERTO CARGADO EN ESTE MOMENTO.';
  if (partido) {
    const fechaStr = formatearFechaHoraAR(new Date(partido.fecha_hora));
    const cuposLibres = Math.max(0, partido.cupos - partido.metricas.cupos_ocupados);
    const horasFaltantes = Number(
      ((new Date(partido.fecha_hora).getTime() - Date.now()) / 3600000).toFixed(1)
    );
    const restoCancha = Math.max(0, partido.precio_jugador - env.MONTO_SENA);
    const listaActual =
      partido.inscripciones.length > 0
        ? partido.inscripciones
            .map(
              (insc, idx) =>
                `${idx + 1}. ${insc.jugador.nombre} (${insc.estado_pago === 'pagado' ? '✅ señado' : insc.estado_pago === 'por_revisar' ? '🧾 en revisión' : '⏳ falta señar'})`
            )
            .join('\n')
        : '(Todavía no hay anotados)';

    const sinVincular = partido.inscripciones
      .filter((i) => i.jugador.telefono.startsWith('invitado_'))
      .map((i) => `${i.jugador.nombre} (#${partido.inscripciones.indexOf(i) + 1})`);

    contextoPartido = [
      `- Cancha: ${partido.cancha}`,
      `- Formato: ${partido.formato} (${partido.cupos} cupos totales)`,
      `- Fecha y hora: ${fechaStr} (faltan aprox. ${horasFaltantes} horas)`,
      `- Estado del partido: ${partido.estado} (${partido.metricas.cupos_ocupados}/${partido.cupos} anotados, quedan ${cuposLibres} lugares libres)`,
      `- Precio total por jugador: ${formatearMonedaARS(partido.precio_jugador)}`,
      `- Seña para confirmar lugar: ${senaStr} al alias "${env.ALIAS_PAGO}" (Titular: ${env.TITULAR_CUENTA})`,
      `- Saldo restante a pagar en la cancha: ${formatearMonedaARS(restoCancha)}`,
      `- Lista actual de inscriptos:\n${listaActual}`,
      ...(sinVincular.length > 0
        ? [
            `- Jugadores ya cargados en lista sin WhatsApp vinculado aún: ${sinVincular.join(', ')}. Si el jugador dice alguno de estos nombres ("soy Alejandro", "voy", etc.), llamá a \`anotar_jugador\` con ese nombre para vincular su WhatsApp y verificar su seña sin duplicar cupo.`,
          ]
        : []),
    ].join('\n');
  }

  const nombrePush = params.pushName?.trim() || null;
  const contextoJugador = jugador
    ? [
        `- Registrado en CRM: Sí`,
        `- Nombre agendado: ${jugador.nombre}`,
        `- Teléfono: ${jugador.telefono}`,
        `- Historial: ${jugador.asistencias} asistencias, ${jugador.bajas_tardias} bajas tardías (${calcularConfiabilidad(jugador.asistencias, jugador.bajas_tardias)}% confiabilidad), etiqueta: ${jugador.etiqueta}`,
        `- Estado en el partido actual: ${
          inscripcion
            ? `YA ANOTADO en el puesto #${partido!.inscripciones.findIndex((i) => i.id === inscripcion.id) + 1} con estado de pago "${inscripcion.estado_pago}"`
            : 'TODAVÍA NO ESTÁ ANOTADO EN ESTE PARTIDO'
        }`,
        `- Ya se le pidió la seña/alias antes (por vos o por el admin): ${yaNotificados > 0 ? `SÍ (${yaNotificados} lugar/es ya notificados; NO repitas el mismo pedido salvo que sume nuevos lugares o te pida explícitamente el alias)` : 'NO'}`,
      ].join('\n')
    : [
        `- Registrado en CRM: No (es nuevo)`,
        `- Nombre visible en su perfil de WhatsApp (pushName): ${nombrePush || 'desconocido'}`,
        `- Estado en el partido actual: NO ANOTADO`,
        `- Ya se le pidió la seña/alias antes: ${yaNotificados > 0 ? 'SÍ' : 'NO'}`,
      ].join('\n');

  const systemInstruction = `Sos *${env.BOT_NAME}*, el bot y asistente futbolero oficial por WhatsApp de *Mi Potrero* (fútbol amateur en Mendoza, Argentina).

PERSONALIDAD Y ESTILO:
- Te llamás *${env.BOT_NAME}* ⚽. Si es el primer saludo o te preguntan quién sos, presentate con buena onda como ${env.BOT_NAME} de Mi Potrero.
- Hablás en español argentino natural, cercano, ágil y copado (usando "vos"), como un organizador amigo de fútbol 5/7, sin ser pesado ni escribir testamentos largos.
- Formato WhatsApp: usá *un solo asterisco* para negritas (nunca **doble**). Respuestas concisas y directas a lo que te preguntaron.
- LEÉ MUCHO EL CONTEXTO: Tenés abajo los últimos 35 mensajes del grupo y los últimos 20 de este chat privado (incluyendo lo que haya escrito "Mi Potrero (Admin humano)"). Si el admin humano ya le respondió o ya le mandó un mensaje recién en este chat, continuá con criterio sin repetir exactamente lo mismo que ya dijo el admin.
- JAMÁS inventes datos: guiáte únicamente por el estado en vivo de la base de datos y los historiales de chat.

REGLAS OPERATIVAS DE MI POTRERO:
1. INSCRIPCIÓN (1 O VARIOS): Si el jugador quiere anotarse (solo o con amigos, ej: "somos 4"), usá \`anotar_jugador\` pasando \`cantidad_total\` y los nombres si los dijo. Si todavía no tenés ningún nombre válido (ni en CRM ni en pushName ni te lo dijo), preguntale primero con qué nombre o apodo lo anotás.
2. SEÑA Y COMPROBANTES: Para confirmar cada lugar se transfiere la seña de ${senaStr} c/u al alias \`${env.ALIAS_PAGO}\` y el resto se abona en la cancha. Si anota N lugares, calculá exacto: N × ${senaStr}. Si te dice "ya transferí" en texto, pedile que te mande por este mismo chat la *imagen/captura o el PDF* del comprobante así el sistema lo carga automáticamente a revisión. Si ya figura que se le pidió la seña antes y no está sumando lugares nuevos, no le repitas de nuevo todo el bloque del alias salvo que te lo pida.
3. BAJAS: Las bajas con más de ${env.HORAS_LIMITE_BAJA} hs de anticipación no tienen penalidad; con menos de ${env.HORAS_LIMITE_BAJA} hs suman 1 baja tardía en su historial. Usá \`dar_de_baja_jugador\` cuando confirme que se baja.
4. DERIVACIÓN A HUMANOS (\`derivar_a_humanos\`): Si te preguntan o piden CUALQUIER COSA que no puedas resolver con seguridad con tus herramientas o con los datos del partido (ej: devoluciones de plata, saldos a favor, si se suspende por lluvia/viento, descuentos, pagar sin seña, reclamos, objetos perdidos, torneos/alquileres privados, si está en \`lista_negra\`, o si pide hablar con los chicos/organizadores), LLAMÁ SIEMPRE a \`derivar_a_humanos\` y decile con calidez que vas a hablar con los chicos de Mi Potrero y ya le vamos a contestar por acá.

[ESTADO EN VIVO DEL PARTIDO EN BASE DE DATOS]
${contextoPartido}

[ESTADO EN VIVO DEL JUGADOR QUE TE ESCRIBE]
${contextoJugador}

[ÚLTIMOS 35 MENSAJES DEL GRUPO DE MI POTRERO]
${contextoGrupo}

[ÚLTIMOS 20 MENSAJES DE ESTE CHAT PRIVADO]
${contextoPrivado}`;

  const client = new GoogleGenAI({ apiKey });

  let enviarAliasSuelto = false;
  let mensajeParaGrupo: { grupoJid: string; texto: string } | undefined;

  async function ejecutarToolCall(
    name: string,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    try {
      if (name === 'anotar_jugador') {
        const nombre =
          (typeof args.nombre === 'string' && args.nombre.trim()) ||
          jugador?.nombre ||
          nombrePush ||
          'Jugador';
        const cantidadTotal = Math.min(
          14,
          Math.max(1, Number(args.cantidad_total || 1))
        );
        const nombresAcomp = Array.isArray(args.nombres_acompanantes)
          ? (args.nombres_acompanantes as unknown[])
              .map((x) => (typeof x === 'string' ? x.trim() : ''))
              .filter(Boolean)
          : [];

        const res = await inscribirJugador({
          telefono: params.telefono,
          whatsappLid: params.whatsappLid,
          nombre,
          nombreExplicit: true,
          claimCandidateNames: [nombre, nombrePush],
        });

        const nuevosAnotados: string[] = [];
        if (!res.yaEstabaInscripto) {
          nuevosAnotados.push(res.inscripcion.jugador.nombre);
        }

        const extraCount = Math.max(
          nombresAcomp.length,
          Math.max(0, cantidadTotal - 1)
        );
        let ultimoPartido = res.partido;
        for (let i = 0; i < extraCount; i++) {
          const nomInv = nombresAcomp[i] || `Amigo ${i + 1}`;
          const resInv = await inscribirJugador({
            partidoId: res.partido.id,
            telefono: `invitado_${Date.now()}_${i + 1}`,
            nombre: nomInv,
            nombreExplicit: true,
            anotadoPor: res.inscripcion.jugador.nombre,
          });
          nuevosAnotados.push(nomInv);
          ultimoPartido = resInv.partido;
        }

        if (
          (nuevosAnotados.length > 0 || res.inscripcion.estado_pago === 'pendiente') &&
          (yaNotificados === 0 || extraCount > 0)
        ) {
          enviarAliasSuelto = true;
          await incrementSenaNotifiedCount(
            res.partido.id,
            params.userKey,
            Math.max(1, nuevosAnotados.length)
          );
        }

        if (nuevosAnotados.length > 0 && targetGroupJid) {
          mensajeParaGrupo = {
            grupoJid: targetGroupJid,
            texto: `⚽ *${res.inscripcion.jugador.nombre}* se sumó desde privado (${nuevosAnotados.length === 1 ? `#${res.posicion}/${res.cuposTotales}` : `${nuevosAnotados.length} lugares`}):\n\n${formatearMensajePartido(ultimoPartido)}`,
          };
        }

        return {
          ok: true,
          ya_estaba_inscripto: res.yaEstabaInscripto,
          cupo_vinculado_a_lista: Boolean(res.reclamadoExistente),
          nuevos_anotados: nuevosAnotados,
          sena_total_a_transferir: formatearMonedaARS(
            env.MONTO_SENA * Math.max(1, nuevosAnotados.length)
          ),
          posicion: res.posicion,
          cupos_totales: res.cuposTotales,
          nombre_registrado: res.inscripcion.jugador.nombre,
          estado_pago: res.inscripcion.estado_pago,
          alias_enviado_en_burbuja_aparte: enviarAliasSuelto,
        };
      }

      if (name === 'anotar_amigo_invitado') {
        if (!partido) {
          return { ok: false, error: 'No hay partido abierto en este momento.' };
        }
        const nombreAmigo =
          (typeof args.nombre_amigo === 'string' && args.nombre_amigo.trim()) ||
          'Invitado';
        const anfitrion = jugador?.nombre || nombrePush;
        const etiquetaAmigo = anfitrion
          ? `${nombreAmigo} (inv. ${anfitrion})`
          : nombreAmigo;

        const res = await inscribirJugador({
          partidoId: partido.id,
          telefono: `invitado_${Date.now()}`,
          nombre: etiquetaAmigo,
          nombreExplicit: true,
        });

        enviarAliasSuelto = true;
        await incrementSenaNotifiedCount(partido.id, params.userKey, 1);

        if (targetGroupJid) {
          mensajeParaGrupo = {
            grupoJid: targetGroupJid,
            texto: `⚽ Se sumó *${res.inscripcion.jugador.nombre}* (#${res.posicion}/${res.cuposTotales}):\n\n${formatearMensajePartido(res.partido)}`,
          };
        }

        return {
          ok: true,
          posicion: res.posicion,
          cupos_totales: res.cuposTotales,
          nombre_registrado: res.inscripcion.jugador.nombre,
          alias_enviado_en_burbuja_aparte: true,
        };
      }

      if (name === 'dar_de_baja_jugador') {
        const res = await darDeBajaInscripcion({
          telefono: params.telefono,
          whatsappLid: params.whatsappLid,
        });

        if (targetGroupJid) {
          mensajeParaGrupo = {
            grupoJid: targetGroupJid,
            texto: `🔄 Se liberó un lugar en la lista (se bajó *${res.inscripcion.jugador.nombre}*):\n\n${formatearMensajePartido(res.partido)}`,
          };
        }

        return {
          ok: true,
          baja_confirmada: true,
          fue_baja_tardia: res.esBajaTardia,
          tenia_pago_aprobado: res.teniaPagoAprobado,
          cupos_ocupados_ahora: res.partido.metricas.cupos_ocupados,
          cupos_totales: res.partido.cupos,
        };
      }

      if (name === 'actualizar_nombre_jugador') {
        const nuevoNombre =
          typeof args.nuevo_nombre === 'string' ? args.nuevo_nombre.trim() : '';
        if (!nuevoNombre) {
          return { ok: false, error: 'Nombre vacío' };
        }
        if (jugador) {
          await actualizarJugador(jugador.id, { nombre: nuevoNombre });
          return { ok: true, nuevo_nombre: nuevoNombre };
        }
        return {
          ok: true,
          nota: 'Aún no está en CRM; usá este nombre cuando se anote con anotar_jugador.',
          nuevo_nombre: nuevoNombre,
        };
      }

      if (name === 'enviar_alias_copiable') {
        enviarAliasSuelto = true;
        if (partido) {
          await incrementSenaNotifiedCount(partido.id, params.userKey, 1);
        }
        return {
          ok: true,
          alias: env.ALIAS_PAGO,
          nota: 'Se enviará automáticamente una burbuja extra con el alias suelto debajo de tu respuesta.',
        };
      }

      if (name === 'derivar_a_humanos') {
        const motivo =
          (typeof args.motivo === 'string' && args.motivo.trim()) ||
          params.texto;
        const nombreMostrar =
          jugador?.nombre || nombrePush || params.telefono || 'Jugador';
        const telMostrar = params.telefono || params.whatsappLid || 'WhatsApp';

        await addEscalacionHumana({
          telefono: telMostrar,
          nombre: nombreMostrar,
          motivo,
          ultimoMensaje: params.texto,
        });

        await notifyAdminWhatsApp(
          `🙋‍♂️ *${env.BOT_NAME} derivó una consulta*\n• Jugador: *${nombreMostrar}* (${telMostrar})\n• Motivo: ${motivo}\n• Mensaje: _"${params.texto}"_`
        );

        return {
          ok: true,
          derivado_a_organizadores: true,
          instruccion:
            'Confirmale al jugador con calidez que ya le pasaste la consulta a los chicos de Mi Potrero y que en breve le vamos a contestar por acá.',
        };
      }

      return { ok: false, error: `Herramienta desconocida: ${name}` };
    } catch (err) {
      if (err instanceof DomainError) {
        return { ok: false, error: err.message, code: err.code };
      }
      console.error(`[Fulbi Tool Error: ${name}]`, err);
      return {
        ok: false,
        error: 'Ocurrió un error interno ejecutando la acción.',
      };
    }
  }

  interface FulbiInteractionStep {
    type: string;
    id?: string;
    name?: string;
    arguments?: Record<string, unknown>;
  }

  interface FulbiInteraction {
    id?: string;
    output_text?: string | null;
    steps?: FulbiInteractionStep[];
  }

  async function callInteractionWithTimeout(
    payload: Omit<
      Parameters<typeof client.interactions.create>[0],
      'model'
    > & {
      generation_config?: {
        temperature?: number;
        max_output_tokens?: number;
      };
    }
  ): Promise<FulbiInteraction> {
    const modelsToTry = Array.from(
      new Set([env.GEMINI_MODEL, 'gemini-3.5-flash-lite'])
    );
    let lastErr: unknown;

    for (const model of modelsToTry) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 10000);
      try {
        return (await client.interactions.create(
          { ...payload, model } as Parameters<typeof client.interactions.create>[0],
          { signal: ac.signal }
        )) as unknown as FulbiInteraction;
      } catch (err) {
        lastErr = err;
        console.warn(`[Fulbi IA] Falló modelo ${model}, probando fallback si existe:`, err);
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  }

  const prevId = getPreviousInteractionId(params.userKey);
  let interaction: FulbiInteraction;

  try {
    interaction = await callInteractionWithTimeout({
      system_instruction: systemInstruction,
      input: params.texto,
      tools: FULBI_TOOLS,
      generation_config: {
        temperature: 0.4,
        max_output_tokens: 700,
      },
      ...(prevId ? { previous_interaction_id: prevId } : {}),
    });
  } catch (firstErr) {
    // Si previous_interaction_id expiró (tier gratuito retiene 24h), reintentar limpio sin historial previo
    if (prevId) {
      lastInteractionByUser.delete(params.userKey);
      interaction = await callInteractionWithTimeout({
        system_instruction: systemInstruction,
        input: params.texto,
        tools: FULBI_TOOLS,
        generation_config: {
          temperature: 0.4,
          max_output_tokens: 700,
        },
      });
    } else {
      throw firstErr;
    }
  }

  // Resolver hasta 3 rondas de llamadas a herramientas (function_call -> function_result)
  for (let round = 0; round < 3; round++) {
    const steps: FulbiInteractionStep[] = interaction.steps ?? [];
    const functionCalls = steps.filter(
      (s): s is { type: 'function_call'; id: string; name: string; arguments?: Record<string, unknown> } =>
        s.type === 'function_call' && typeof s.id === 'string' && typeof s.name === 'string'
    );

    if (functionCalls.length === 0) break;

    const functionResults = [];
    for (const fc of functionCalls) {
      const resObj = await ejecutarToolCall(fc.name, fc.arguments ?? {});
      functionResults.push({
        type: 'function_result' as const,
        name: fc.name,
        call_id: fc.id,
        result: [{ type: 'text' as const, text: JSON.stringify(resObj) }],
      });
    }

    interaction = await callInteractionWithTimeout({
      system_instruction: systemInstruction,
      input: functionResults,
      tools: FULBI_TOOLS,
      generation_config: {
        temperature: 0.4,
        max_output_tokens: 700,
      },
      previous_interaction_id: interaction.id,
    });
  }

  saveInteractionId(params.userKey, interaction.id);

  const rawReply = interaction.output_text?.trim();
  if (!rawReply) {
    return null;
  }

  const textoLimpio = limpiarMarkdownWhatsApp(rawReply);
  const mensajesPrivados = [textoLimpio];
  if (enviarAliasSuelto) {
    mensajesPrivados.push(env.ALIAS_PAGO);
  }

  return {
    mensajesPrivados,
    ...(mensajeParaGrupo ? { mensajeParaGrupo } : {}),
  };
}
