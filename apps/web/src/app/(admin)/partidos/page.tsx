'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  BellRing,
  CalendarPlus,
  Check,
  CheckCircle2,
  Copy,
  MapPin,
  MessageCircle,
  RefreshCw,
} from 'lucide-react';
import type {
  CreatePartidoInput,
  EscalacionDTO,
  InscripcionDTO,
  PartidoDTO,
  PartidoDetalleDTO,
} from '@mi-potrero/shared';
import { api } from '@/lib/api';
import {
  buildWhatsAppLink,
  formatARS,
  formatFechaHora,
} from '@/lib/format';
import { PartidoKpiCards } from '@/components/partidos/PartidoKpiCards';
import { InscriptosTable } from '@/components/partidos/InscriptosTable';
import { ComprobanteModal } from '@/components/partidos/ComprobanteModal';
import { NuevoPartidoModal } from '@/components/partidos/NuevoPartidoModal';

export default function PartidosDashboardPage() {
  const [partidos, setPartidos] = useState<PartidoDTO[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<PartidoDetalleDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modalComprobante, setModalComprobante] =
    useState<InscripcionDTO | null>(null);
  const [modalNuevoOpen, setModalNuevoOpen] = useState(false);
  const [modalImportarOpen, setModalImportarOpen] = useState(false);
  const [textoImportar, setTextoImportar] = useState('');
  const [importando, setImportando] = useState(false);
  const [auditandoPagos, setAuditandoPagos] = useState(false);
  const [auditMensaje, setAuditMensaje] = useState<string | null>(null);
  const [listaCopiada, setListaCopiada] = useState(false);
  const [escalaciones, setEscalaciones] = useState<EscalacionDTO[]>([]);

  async function handleAuditarPagos() {
    setAuditandoPagos(true);
    setAuditMensaje(null);
    try {
      const r = await api.auditarPagosPrivados();
      setAuditMensaje(
        `Revisión completa: ${r.chatsEscaneados} chats revisados · ${r.autoConfirmados.length} confirmados por tu "joya" · ${r.marcadosPorRevisar.length} esperando tu ok · Pagados: ${r.pagadosTotal}/${r.cuposTotales}`
      );
      await cargarListadoYDetalle(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error auditando señas');
    } finally {
      setAuditandoPagos(false);
    }
  }

  async function handleImportarLista(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId || !textoImportar.trim()) return;
    setImportando(true);
    try {
      await api.importarLista(selectedId, textoImportar);
      setTextoImportar('');
      setModalImportarOpen(false);
      await cargarListadoYDetalle(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error importando lista');
    } finally {
      setImportando(false);
    }
  }

  function handleCopiarListaWhatsApp() {
    if (!detalle) return;
    const lineas: string[] = [];
    for (let i = 0; i < detalle.cupos; i++) {
      const insc = detalle.inscripciones[i];
      if (insc) {
        const icon =
          insc.estado_pago === 'pagado'
            ? ' ✅'
            : insc.estado_pago === 'por_revisar'
              ? ' 🧾'
              : ' ⏳';
        lineas.push(`${i + 1}. ${insc.jugador.nombre}${icon}`);
      } else {
        lineas.push(`${i + 1}. `);
      }
    }

    const texto = [
      `⚽ *MI POTRERO — ${detalle.formato}*`,
      `🏟️ ${detalle.cancha}`,
      `📅 ${formatFechaHora(detalle.fecha_hora)}`,
      `💰 ${formatARS(detalle.precio_jugador)} _(seña $3.000 al alias mi.potrero)_`,
      '',
      ...lineas,
      '',
      '_Copiá la lista, anotate en un número libre y enviala._',
    ].join('\n');

    void navigator.clipboard.writeText(texto);
    setListaCopiada(true);
    setTimeout(() => setListaCopiada(false), 2500);
  }

  const cargarListadoYDetalle = useCallback(
    async (preferId?: string | null) => {
      try {
        setError(null);
        const [lista, escList] = await Promise.all([
          api.listarPartidos(),
          api.listarEscalaciones().catch(() => [] as EscalacionDTO[]),
        ]);
        setPartidos(lista);
        setEscalaciones(escList);

        if (lista.length === 0) {
          setSelectedId(null);
          setDetalle(null);
          setLoading(false);
          return;
        }

        const activo = lista.find(
          (p) => p.estado === 'abierto' || p.estado === 'completo'
        );
        const targetId =
          preferId && lista.some((p) => p.id === preferId)
            ? preferId
            : activo?.id ?? lista[0]!.id;

        setSelectedId(targetId);
        const det = await api.obtenerPartido(targetId);
        setDetalle(det);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'No se pudieron cargar los partidos'
        );
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void cargarListadoYDetalle();
  }, [cargarListadoYDetalle]);

  // Refresco liviano cada 8s para reflejar !voy, !baja y comprobantes entrantes por WhatsApp
  useEffect(() => {
    if (!selectedId) return;
    const timer = setInterval(() => {
      void cargarListadoYDetalle(selectedId);
    }, 8000);
    return () => clearInterval(timer);
  }, [selectedId, cargarListadoYDetalle]);

  async function handleSelectPartido(id: string) {
    setSelectedId(id);
    setLoading(true);
    await cargarListadoYDetalle(id);
  }

  async function handleApprove(inscripcionId: string) {
    setBusyId(inscripcionId);
    try {
      await api.revisarPago(inscripcionId, { accion: 'aprobar' });
      await cargarListadoYDetalle(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al aprobar pago');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(inscripcionId: string, motivo?: string) {
    setBusyId(inscripcionId);
    try {
      await api.revisarPago(inscripcionId, { accion: 'rechazar', motivo });
      await cargarListadoYDetalle(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al rechazar pago');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRemove(inscripcionId: string) {
    if (!window.confirm('¿Dar de baja a este jugador liberando su cupo?')) {
      return;
    }
    setBusyId(inscripcionId);
    try {
      await api.darDeBaja(inscripcionId, false);
      await cargarListadoYDetalle(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al dar de baja');
    } finally {
      setBusyId(null);
    }
  }

  async function handleManualAdd(telefono: string, nombre: string) {
    if (!selectedId) return;
    await api.inscribirManual(selectedId, { telefono, nombre });
    await cargarListadoYDetalle(selectedId);
  }

  async function handleCrearPartido(input: CreatePartidoInput) {
    const creado = await api.crearPartido(input);
    await cargarListadoYDetalle(creado.id);
  }

  async function handleResolverEscalacion(id: string) {
    await api.resolverEscalacion(id);
    setEscalaciones((prev) => prev.filter((e) => e.id !== id));
  }

  async function handleEditarCostoTurno() {
    if (!detalle) return;
    const raw = window.prompt(
      'Ingresá el costo total de alquiler del turno (ARS):',
      String(detalle.costo_turno)
    );
    if (raw === null) return;
    const nuevoCosto = Number(raw.replace(/\./g, '').trim());
    if (Number.isNaN(nuevoCosto) || nuevoCosto < 0) {
      window.alert('Ingresá un monto válido.');
      return;
    }
    try {
      await api.actualizarPartido(detalle.id, { costo_turno: nuevoCosto });
      await cargarListadoYDetalle(detalle.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al actualizar costo');
    }
  }

  async function handleFinalizarPartido() {
    if (!detalle) return;
    if (
      !window.confirm(
        '¿Finalizar partido y sumar +1 asistencia a todos los jugadores inscriptos?'
      )
    ) {
      return;
    }
    try {
      await api.finalizarPartido(detalle.id);
      await cargarListadoYDetalle(detalle.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al finalizar partido');
    }
  }

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Tablero de Partidos
          </h1>
          <p className="text-sm text-slate-500">
            Control en vivo de inscripciones del bot, auditoría de transferencias y rentabilidad del turno.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => cargarListadoYDetalle(selectedId)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium px-3.5 py-2 text-xs shadow-sm"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Actualizar
          </button>
          <button
            type="button"
            onClick={() => setModalNuevoOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-4 py-2 text-xs shadow-sm transition-colors"
          >
            <CalendarPlus className="h-4 w-4" />
            Nuevo Partido
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {auditMensaje && (
        <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-medium text-emerald-800 flex items-center justify-between gap-2">
          <span>{auditMensaje}</span>
          <button
            type="button"
            onClick={() => setAuditMensaje(null)}
            className="text-emerald-700 font-bold hover:underline"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* Alertas de conversaciones que Fulbi derivó a los organizadores */}
      {escalaciones.length > 0 && (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 shadow-sm space-y-2.5">
          <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
            <BellRing className="h-4 w-4 text-amber-600" />
            Fulbi derivó {escalaciones.length}{' '}
            {escalaciones.length === 1 ? 'consulta' : 'consultas'} para responder nosotros:
          </div>
          <div className="divide-y divide-amber-200/70 text-xs">
            {escalaciones.map((esc) => {
              const waUrl = buildWhatsAppLink(esc.telefono);
              return (
                <div
                  key={esc.id}
                  className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div>
                    <span className="font-bold text-slate-900">{esc.nombre}</span>{' '}
                    <span className="text-slate-500">({esc.telefono})</span> —{' '}
                    <span className="font-medium text-amber-900">{esc.motivo}</span>
                    <div className="text-slate-600 italic mt-0.5">
                      &ldquo;{esc.ultimoMensaje}&rdquo;
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {waUrl && (
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-3 py-1.5"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        Responder en WhatsApp
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => handleResolverEscalacion(esc.id)}
                      className="rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-semibold px-3 py-1.5"
                    >
                      Ya le contestamos
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Selector de partido y barra de estado */}
      {partidos.length > 0 && detalle && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1">
            <select
              value={selectedId ?? ''}
              onChange={(e) => handleSelectPartido(e.target.value)}
              className="rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-semibold text-slate-900 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {partidos.map((p) => (
                <option key={p.id} value={p.id}>
                  [{p.formato}] {formatFechaHora(p.fecha_hora)} — {p.cancha} (
                  {p.estado.toUpperCase()})
                </option>
              ))}
            </select>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-potrero-900 text-white font-bold">
                {detalle.formato}
              </span>
              <span
                className={`inline-flex items-center px-2.5 py-1 rounded-lg font-semibold uppercase ${
                  detalle.estado === 'abierto'
                    ? 'bg-emerald-100 text-emerald-800'
                    : detalle.estado === 'completo'
                      ? 'bg-amber-100 text-amber-800'
                      : detalle.estado === 'finalizado'
                        ? 'bg-slate-200 text-slate-700'
                        : 'bg-rose-100 text-rose-700'
                }`}
              >
                {detalle.estado}
              </span>
              <span className="inline-flex items-center gap-1 text-slate-600">
                <MapPin className="h-3.5 w-3.5 text-slate-400" />
                {detalle.cancha}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopiarListaWhatsApp}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-semibold px-3.5 py-2 text-xs transition-colors"
            >
              {listaCopiada ? (
                <>
                  <Check className="h-4 w-4 text-emerald-600" />
                  ¡Lista copiada!
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4 text-emerald-600" />
                  Copiar lista para el grupo
                </>
              )}
            </button>

            {(detalle.estado === 'abierto' || detalle.estado === 'completo') && (
              <button
                type="button"
                onClick={() => setModalImportarOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold px-3.5 py-2 text-xs transition-colors"
              >
                Pegar lista del grupo
              </button>
            )}

            {(detalle.estado === 'abierto' || detalle.estado === 'completo') && (
              <button
                type="button"
                disabled={auditandoPagos}
                onClick={handleAuditarPagos}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-white hover:bg-emerald-50 text-emerald-800 font-semibold px-3.5 py-2 text-xs transition-colors disabled:opacity-60"
              >
                {auditandoPagos ? 'Revisando...' : 'Revisar señas en privados'}
              </button>
            )}

            {(detalle.estado === 'abierto' || detalle.estado === 'completo') && (
              <button
                type="button"
                onClick={handleFinalizarPartido}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-slate-900 hover:bg-slate-800 text-white font-semibold px-3.5 py-2 text-xs transition-colors"
              >
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                Finalizar turno y sumar asistencias
              </button>
            )}
          </div>
        </div>
      )}

      {loading && !detalle ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-500">
          Cargando tablero del partido...
        </div>
      ) : !detalle ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
          <p className="text-base font-semibold text-slate-800">
            No hay partidos registrados todavía
          </p>
          <p className="text-xs text-slate-500">
            Creá el primer turno para que los jugadores puedan consultar{' '}
            <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">
              !partido
            </code>{' '}
            y anotarse con{' '}
            <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">
              !voy
            </code>
            .
          </p>
          <button
            type="button"
            onClick={() => setModalNuevoOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-4 py-2 text-xs"
          >
            <CalendarPlus className="h-4 w-4" />
            Crear primer partido
          </button>
        </div>
      ) : (
        <>
          <PartidoKpiCards
            partido={detalle}
            onEditCostoTurno={handleEditarCostoTurno}
          />
          <InscriptosTable
            partido={detalle}
            busyId={busyId}
            onApprove={handleApprove}
            onReject={handleReject}
            onRemove={handleRemove}
            onViewComprobante={(insc) => setModalComprobante(insc)}
            onManualAdd={handleManualAdd}
          />
        </>
      )}

      <ComprobanteModal
        inscripcion={modalComprobante}
        onClose={() => setModalComprobante(null)}
        onApprove={handleApprove}
        onReject={handleReject}
      />

      <NuevoPartidoModal
        open={modalNuevoOpen}
        onClose={() => setModalNuevoOpen(false)}
        onCreate={handleCrearPartido}
      />

      {modalImportarOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleImportarLista}
            className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4"
          >
            <h3 className="font-bold text-slate-900 text-base">
              Pegar lista del grupo para cargar jugadores
            </h3>
            <p className="text-xs text-slate-600">
              Pegá acá la lista de WhatsApp (ej: 1. Joaco, 2. Mati...) o un nombre por línea para cargar de golpe a los que ya estaban anotados antes de conectar el bot:
            </p>
            <textarea
              required
              rows={8}
              value={textoImportar}
              onChange={(e) => setTextoImportar(e.target.value)}
              placeholder={"1. Joaco\n2. Mati\n3. Lucas"}
              className="w-full rounded-xl border border-slate-300 p-3 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalImportarOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={importando}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {importando ? 'Cargando...' : 'Cargar jugadores'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
