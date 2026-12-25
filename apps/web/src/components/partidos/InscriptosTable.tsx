'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Eye,
  MessageCircle,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import type { EstadoPago, InscripcionDTO, PartidoDetalleDTO } from '@mi-potrero/shared';
import {
  buildWhatsAppLink,
  formatFechaHora,
  formatTelefonoDisplay,
} from '@/lib/format';

interface InscriptosTableProps {
  partido: PartidoDetalleDTO;
  busyId: string | null;
  onApprove: (inscripcionId: string) => Promise<void>;
  onReject: (inscripcionId: string, motivo?: string) => Promise<void>;
  onRemove: (inscripcionId: string) => Promise<void>;
  onViewComprobante: (inscripcion: InscripcionDTO) => void;
  onManualAdd: (telefono: string, nombre: string) => Promise<void>;
}

function PagoBadge({ estado }: { estado: EstadoPago }) {
  if (estado === 'pagado') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
        <Check className="h-3.5 w-3.5" /> Pagado
      </span>
    );
  }
  if (estado === 'por_revisar') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-300">
        <Eye className="h-3.5 w-3.5" /> Por revisar
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-700">
      <Clock className="h-3.5 w-3.5" /> Pendiente
    </span>
  );
}

export function InscriptosTable({
  partido,
  busyId,
  onApprove,
  onReject,
  onRemove,
  onViewComprobante,
  onManualAdd,
}: InscriptosTableProps) {
  const [showAddRow, setShowAddRow] = useState(false);
  const [nuevoNombre, setNuevoNombre] = useState('');
  const [nuevoTelefono, setNuevoTelefono] = useState('');
  const [adding, setAdding] = useState(false);

  const partidoCerrado =
    partido.estado === 'finalizado' || partido.estado === 'cancelado';

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!nuevoNombre.trim() || !nuevoTelefono.trim()) return;
    setAdding(true);
    try {
      await onManualAdd(nuevoTelefono.trim(), nuevoNombre.trim());
      setNuevoNombre('');
      setNuevoTelefono('');
      setShowAddRow(false);
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Tabla principal de anotados */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-bold text-slate-900 text-base">
              Lista de Anotados ({partido.inscripciones.length}/{partido.cupos})
            </h2>
            <p className="text-xs text-slate-500">
              Aprobá o rechazá comprobantes para actualizar la ganancia neta y notificar por WhatsApp.
            </p>
          </div>

          {!partidoCerrado && partido.inscripciones.length < partido.cupos && (
            <button
              type="button"
              onClick={() => setShowAddRow((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-semibold px-3.5 py-2 text-xs transition-colors"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Anotar jugador manual
            </button>
          )}
        </div>

        {showAddRow && (
          <form
            onSubmit={handleManualSubmit}
            className="px-5 py-3.5 bg-emerald-50/50 border-b border-emerald-100 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
          >
            <input
              type="text"
              required
              placeholder="Nombre del jugador"
              value={nuevoNombre}
              onChange={(e) => setNuevoNombre(e.target.value)}
              className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <input
              type="text"
              required
              placeholder="Teléfono WhatsApp (ej: 5492615551234)"
              value={nuevoTelefono}
              onChange={(e) => setNuevoTelefono(e.target.value)}
              className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={adding}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-4 py-2 text-xs"
              >
                {adding ? 'Anotando...' : 'Confirmar cupo'}
              </button>
              <button
                type="button"
                onClick={() => setShowAddRow(false)}
                className="text-xs text-slate-500 hover:text-slate-700 px-2 py-2"
              >
                Cancelar
              </button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4 w-12">#</th>
                <th className="py-3 px-4">Jugador</th>
                <th className="py-3 px-4">Confiabilidad</th>
                <th className="py-3 px-4">Estado de Pago</th>
                <th className="py-3 px-4">Comprobante</th>
                <th className="py-3 px-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {partido.inscripciones.map((insc, idx) => {
                const waUrl = buildWhatsAppLink(insc.jugador.telefono);
                const isBusy = busyId === insc.id;

                return (
                  <tr
                    key={insc.id}
                    className={`hover:bg-slate-50/70 transition-colors ${
                      insc.estado_pago === 'por_revisar' ? 'bg-amber-50/30' : ''
                    }`}
                  >
                    <td className="py-3.5 px-4 font-bold text-slate-400">
                      {idx + 1}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-slate-900">
                          {insc.jugador.nombre}
                        </span>
                        {insc.en_grupo === true && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            En el grupo
                          </span>
                        )}
                        {insc.en_grupo === false && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            No está en el grupo
                          </span>
                        )}
                        {insc.en_grupo === null && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600">
                            Sin tel. en grupo
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                        <span>{formatTelefonoDisplay(insc.jugador.telefono)}</span>
                        <span className="text-[11px] text-slate-500">
                          ·{' '}
                          {insc.anotado_por
                            ? `Anotado por ${insc.anotado_por}`
                            : 'Se anotó solo'}
                        </span>
                        {waUrl && (
                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-emerald-600 hover:text-emerald-700 font-medium"
                          >
                            <MessageCircle className="h-3 w-3" /> Chat
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-xs font-semibold ${
                            insc.jugador.confiabilidad >= 85
                              ? 'text-emerald-700'
                              : insc.jugador.confiabilidad >= 60
                                ? 'text-amber-700'
                                : 'text-rose-600'
                          }`}
                        >
                          {insc.jugador.confiabilidad}%
                        </span>
                        <span className="text-xs text-slate-400">
                          ({insc.jugador.asistencias} asist. / {insc.jugador.bajas_tardias} bajas)
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <PagoBadge estado={insc.estado_pago} />
                    </td>
                    <td className="py-3.5 px-4">
                      {insc.comprobante_url ? (
                        <button
                          type="button"
                          onClick={() => onViewComprobante(insc)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-medium px-2.5 py-1.5 text-xs transition-colors"
                        >
                          <Eye className="h-3.5 w-3.5 text-emerald-600" />
                          Ver archivo
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">Sin adjunto</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {insc.estado_pago !== 'pagado' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onApprove(insc.id)}
                            title="Aprobar pago"
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold px-2.5 py-1.5 text-xs transition-colors"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Aprobar
                          </button>
                        )}
                        {insc.estado_pago !== 'pendiente' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onReject(insc.id)}
                            title="Rechazar y volver a pendiente"
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 font-semibold px-2.5 py-1.5 text-xs transition-colors"
                          >
                            <X className="h-3.5 w-3.5" />
                            Rechazar
                          </button>
                        )}
                        {!partidoCerrado && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onRemove(insc.id)}
                            title="Dar de baja del partido"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                          >
                            <UserMinus className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {partido.inscripciones.length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    className="py-10 text-center text-sm text-slate-500"
                  >
                    Todavía no hay jugadores inscriptos. Cuando manden{' '}
                    <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">
                      !voy
                    </code>{' '}
                    en WhatsApp aparecerán acá automáticamente.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Historial de bajas del turno (si hubo) */}
      {partido.bajas.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 text-amber-500" />
            Bajas registradas en este partido ({partido.bajas.length})
          </h3>
          <div className="divide-y divide-slate-100 text-xs">
            {partido.bajas.map((b) => (
              <div
                key={b.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <span className="font-semibold text-slate-800">
                    {b.jugador.nombre}
                  </span>{' '}
                  <span className="text-slate-500">({b.jugador.telefono})</span>
                </div>
                <div className="flex items-center gap-2">
                  {b.fue_baja_tardia ? (
                    <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-semibold">
                      Baja tardía (&lt;24h)
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                      A tiempo
                    </span>
                  )}
                  {b.estado_pago === 'pagado' && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
                      Tenía pago aprobado
                    </span>
                  )}
                  {b.baja_at && (
                    <span className="text-slate-400">
                      {formatFechaHora(b.baja_at)}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
