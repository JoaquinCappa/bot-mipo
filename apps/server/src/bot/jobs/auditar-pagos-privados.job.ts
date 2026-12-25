import { env } from '../../config/env.js';
import { prisma } from '../../db/prisma.js';
import {
  reclamarSlotInvitadoSiCoincide,
  revisarPagoInscripcion,
} from '../../modules/inscripciones/inscripciones.service.js';
import { buscarJugadorPorIdentidad } from '../../modules/jugadores/jugadores.service.js';
import { notifyAdminWhatsApp } from '../../modules/notifications/whatsapp.notifier.js';
import { obtenerPartidoActivoDetalle } from '../../modules/partidos/partidos.service.js';
import { normalizarLid, normalizarTelefono } from '../../utils/phone.js';
import {
  getRecentChatContext,
  type ChatContextEntry,
} from '../context/chat-context.js';
import { ensureAuthKvTable } from '../postgres-auth-state.js';

const LAST_AUDIT_KEY = 'sys:last_dm_audit_at';
const MEDIA_MARKER_REGEX = /\[Adjunto comprobante/i;
const PAYMENT_KEYWORD_REGEX =
  /\b(?:se[ñn]a|3000|3\.000|transfer|alias|mi\.potrero|comprobante|pagu[eé]|cbu|cvu|mercado\s*pago|mp\b|envi[eé]|mand[eé]|captura|ah[ií]\s+va|ya\s+est[aá]|listo\s+el\s+pago)\b/i;

const ADMIN_CONFIRMA_REGEX =
  /^(?:(?:che|hola|dale|si+|sí+|bueno|de\s+una|oka+|ok|joya+|joyita|listo|recibido|recibida|confirmado|confirmada|anotado|anotada|perfecto|genial|piola|b[aá]rbaro|buen[ií]simo|tremendo|crack|fen[oó]meno|gracias+|graciass+|mil\s+gracias|hermano|capo|amigo)[,!.\s✅👍👌🙌✔️⚽]*)+$/i;

const ADMIN_NEGATIVO_REGEX =
  /\b(?:no\b|falta|falt[oó]|todav[ií]a|despu[eé]s|ma[ñn]ana|cuando|cu[aá]ndo|pero|rechaz|mal|error|av[ií]same|sin\s+se[ñn]a)\b|\?/i;

let schedulerTimer: NodeJS.Timeout | null = null;
let auditRunning = false;

export function esMensajeConfirmacionAdminPago(texto: string): boolean {
  const clean = texto.trim();
  if (!clean || clean.length > 70) return false;
  if (ADMIN_NEGATIVO_REGEX.test(clean)) return false;

  if (/^[✅👍👌🙌✔️]+$/u.test(clean)) {
    return true;
  }

  return (
    ADMIN_CONFIRMA_REGEX.test(clean) &&
    /(?:joya|joyita|listo|recibid|confirmad|anotad|perfecto|genial|piola|b[aá]rbaro|buen[ií]simo|dale|gracias|de\s+una|ok|✅|👍|👌|🙌|✔️)/i.test(
      clean
    )
  );
}

export function analizarContextoDmPago(messages: ChatContextEntry[]): {
  tieneEvidenciaPago: boolean;
  adminConfirmoDespues: boolean;
  ultimoMensajeAdminConfirmacion: string | null;
  playerSenderName: string | null;
  evidenciaRecienteIndex: number;
} {
  let evidenciaIdx = -1;
  let adminConfirmIdx = -1;
  let ultimoMensajeAdminConfirmacion: string | null = null;
  let playerSenderName: string | null = null;

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (!m.isFromBot && !m.isFromAdmin) {
      if (
        m.senderName &&
        !['Jugador', 'Mi Potrero'].includes(m.senderName)
      ) {
        playerSenderName = m.senderName;
      }
      if (
        MEDIA_MARKER_REGEX.test(m.text) ||
        /\b(?:transfer|pagu[eé]|comprobante|envi[eé]|mand[eé]|captura|ah[ií]\s+va|ya\s+pas[eé])\b/i.test(
          m.text
        )
      ) {
        evidenciaIdx = i;
      }
    } else if (m.isFromAdmin) {
      if (PAYMENT_KEYWORD_REGEX.test(m.text) && evidenciaIdx === -1) {
        // Admin le pidió/mencionó la seña; queda contexto abierto
        evidenciaIdx = i;
      }
      if (
        evidenciaIdx !== -1 &&
        i > evidenciaIdx &&
        esMensajeConfirmacionAdminPago(m.text)
      ) {
        adminConfirmIdx = i;
        ultimoMensajeAdminConfirmacion = m.text;
      }
    }
  }

  return {
    tieneEvidenciaPago:
      evidenciaIdx !== -1 ||
      messages.some(
        (m) => MEDIA_MARKER_REGEX.test(m.text) || PAYMENT_KEYWORD_REGEX.test(m.text)
      ),
    adminConfirmoDespues:
      adminConfirmIdx !== -1 && adminConfirmIdx > evidenciaIdx,
    ultimoMensajeAdminConfirmacion,
    playerSenderName,
    evidenciaRecienteIndex: evidenciaIdx,
  };
}

/**
 * Cuando el admin (Mi Potrero) contesta en privado "joya", "listo", "recibido", "✅", etc.,
 * confirma automáticamente la seña del jugador si esa conversación tiene contexto de pago/comprobante.
 */
export async function intentarConfirmarPagoPorAdminEnPrivado(params: {
  dmKey: string;
  telefono: string | null;
  whatsappLid: string | null;
  pushName: string | null;
  textoAdmin: string;
}): Promise<{ confirmado: boolean; jugadorNombre?: string }> {
  if (!esMensajeConfirmacionAdminPago(params.textoAdmin)) {
    return { confirmado: false };
  }

  const partido = await obtenerPartidoActivoDetalle();
  if (!partido) return { confirmado: false };

  let jugador = await buscarJugadorPorIdentidad({
    telefono: params.telefono,
    whatsappLid: params.whatsappLid,
  });

  const recentDm = await getRecentChatContext(params.dmKey, 15);
  const analysis = analizarContextoDmPago(recentDm);

  if (!jugador) {
    const claimed = await reclamarSlotInvitadoSiCoincide({
      partidoId: partido.id,
      telefono: params.telefono,
      whatsappLid: params.whatsappLid,
      nombresCandidatos: [params.pushName, analysis.playerSenderName],
    });
    if (claimed) {
      jugador = await buscarJugadorPorIdentidad({
        telefono: params.telefono,
        whatsappLid: params.whatsappLid,
      });
    }
  }

  if (!jugador) return { confirmado: false };

  const insc = partido.inscripciones.find((i) => i.jugador_id === jugador!.id);
  if (!insc || insc.estado_pago === 'pagado') {
    return { confirmado: false };
  }

  // Requerir que esté por revisar O que en la charla reciente hayan hablado de seña/transferencia/comprobante
  if (insc.estado_pago !== 'por_revisar' && !analysis.tieneEvidenciaPago) {
    return { confirmado: false };
  }

  await revisarPagoInscripcion(
    insc.id,
    { accion: 'aprobar' },
    { silentPlayerNotify: true }
  );

  // Si además este jugador anotó acompañantes que enviaron seña múltiple o están por_revisar, confirmarlos también
  const mencionaMultiples = recentDm.some((m) =>
    /\b(?:x\s*persona|los\s*\d+|ambos|lugares|se[ñn]as|6000|6\.000|9000|9\.000)\b/i.test(
      m.text
    )
  );
  const invitadosDelMismo = partido.inscripciones.filter(
    (other) =>
      other.id !== insc.id &&
      other.estado_pago !== 'pagado' &&
      other.anotado_por &&
      other.anotado_por.toLowerCase() === jugador!.nombre.toLowerCase() &&
      (other.estado_pago === 'por_revisar' || mencionaMultiples)
  );

  for (const extra of invitadosDelMismo) {
    await revisarPagoInscripcion(
      extra.id,
      { accion: 'aprobar' },
      { silentPlayerNotify: true }
    );
  }

  return { confirmado: true, jugadorNombre: jugador.nombre };
}

export interface ResultadoAuditoriaPagos {
  partidoId: string | null;
  chatsEscaneados: number;
  autoConfirmados: Array<{ nombre: string; motivo: string }>;
  marcadosPorRevisar: Array<{ nombre: string; detalle: string }>;
  pendientesTotal: number;
  pagadosTotal: number;
  cuposTotales: number;
  ejecutadoAt: string;
}

/**
 * Escanea todas las conversaciones privadas almacenadas buscando pagos/comprobantes
 * y confirmaciones del admin ("joya", "listo", etc.) para mantener el tablero al día.
 */
export async function auditarPagosPrivados(options?: {
  notificarAdmin?: boolean;
  origin?: 'cron' | 'manual';
  ownPhone?: string | null;
}): Promise<ResultadoAuditoriaPagos> {
  const ahoraIso = new Date().toISOString();
  const partido = await obtenerPartidoActivoDetalle();

  if (!partido) {
    return {
      partidoId: null,
      chatsEscaneados: 0,
      autoConfirmados: [],
      marcadosPorRevisar: [],
      pendientesTotal: 0,
      pagadosTotal: 0,
      cuposTotales: 0,
      ejecutadoAt: ahoraIso,
    };
  }

  await ensureAuthKvTable();
  const rows = await prisma.$queryRaw<Array<{ key: string; value: string }>>`
    SELECT key, value FROM _sys_kv_store
    WHERE key LIKE 'ctx:%'
      AND key NOT LIKE '%@g.us'
  `;

  const ownClean = options?.ownPhone ? normalizarTelefono(options.ownPhone) : '';
  const autoConfirmados: Array<{ nombre: string; motivo: string }> = [];
  const marcadosPorRevisar: Array<{ nombre: string; detalle: string }> = [];
  let chatsEscaneados = 0;

  for (const row of rows) {
    const dmKey = row.key.slice(4);
    if (!dmKey || (ownClean && normalizarTelefono(dmKey) === ownClean)) {
      continue;
    }

    let messages: ChatContextEntry[] = [];
    try {
      messages = JSON.parse(row.value) as ChatContextEntry[];
    } catch {
      continue;
    }
    if (!Array.isArray(messages) || messages.length === 0) continue;

    chatsEscaneados++;
    const analysis = analizarContextoDmPago(messages);
    if (!analysis.tieneEvidenciaPago) continue;

    const isLid = dmKey.endsWith('@lid');
    const tel = isLid ? null : normalizarTelefono(dmKey);
    const lid = isLid ? normalizarLid(dmKey) : null;

    let jugador = await buscarJugadorPorIdentidad({
      telefono: tel,
      whatsappLid: lid,
    });

    if (!jugador && analysis.playerSenderName) {
      const claimed = await reclamarSlotInvitadoSiCoincide({
        partidoId: partido.id,
        telefono: tel,
        whatsappLid: lid,
        nombresCandidatos: [analysis.playerSenderName],
      });
      if (claimed) {
        jugador = await buscarJugadorPorIdentidad({
          telefono: tel,
          whatsappLid: lid,
        });
      }
    }

    if (!jugador) continue;

    const insc = partido.inscripciones.find((i) => i.jugador_id === jugador!.id);
    if (!insc || insc.estado_pago === 'pagado') continue;

    if (analysis.adminConfirmoDespues) {
      await revisarPagoInscripcion(
        insc.id,
        { accion: 'aprobar' },
        { silentPlayerNotify: true }
      );
      autoConfirmados.push({
        nombre: jugador.nombre,
        motivo: analysis.ultimoMensajeAdminConfirmacion || 'joya',
      });
    } else if (
      insc.estado_pago === 'pendiente' &&
      messages.some(
        (m) =>
          !m.isFromBot &&
          !m.isFromAdmin &&
          (MEDIA_MARKER_REGEX.test(m.text) ||
            /\b(?:ya\s+(?:transfer|pagu)|ac[aá]\s+(?:est[aá]|ten[eé]s)|envi[eé]\s+(?:el\s+)?comprobante)\b/i.test(
              m.text
            ))
      )
    ) {
      await prisma.inscripcion.update({
        where: { id: insc.id },
        data: { estado_pago: 'por_revisar' },
      });
      marcadosPorRevisar.push({
        nombre: jugador.nombre,
        detalle: 'Mandó comprobante/aviso en privado y espera tu "joya"',
      });
    } else if (insc.estado_pago === 'por_revisar') {
      marcadosPorRevisar.push({
        nombre: jugador.nombre,
        detalle: 'Comprobante en revisión esperando tu "joya"',
      });
    }
  }

  await prisma.$executeRaw`
    INSERT INTO _sys_kv_store (key, value, updated_at)
    VALUES (${LAST_AUDIT_KEY}, ${ahoraIso}, NOW())
    ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value,
          updated_at = NOW()
  `;

  const partidoActualizado = await obtenerPartidoActivoDetalle();
  const pendientesTotal = partidoActualizado?.metricas.pendientes_count ?? 0;
  const pagadosTotal = partidoActualizado?.metricas.pagados_count ?? 0;
  const cuposTotales = partidoActualizado?.cupos ?? partido.cupos;

  if (options?.notificarAdmin) {
    const lineas: string[] = [
      `🔎 *Revisión diaria de señas — ${env.BOT_NAME}*`,
      `📊 Confirmados: *${pagadosTotal}/${cuposTotales}* | Faltan señar: *${pendientesTotal}*`,
    ];

    if (autoConfirmados.length > 0) {
      lineas.push(
        '',
        `✅ *Confirmados automáticamente por tu ok (${autoConfirmados.length}):*`,
        ...autoConfirmados.map((a) => `• ${a.nombre} (_"${a.motivo}"_)`)
      );
    }

    if (marcadosPorRevisar.length > 0) {
      lineas.push(
        '',
        `🧾 *Esperando tu "joya" en privado (${marcadosPorRevisar.length}):*`,
        ...marcadosPorRevisar.map((m) => `• ${m.nombre}: ${m.detalle}`)
      );
    }

    if (
      options.origin === 'manual' ||
      autoConfirmados.length > 0 ||
      marcadosPorRevisar.length > 0
    ) {
      await notifyAdminWhatsApp(lineas.join('\n')).catch(() => {});
    }
  }

  return {
    partidoId: partido.id,
    chatsEscaneados,
    autoConfirmados,
    marcadosPorRevisar,
    pendientesTotal,
    pagadosTotal,
    cuposTotales,
    ejecutadoAt: ahoraIso,
  };
}

/**
 * Ejecuta automáticamente la revisión de pagos en privados una vez cada 24 horas.
 */
export function iniciarSchedulerAuditoriaPagosDiaria(
  getOwnPhone: () => string | null
): void {
  if (schedulerTimer) return;

  const checkAndRun = async () => {
    if (auditRunning) return;
    auditRunning = true;
    try {
      await ensureAuthKvTable();
      const rows = await prisma.$queryRaw<Array<{ value: string }>>`
        SELECT value FROM _sys_kv_store WHERE key = ${LAST_AUDIT_KEY} LIMIT 1
      `;
      const lastIso = rows[0]?.value;
      const lastMs = lastIso ? new Date(lastIso).getTime() : 0;
      const hoursSince = (Date.now() - lastMs) / 3600000;

      if (!lastIso || Number.isNaN(lastMs) || hoursSince >= 23.5) {
        await auditarPagosPrivados({
          notificarAdmin: true,
          origin: 'cron',
          ownPhone: getOwnPhone(),
        });
      }
    } catch (err) {
      console.error('[AuditoriaPagosDiaria] Error:', err);
    } finally {
      auditRunning = false;
    }
  };

  // Primer chequeo 45s después de conectar, luego cada 30 minutos
  setTimeout(() => {
    void checkAndRun();
  }, 45000);

  schedulerTimer = setInterval(() => {
    void checkAndRun();
  }, 30 * 60 * 1000);
}
