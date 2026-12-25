import type {
  BotStatusDTO,
  CreatePartidoInput,
  EscalacionDTO,
  EtiquetaJugador,
  FormatoJuego,
  InscribirManualInput,
  InscripcionDTO,
  JugadorDTO,
  PartidoDTO,
  PartidoDetalleDTO,
  ReviewPagoInput,
  UpdateJugadorInput,
  UpdatePartidoInput,
} from '@mi-potrero/shared';

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/proxy/${path.replace(/^\//, '')}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    cache: 'no-store',
  });

  if (res.status === 401 && typeof window !== 'undefined') {
    window.location.href = '/login';
    throw new Error('Sesión expirada');
  }

  const payload = (await res.json().catch(() => ({}))) as {
    data?: T;
    error?: string;
  };

  if (!res.ok) {
    throw new Error(payload.error || `Error HTTP ${res.status}`);
  }

  return payload.data as T;
}

export function resolveComprobanteProxyUrl(comprobanteUrl: string | null): string | null {
  if (!comprobanteUrl) return null;
  if (comprobanteUrl.startsWith('/api/')) {
    return `/api/proxy/${comprobanteUrl.slice('/api/'.length)}`;
  }
  return comprobanteUrl;
}

export const api = {
  getBotStatus: () => apiFetch<BotStatusDTO>('bot/status'),
  setFulbiAiKey: (apiKey: string) =>
    apiFetch<BotStatusDTO>('bot/ai-key', {
      method: 'POST',
      body: JSON.stringify({ apiKey }),
    }),
  listarEscalaciones: () => apiFetch<EscalacionDTO[]>('bot/escalations'),
  resolverEscalacion: (id: string) =>
    apiFetch<{ ok: boolean }>(`bot/escalations/${id}`, {
      method: 'DELETE',
    }),
  getBotGroups: () =>
    apiFetch<{
      activeGroupJid: string | null;
      groups: Array<{ id: string; subject: string; size: number }>;
    }>('bot/groups'),
  setBotActiveGroup: (groupJid: string) =>
    apiFetch<BotStatusDTO>('bot/active-group', {
      method: 'POST',
      body: JSON.stringify({ groupJid }),
    }),
  getBotDebug: () =>
    apiFetch<{
      activeGroupJid: string | null;
      events: Array<{
        at: string;
        event: string;
        remoteJid?: string;
        fromMe?: boolean;
        textPreview?: string;
        note?: string;
      }>;
      groupContext: Array<{
        senderName: string;
        isFromBot: boolean;
        text: string;
        timestampIso: string;
      }>;
    }>('bot/debug'),
  auditarPagosPrivados: () =>
    apiFetch<{
      chatsEscaneados: number;
      autoConfirmados: Array<{ nombre: string; motivo: string }>;
      marcadosPorRevisar: Array<{ nombre: string; detalle: string }>;
      pendientesTotal: number;
      pagadosTotal: number;
      cuposTotales: number;
    }>('bot/auditar-pagos', {
      method: 'POST',
    }),

  listarPartidos: () => apiFetch<PartidoDTO[]>('partidos'),
  obtenerPartido: (id: string) => apiFetch<PartidoDetalleDTO>(`partidos/${id}`),
  crearPartido: (input: CreatePartidoInput) =>
    apiFetch<PartidoDetalleDTO>('partidos', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  actualizarPartido: (id: string, input: UpdatePartidoInput) =>
    apiFetch<PartidoDetalleDTO>(`partidos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  finalizarPartido: (id: string) =>
    apiFetch<PartidoDetalleDTO>(`partidos/${id}/finalizar`, {
      method: 'POST',
    }),
  inscribirManual: (partidoId: string, input: InscribirManualInput) =>
    apiFetch<{ inscripcion: InscripcionDTO; partido: PartidoDetalleDTO }>(
      `partidos/${partidoId}/inscribir`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    ),
  importarLista: (partidoId: string, texto: string) =>
    apiFetch<{ cargados: number; partido: PartidoDetalleDTO }>(
      `partidos/${partidoId}/importar-lista`,
      {
        method: 'POST',
        body: JSON.stringify({ texto }),
      }
    ),

  revisarPago: (inscripcionId: string, input: ReviewPagoInput) =>
    apiFetch<InscripcionDTO>(`inscripciones/${inscripcionId}/pago`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  darDeBaja: (inscripcionId: string, sinPenalidad = false) =>
    apiFetch<{ inscripcion: InscripcionDTO; partido: PartidoDetalleDTO }>(
      `inscripciones/${inscripcionId}/baja`,
      {
        method: 'POST',
        body: JSON.stringify({ sinPenalidad }),
      }
    ),

  listarJugadores: (params?: {
    formato?: FormatoJuego | '';
    etiqueta?: EtiquetaJugador | '';
    confiabilidadMin?: number;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.formato) qs.set('formato', params.formato);
    if (params?.etiqueta) qs.set('etiqueta', params.etiqueta);
    if (params?.confiabilidadMin !== undefined) {
      qs.set('confiabilidadMin', String(params.confiabilidadMin));
    }
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    const query = qs.toString();
    return apiFetch<JugadorDTO[]>(`jugadores${query ? `?${query}` : ''}`);
  },
  actualizarJugador: (id: string, input: UpdateJugadorInput) =>
    apiFetch<JugadorDTO>(`jugadores/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
};
